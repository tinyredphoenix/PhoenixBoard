// uSteer multi-router & client roaming layer.
// Queries OpenWRT's `usteer` ubus object (local_info, remote_hosts, remote_info,
// get_clients, get_config) and merges WDS backhaul link metrics from net.ts so a
// single dashboard can show every router node, its radios, and which router each
// client is currently associated with. Gracefully returns unavailable when
// `usteer` is not installed.

import { call, listObjects, uciGet, uciSet, uciApply } from './ubus';
import {
  lastWdsStations,
  type Band,
  type BoardInfo,
  type Client,
  type HeardBy,
  type WdsStation
} from './net';

export interface UsteerRadio {
  key: string;
  ifname: string;
  bssid: string;
  ssid: string;
  band: Band;
  freq: number;
  channel: number;
  nAssoc: number;
  noise: number;
  load: number;
  roamSource: number;
  roamTarget: number;
}

export interface RouterNode {
  id: string;        // 'local' or remote node IP (e.g. '192.168.1.2')
  ip: string;
  name: string;
  model: string;
  isLocal: boolean;
  radios: UsteerRadio[];
  clientCount: number;
  totalRoams: number;
  backhaul: WdsStation | null;
}

export interface UsteerSnapshot {
  available: boolean;
  localIp: string;
  routers: RouterNode[];
  byMac: Record<string, {
    routerId: string;
    routerName: string;
    band: Band;
    ssid: string;
    signalDbm: number;
    heardBy: HeardBy[];
  }>;
}

export interface UsteerConfig {
  sectionId: string;
  enabled: boolean;
  assocSteering: boolean;
  localMode: boolean;
  syslog: boolean;
  roamScanSnr: number;
  roamTriggerSnr: number;
  signalDiffThreshold: number;
  roamKickDelay: number;
  roamScanInterval: number;
  roamTriggerInterval: number;
  minSnr: number;
  minConnectSnr: number;
  bandSteeringThreshold: number;
  loadBalancingThreshold: number;
  loadKickEnabled: boolean;
}

const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export function freqToBand(mhz: number): Band {
  if (mhz >= 5925) return '6';
  if (mhz >= 4900) return '5';
  if (mhz >= 2400) return '24';
  return '?';
}

export function freqToChannel(mhz: number): number {
  if (mhz >= 5955 && mhz <= 7115) return Math.round((mhz - 5950) / 5);
  if (mhz >= 5180 && mhz <= 5900) return Math.round((mhz - 5000) / 5);
  if (mhz === 2484) return 14;
  if (mhz >= 2412 && mhz <= 2472) return Math.round((mhz - 2407) / 5);
  return 0;
}

export function dbmToBars(dbm: number): number {
  if (dbm >= -55) return 4;
  if (dbm >= -66) return 3;
  if (dbm >= -77) return 2;
  return dbm ? 1 : 0;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function formatMbps(mbps: number | null | undefined): string {
  if (mbps == null || !Number.isFinite(mbps) || mbps <= 0) return '—';
  return mbps >= 100 ? `${Math.round(mbps)} Mbps` : `${mbps.toFixed(1)} Mbps`;
}

/** Check whether two MACs match directly or via locally-administered bit flip
 *  (OpenWrt WDS AP/STA interfaces commonly flip bit 0x02 on byte 0). */
function wdsMacMatches(a: string, b: string): boolean {
  const x = a.replace(/:/g, '').toUpperCase();
  const y = b.replace(/:/g, '').toUpperCase();
  if (x.length !== 12 || y.length !== 12) return false;
  if (x === y) return true;
  if (x.slice(2) !== y.slice(2)) return false;
  const b0x = parseInt(x.slice(0, 2), 16);
  const b0y = parseInt(y.slice(0, 2), 16);
  return (b0x ^ 0x02) === b0y;
}

function parseRadio(key: string, v: any): UsteerRadio {
  const ifname = key.includes('#') ? key.split('#')[1] : key;
  const freq = num(v?.freq);
  const nr = Array.isArray(v?.rrm_nr) ? v.rrm_nr : [];
  const ssid = String(v?.ssid || nr[1] || '');
  return {
    key,
    ifname,
    bssid: String(v?.bssid || '').toUpperCase(),
    ssid,
    band: freqToBand(freq),
    freq,
    channel: freqToChannel(freq),
    nAssoc: num(v?.n_assoc),
    noise: num(v?.noise),
    load: num(v?.load),
    roamSource: num(v?.roam_events?.source),
    roamTarget: num(v?.roam_events?.target)
  };
}

function parseNodeKey(rawKey: string): { routerId: string; ifname: string } {
  const idx = rawKey.indexOf('#');
  if (idx === -1) return { routerId: 'local', ifname: rawKey };
  return { routerId: rawKey.slice(0, idx), ifname: rawKey.slice(idx + 1) };
}

async function getLanIp(): Promise<string> {
  try {
    const st = await call<any>('network.interface.lan', 'status');
    const addr = st?.['ipv4-address']?.[0]?.address;
    if (typeof addr === 'string' && addr) return addr;
  } catch { /* ignore */ }
  return '192.168.1.1';
}

export async function loadUsteerSnapshot(
  board: BoardInfo | null,
  hintIpNames: Record<string, string> = {}
): Promise<UsteerSnapshot> {
  let hasUsteer = false;
  try {
    const objs = await listObjects('usteer');
    hasUsteer = !!objs?.usteer;
  } catch {
    hasUsteer = false;
  }

  const localIp = await getLanIp();
  const localName = board?.hostname || localIp;

  if (!hasUsteer) {
    return {
      available: false,
      localIp,
      routers: [{
        id: 'local',
        ip: localIp,
        name: localName,
        model: board?.model || 'Router',
        isLocal: true,
        radios: [],
        clientCount: 0,
        totalRoams: 0,
        backhaul: null
      }],
      byMac: {}
    };
  }

  const [localInfo, remoteInfo, remoteHosts, rawClients] = await Promise.all([
    call<Record<string, any>>('usteer', 'local_info').catch(() => ({})),
    call<Record<string, any>>('usteer', 'remote_info').catch(() => ({})),
    call<Record<string, any>>('usteer', 'remote_hosts').catch(() => ({})),
    call<Record<string, Record<string, any>>>('usteer', 'get_clients').catch(() => ({}))
  ]);

  const routerMap = new Map<string, RouterNode>();
  const ensureRouter = (id: string, ip: string, isLocal: boolean): RouterNode => {
    let r = routerMap.get(id);
    if (!r) {
      const hintName = hintIpNames[ip];
      r = {
        id,
        ip,
        name: isLocal ? localName : (hintName || `AP ${ip.split('.').pop() || ip}`),
        model: isLocal ? (board?.model || 'Main Router') : 'OpenWrt AP (uSteer)',
        isLocal,
        radios: [],
        clientCount: 0,
        totalRoams: 0,
        backhaul: null
      };
      routerMap.set(id, r);
    }
    return r;
  };

  const localNode = ensureRouter('local', localIp, true);
  for (const [k, v] of Object.entries<any>(localInfo ?? {})) {
    const radio = parseRadio(k, v);
    localNode.radios.push(radio);
    localNode.totalRoams += radio.roamSource + radio.roamTarget;
  }

  for (const ip of Object.keys(remoteHosts ?? {})) {
    ensureRouter(ip, ip, false);
  }
  for (const [k, v] of Object.entries<any>(remoteInfo ?? {})) {
    const { routerId } = parseNodeKey(k);
    const node = ensureRouter(routerId, routerId === 'local' ? localIp : routerId, routerId === 'local');
    const radio = parseRadio(k, v);
    node.radios.push(radio);
    node.totalRoams += radio.roamSource + radio.roamTarget;
  }

  // Match WDS backhaul stations observed on local APs to remote router nodes.
  for (const node of routerMap.values()) {
    node.radios.sort((a, b) => a.freq - b.freq);
    node.clientCount = node.radios.reduce((s, r) => s + r.nAssoc, 0);
    if (node.isLocal) continue;
    for (const w of lastWdsStations) {
      if (node.radios.some((r) => r.bssid && wdsMacMatches(r.bssid, w.mac))) {
        node.backhaul = w;
        break;
      }
    }
  }

  // Build radio lookup by "<routerId>#<ifname>" -> UsteerRadio
  const radioLookup = new Map<string, UsteerRadio>();
  for (const node of routerMap.values()) {
    for (const r of node.radios) {
      radioLookup.set(`${node.id}#${r.ifname}`, r);
    }
  }

  const byMac: UsteerSnapshot['byMac'] = {};
  for (const [rawMac, entries] of Object.entries<any>(rawClients ?? {})) {
    const mac = rawMac.toUpperCase();
    const heardBy: HeardBy[] = [];
    let bestConnected: HeardBy | null = null;

    for (const [nodeIfKey, info] of Object.entries<any>(entries ?? {})) {
      const { routerId, ifname } = parseNodeKey(nodeIfKey);
      const node = routerMap.get(routerId);
      const radio = radioLookup.get(`${routerId}#${ifname}`);
      const signalDbm = num(info?.signal, -99);
      const connected = !!info?.connected;
      const item: HeardBy = {
        routerId,
        routerName: node ? (node.isLocal ? `${node.name} (${node.ip})` : node.ip) : routerId,
        band: radio?.band ?? (ifname.includes('phy1') ? '5' : ifname.includes('phy0') ? '24' : '?'),
        ssid: radio?.ssid ?? '',
        signalDbm,
        connected
      };
      heardBy.push(item);
      if (connected && (!bestConnected || signalDbm > bestConnected.signalDbm)) {
        bestConnected = item;
      }
    }

    heardBy.sort((a, b) => Number(b.connected) - Number(a.connected) || b.signalDbm - a.signalDbm);
    if (bestConnected) {
      byMac[mac] = {
        routerId: bestConnected.routerId,
        routerName: bestConnected.routerName,
        band: bestConnected.band,
        ssid: bestConnected.ssid,
        signalDbm: bestConnected.signalDbm,
        heardBy
      };
    } else if (heardBy.length) {
      byMac[mac] = {
        routerId: '',
        routerName: '',
        band: '?',
        ssid: '',
        signalDbm: heardBy[0].signalDbm,
        heardBy
      };
    }
  }

  const routers = [...routerMap.values()].sort((a, b) => {
    if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
    return a.ip.localeCompare(b.ip, undefined, { numeric: true });
  });

  return { available: true, localIp, routers, byMac };
}

/** Merge uSteer node association + neighbor visibility + br-lan FDB ports onto Client objects. */
export function enrichClientsWithUsteer(clients: Client[], snap: UsteerSnapshot): Client[] {
  const local = snap.routers.find((r) => r.isLocal);
  const localLabel = local ? `${local.name} (${local.ip})` : snap.localIp;
  const routerByIp = new Map(snap.routers.filter((r) => !r.isLocal).map((r) => [r.ip, r]));
  const routerByWdsIf = new Map<string, RouterNode>();
  for (const r of snap.routers) {
    if (!r.isLocal && r.backhaul?.ifname) {
      // Match both base AP iface and WDS AP/VLAN port prefixes (e.g. phy1-ap0.sta1)
      routerByWdsIf.set(r.backhaul.ifname, r);
    }
  }

  const enriched = clients.map((c) => {
    const isRouterNode = routerByIp.has(c.ip);
    const u = snap.byMac[c.mac];
    if (u && u.routerId) {
      const band: Band = c.band !== '?' && c.band !== 'wired' ? c.band : u.band;
      const signalDbm = c.signalDbm ?? u.signalDbm;
      return {
        ...c,
        online: true,
        band,
        signalDbm,
        signal: dbmToBars(signalDbm),
        routerId: u.routerId,
        routerName: u.routerName,
        ssid: u.ssid,
        heardBy: u.heardBy,
        isRouterNode
      };
    }

    // If bridge port indicates a WDS peer interface (phy1-ap0.sta1), map to that AP node
    // unless it is on a physical local LAN port (lan1..lan4).
    let routerId = 'local';
    let routerName = localLabel;
    if (c.port && /\.sta\d+$/i.test(c.port)) {
      const baseIf = c.port.replace(/\.sta\d+$/i, '');
      const candidates = snap.routers.filter((r) => !r.isLocal && r.backhaul?.ifname === baseIf);
      if (candidates.length === 1) {
        routerId = candidates[0].id;
        routerName = candidates[0].ip;
      } else if (u?.heardBy?.length) {
        // Pick the remote node that hears this device strongest
        const remoteHeard = u.heardBy.find((h) => h.routerId !== 'local');
        if (remoteHeard) {
          routerId = remoteHeard.routerId;
          routerName = remoteHeard.routerName;
        }
      }
    }

    return {
      ...c,
      routerId,
      routerName,
      heardBy: u?.heardBy ?? [],
      isRouterNode
    };
  });

  // Update exact online connected client counts per router.
  const counts = new Map<string, number>();
  for (const c of enriched) {
    if (!c.online || c.isRouterNode || !c.routerId) continue;
    counts.set(c.routerId, (counts.get(c.routerId) ?? 0) + 1);
  }
  for (const r of snap.routers) {
    const wirelessSum = r.radios.reduce((s, x) => s + x.nAssoc, 0);
    const mapped = counts.get(r.id) ?? 0;
    r.clientCount = Math.max(mapped, wirelessSum);
  }

  return enriched;
}

// ---- uSteer UCI / live config ----------------------------------------------

function toBool(v: unknown, def = false): boolean {
  if (v === true || v === 1 || v === '1' || v === 'true') return true;
  if (v === false || v === 0 || v === '0' || v === 'false') return false;
  return def;
}

function toInt(v: unknown, def: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

export async function loadUsteerConfig(): Promise<UsteerConfig | null> {
  try {
    const r = await uciGet('usteer') as any;
    const values = (r?.values ?? r ?? {}) as Record<string, any>;
    const entry = Object.entries<any>(values).find(([, s]) => s?.['.type'] === 'usteer');
    if (!entry) return null;
    const [sectionId, s] = entry;
    return {
      sectionId,
      enabled: toBool(s.enabled, true),
      assocSteering: toBool(s.assoc_steering, true),
      localMode: toBool(s.local_mode, false),
      syslog: toBool(s.syslog, true),
      roamScanSnr: toInt(s.roam_scan_snr, -65),
      roamTriggerSnr: toInt(s.roam_trigger_snr, -70),
      signalDiffThreshold: toInt(s.signal_diff_threshold, 8),
      roamKickDelay: toInt(s.roam_kick_delay, 3000),
      roamScanInterval: toInt(s.roam_scan_interval, 5000),
      roamTriggerInterval: toInt(s.roam_trigger_interval, 15000),
      minSnr: toInt(s.min_snr, 0),
      minConnectSnr: toInt(s.min_connect_snr, 0),
      bandSteeringThreshold: toInt(s.band_steering_threshold, 5),
      loadBalancingThreshold: toInt(s.load_balancing_threshold, 0),
      loadKickEnabled: toBool(s.load_kick_enabled, false)
    };
  } catch {
    return null;
  }
}

export async function saveUsteerConfig(cfg: UsteerConfig): Promise<void> {
  await uciSet('usteer', cfg.sectionId, {
    enabled: cfg.enabled ? '1' : '0',
    assoc_steering: cfg.assocSteering ? '1' : '0',
    local_mode: cfg.localMode ? '1' : '0',
    syslog: cfg.syslog ? '1' : '0',
    roam_scan_snr: String(cfg.roamScanSnr),
    roam_trigger_snr: String(cfg.roamTriggerSnr),
    signal_diff_threshold: String(cfg.signalDiffThreshold),
    roam_kick_delay: String(cfg.roamKickDelay),
    roam_scan_interval: String(cfg.roamScanInterval),
    roam_trigger_interval: String(cfg.roamTriggerInterval),
    min_snr: String(cfg.minSnr),
    min_connect_snr: String(cfg.minConnectSnr),
    band_steering_threshold: String(cfg.bandSteeringThreshold),
    load_balancing_threshold: String(cfg.loadBalancingThreshold),
    load_kick_enabled: cfg.loadKickEnabled ? '1' : '0'
  });
  await uciApply();
  // Push live thresholds to running usteer daemon without dropping client links.
  await call('usteer', 'update_config', {
    assoc_steering: cfg.assocSteering,
    local_mode: cfg.localMode,
    syslog: cfg.syslog,
    roam_scan_snr: cfg.roamScanSnr,
    roam_trigger_snr: cfg.roamTriggerSnr,
    signal_diff_threshold: cfg.signalDiffThreshold,
    roam_kick_delay: cfg.roamKickDelay,
    roam_scan_interval: cfg.roamScanInterval,
    roam_trigger_interval: cfg.roamTriggerInterval,
    min_snr: cfg.minSnr,
    min_connect_snr: cfg.minConnectSnr,
    band_steering_threshold: cfg.bandSteeringThreshold,
    load_balancing_threshold: cfg.loadBalancingThreshold,
    load_kick_enabled: cfg.loadKickEnabled
  }).catch(() => {});
}
