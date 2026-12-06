// Network data layer: fetch from ubus/luci-rpc and normalize into UI shapes.
// Field shapes follow OpenWRT 23.05 / 24.10; adjust if your build differs.
import { call, listObjects, uciGet } from './ubus';

export type DeviceKind =
  | 'd-phone' | 'd-laptop' | 'd-desktop' | 'd-tv' | 'd-game'
  | 'd-speaker' | 'd-tablet' | 'd-printer' | 'd-router' | 'd-cloud' | 'd-generic';
export type Band = '5' | '24' | '6' | 'wired' | '?';

export interface BoardInfo { model: string; hostname: string; firmware: string; }
// cpuUsedPct is null until two /proc/stat samples exist (or if it can't be read).
export interface SysInfo { uptimeSec: number; cpuUsedPct: number | null; memUsedPct: number; }
export interface WanStatus {
  up: boolean; proto: string; device: string; rawDevice: string;
  ipv4: string | null; gateway: string | null; dns: string[]; uptimeSec: number;
}
export interface HeardBy {
  routerId: string;
  routerName: string;
  band: Band;
  ssid: string;
  signalDbm: number;
  connected: boolean;
}
export interface Client {
  id: string; name: string; mac: string; ip: string;
  kind: DeviceKind; band: Band; signal: number;
  online?: boolean;
  port?: string;
  signalDbm?: number | null;
  txMbps?: number | null;
  rxMbps?: number | null;
  rxBytes?: number | null;
  txBytes?: number | null;
  connectedSec?: number | null;
  routerId?: string;
  routerName?: string;
  ssid?: string;
  heardBy?: HeardBy[];
  isRouterNode?: boolean;
}
export interface WdsStation {
  mac: string;
  ifname: string;
  band: Band;
  signalDbm: number;
  txMbps: number | null;
  rxMbps: number | null;
  rxBytes: number | null;
  txBytes: number | null;
  connectedSec: number | null;
}

const num = (x: unknown): number => (typeof x === 'number' ? x : 0);

export async function getBoard(): Promise<BoardInfo> {
  const b = await call<any>('system', 'board');
  const rel = b?.release ?? {};
  const firmware =
    rel.description ||
    [rel.distribution, rel.version].filter(Boolean).join(' ') ||
    b?.kernel || 'OpenWRT';
  return { model: b?.model || b?.board_name || 'Router', hostname: b?.hostname || 'openwrt', firmware };
}

export async function getSysInfo(): Promise<SysInfo> {
  const [s, cpuUsedPct] = await Promise.all([call<any>('system', 'info'), getCpuUsedPct()]);
  const mem = s?.memory ?? {};
  const total = num(mem.total);
  const avail = num(mem.available ?? mem.free);
  const memUsedPct = total ? Math.round(((total - avail) / total) * 100) : 0;
  return { uptimeSec: num(s?.uptime), cpuUsedPct, memUsedPct };
}

// ---- CPU usage from /proc/stat ---------------------------------------------
// The first line of /proc/stat holds the time all CPUs together have spent in
// each state since boot: "cpu  user nice system idle iowait irq softirq steal …".
// Usage is the share of non-idle time between two reads, so the first call
// only stores a sample and returns null.
type CpuSample = { busy: number; total: number };
let prevCpu: CpuSample | null = null;

async function readCpuSample(): Promise<CpuSample | null> {
  try {
    const r = await call<{ data?: string }>('file', 'read', { path: '/proc/stat' });
    const cpuLine = (r?.data ?? '').split('\n').find((line) => line.startsWith('cpu '));
    if (!cpuLine) return null;
    const times = cpuLine.trim().split(/\s+/).slice(1, 9).map(Number);
    const total = times.reduce((sum, t) => sum + t, 0);
    const idle = times[3] + (times[4] ?? 0); // idle + iowait
    return { busy: total - idle, total };
  } catch {
    return null;
  }
}

async function getCpuUsedPct(): Promise<number | null> {
  const cur = await readCpuSample();
  const prev = prevCpu;
  prevCpu = cur;
  if (!cur || !prev || cur.total <= prev.total) return null;
  const pct = ((cur.busy - prev.busy) / (cur.total - prev.total)) * 100;
  return Math.round(Math.min(100, Math.max(0, pct)));
}

/** RFC1918 or CGNAT (100.64/10) address → the router sits behind another NAT. */
export function isPrivateIp(ip: string | null | undefined): boolean {
  if (!ip) return false;
  const m = ip.match(/^(\d+)\.(\d+)\./);
  if (!m) return false;
  const a = +m[1], b = +m[2];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

let publicIpCache: { ip: string | null; at: number } | null = null;
/**
 * The address the internet sees. The router cannot know this behind carrier
 * NAT, so the *browser* asks a public echo service (nothing goes through the
 * router's own software). Cached for 10 minutes; null when offline/blocked.
 */
export async function getPublicIp(): Promise<string | null> {
  if (publicIpCache && Date.now() - publicIpCache.at < 600_000) return publicIpCache.ip;
  let ip: string | null = null;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch('https://api.ipify.org?format=json', { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(t);
    const j = await r.json();
    if (typeof j?.ip === 'string' && /^[0-9a-f.:]+$/i.test(j.ip)) ip = j.ip;
  } catch { /* offline, blocked, or no CORS — leave null */ }
  publicIpCache = { ip, at: Date.now() };
  return ip;
}

export async function getWan(): Promise<WanStatus> {
  const dump = await call<any>('network.interface', 'dump');
  const list: any[] = dump?.interface ?? [];
  const w =
    list.find((i) => i.interface === 'wan') ||
    list.find((i) => Array.isArray(i.route) && i.route.some((r: any) => r.target === '0.0.0.0' || r.target === '::')) ||
    list.find((i) => i.interface !== 'loopback' && i.up);
  if (!w) return { up: false, proto: '?', device: '', rawDevice: '', ipv4: null, gateway: null, dns: [], uptimeSec: 0 };
  return {
    up: !!w.up,
    proto: w.proto || '?',
    device: w.l3_device || w.device || '',
    rawDevice: w.device || w.l3_device || '',
    ipv4: w['ipv4-address']?.[0]?.address ?? null,
    gateway: (w.route ?? []).find((r: any) => r.target === '0.0.0.0')?.nexthop ?? null,
    dns: w['dns-server'] ?? [],
    uptimeSec: num(w.uptime)
  };
}

const NAME_RULES: [RegExp, DeviceKind][] = [
  [/iphone|galaxy|pixel|phone|oneplus|xiaomi|redmi/i, 'd-phone'],
  [/ipad|tablet|\btab\b/i, 'd-tablet'],
  [/macbook|laptop|thinkpad|notebook/i, 'd-laptop'],
  [/imac|desktop|workstation|\bpc\b/i, 'd-desktop'],
  [/\btv\b|roku|firetv|chromecast|appletv|bravia|shield/i, 'd-tv'],
  [/playstation|\bps[45]\b|xbox|nintendo|switch/i, 'd-game'],
  [/echo|alexa|homepod|sonos|speaker/i, 'd-speaker'],
  [/printer|epson|canon|brother/i, 'd-printer']
];
function guessKind(name: string): DeviceKind {
  for (const [re, k] of NAME_RULES) if (re.test(name)) return k;
  return 'd-generic';
}

// Resolve a radio's band from the `network.wireless status` object. OpenWRT
// reports it as `config.band` = "2g"/"5g"/"6g" on 21.02+, older builds use
// `config.hwmode` (11a/11g/…), and as a last resort we infer from the channel.
function radioBand(radio: any): Band {
  const cfg = radio?.config ?? {};
  const b = String(cfg.band ?? '').toLowerCase();
  if (b.includes('6')) return '6';
  if (b.includes('5')) return '5';
  if (b.includes('2')) return '24';
  const hw = String(cfg.hwmode ?? '').toLowerCase();
  if (hw.includes('a')) return '5'; // 11a/11ac/11ax-5
  if (hw.includes('g') || hw.includes('b')) return '24';
  const ch = num(cfg.channel);
  if (ch >= 36) return '5';
  if (ch > 0) return '24';
  return '?';
}
function dbmToBars(dbm: number): number {
  if (dbm >= -55) return 4;
  if (dbm >= -66) return 3;
  if (dbm >= -77) return 2;
  return dbm ? 1 : 0;
}

/** Why the last wireless lookup could not classify devices ('' when it worked). Shown as a hint in the UI. */
export let wifiDiag = '';
/** True when the last lookup found no Wi-Fi radios at all (wired-only router) — not a fault. */
export let wifiAbsent = false;
/** WDS (4addr) backhaul stations observed on local AP interfaces during the last lookup. */
export let lastWdsStations: WdsStation[] = [];

/**
 * Per-radio runtime state: `network.wireless status`, or the same object from
 * `luci-rpc getWirelessDevices`. OpenWRT 25.12 moved the first into a ucode
 * object that rejects any argument it does not declare, and uhttpd adds
 * `ubus_rpc_session` to every call, so over HTTP it answers INVALID_ARGUMENT
 * there. luci-rpc reads it router-side and returns the same shape.
 */
export async function wirelessStatus(): Promise<Record<string, any>> {
  try {
    return (await call<any>('network.wireless', 'status')) ?? {};
  } catch (e) {
    try {
      return (await call<any>('luci-rpc', 'getWirelessDevices')) ?? {};
    } catch {
      throw e;
    }
  }
}

function bandFromFreq(mhz: number): Band {
  if (mhz >= 5925) return '6';
  if (mhz >= 4900) return '5';
  if (mhz >= 2400) return '24';
  return '?';
}

// Returns a map of client MAC -> {band, signal}, plus whether the wireless
// subsystem actually answered. `ok=false` means we could not read any radio,
// so callers must NOT assume unlisted devices are wired.
//
// Sources, in order, per AP interface:
//   1. hostapd.<ifname> get_clients — present on every OpenWRT Wi-Fi router
//      (wpad), needs no rpcd module; carries freq (→ band) and signal.
//   2. iwinfo assoclist — needs rpcd-mod-iwinfo (untangled-full only).
// Interface names come from `network.wireless status`; if that fails we fall
// back to listing the hostapd.* ubus objects directly.
type AssocEntry = {
  band: Band;
  signal: number;
  signalDbm: number | null;
  txMbps: number | null;
  rxMbps: number | null;
  rxBytes: number | null;
  txBytes: number | null;
  connectedSec: number | null;
};

const round1 = (n: number) => Math.round(n * 10) / 10;

async function getWirelessAssoc(): Promise<{
  map: Record<string, AssocEntry>;
  ok: boolean;
}> {
  const map: Record<string, AssocEntry> = {};
  const wdsList: WdsStation[] = [];
  const ifaces: { ifname: string; band: Band }[] = [];
  const problems: string[] = [];

  try {
    const status = await wirelessStatus();
    wifiAbsent = !Object.keys(status ?? {}).length;
    let aps = 0;
    for (const radio of Object.values<any>(status ?? {})) {
      const band = radioBand(radio);
      for (const iface of radio?.interfaces ?? []) {
        // Only access points have associated clients; a client (sta) link to
        // another router has no hostapd object and nothing to list.
        if ((iface?.config?.mode ?? 'ap') !== 'ap') continue;
        aps++;
        // ifname sits directly on the interface or under its config, by build.
        const ifname = iface?.ifname || iface?.config?.ifname || iface?.iface;
        if (ifname) ifaces.push({ ifname: String(ifname), band });
      }
    }
    // Radios present but no access point configured (e.g. a wireless bridge):
    // no device can be a Wi-Fi client of this router, and that is not a fault.
    if (!wifiAbsent && aps === 0) { wifiDiag = ''; lastWdsStations = []; return { map, ok: true }; }
    if (!ifaces.length) problems.push('network.wireless reported no radio interfaces');
  } catch (e) {
    problems.push(`network.wireless status: ${(e as Error).message}`);
  }
  if (!ifaces.length) {
    try {
      for (const name of Object.keys(await listObjects('hostapd.*'))) {
        ifaces.push({ ifname: name.slice('hostapd.'.length), band: '?' });
      }
    } catch (e) {
      problems.push(`ubus list hostapd.*: ${(e as Error).message}`);
    }
  }

  let answered = 0;
  await Promise.all(ifaces.map(async ({ ifname, band }) => {
    let ifaceBand = band;
    let hostapdOk = false;
    const wdsMacs = new Set<string>();

    try {
      const r = await call<any>('hostapd.' + ifname, 'get_clients');
      if (!r || typeof r.clients !== 'object') throw new Error('no clients field');
      ifaceBand = band !== '?' ? band : bandFromFreq(num(r?.freq));
      for (const [rawMac, c] of Object.entries<any>(r?.clients ?? {})) {
        if (c?.assoc === false) continue;
        const mac = rawMac.toUpperCase();
        const signalDbm = typeof c?.signal === 'number' ? c.signal : null;
        const txMbps = typeof c?.rate?.tx === 'number' && c.rate.tx > 0 ? round1(c.rate.tx / 100_000) : null;
        const rxMbps = typeof c?.rate?.rx === 'number' && c.rate.rx > 0 ? round1(c.rate.rx / 100_000) : null;
        const rxBytes = typeof c?.bytes?.rx === 'number' ? c.bytes.rx : null;
        const txBytes = typeof c?.bytes?.tx === 'number' ? c.bytes.tx : null;
        if (c?.wds) {
          wdsMacs.add(mac);
          wdsList.push({
            mac, ifname, band: ifaceBand,
            signalDbm: signalDbm ?? 0,
            txMbps, rxMbps, rxBytes, txBytes,
            connectedSec: null
          });
          continue;
        }
        map[mac] = {
          band: ifaceBand,
          signal: signalDbm != null ? dbmToBars(signalDbm) : 3,
          signalDbm, txMbps, rxMbps, rxBytes, txBytes, connectedSec: null
        };
      }
      answered++;
      hostapdOk = true;
    } catch (e) {
      problems.push(`hostapd.${ifname}: ${(e as Error).message}`);
    }

    // Best-effort iwinfo enrichment (provides connected_time and higher-accuracy
    // PHY rates on builds with rpcd-mod-iwinfo, or primary fallback if hostapd failed).
    try {
      const al = await call<any>('iwinfo', 'assoclist', { device: ifname });
      for (const r of al?.results ?? []) {
        if (!r?.mac) continue;
        const mac = String(r.mac).toUpperCase();
        const signalDbm = typeof r.signal === 'number' ? r.signal : null;
        const txMbps = typeof r?.tx?.rate === 'number' && r.tx.rate > 0 ? round1(r.tx.rate / 1000) : null;
        const rxMbps = typeof r?.rx?.rate === 'number' && r.rx.rate > 0 ? round1(r.rx.rate / 1000) : null;
        const rxBytes = typeof r?.rx?.bytes === 'number' ? r.rx.bytes : null;
        const txBytes = typeof r?.tx?.bytes === 'number' ? r.tx.bytes : null;
        const connectedSec = typeof r?.connected_time === 'number' ? r.connected_time : null;

        if (wdsMacs.has(mac)) {
          const w = wdsList.find((x) => x.mac === mac && x.ifname === ifname);
          if (w) {
            if (signalDbm != null) w.signalDbm = signalDbm;
            if (txMbps != null) w.txMbps = txMbps;
            if (rxMbps != null) w.rxMbps = rxMbps;
            if (rxBytes != null) w.rxBytes = rxBytes;
            if (txBytes != null) w.txBytes = txBytes;
            if (connectedSec != null) w.connectedSec = connectedSec;
          }
          continue;
        }
        const prev = map[mac];
        map[mac] = {
          band: prev?.band ?? ifaceBand,
          signal: signalDbm != null ? dbmToBars(signalDbm) : (prev?.signal ?? 3),
          signalDbm: signalDbm ?? prev?.signalDbm ?? null,
          txMbps: txMbps ?? prev?.txMbps ?? null,
          rxMbps: rxMbps ?? prev?.rxMbps ?? null,
          rxBytes: rxBytes ?? prev?.rxBytes ?? null,
          txBytes: txBytes ?? prev?.txBytes ?? null,
          connectedSec: connectedSec ?? prev?.connectedSec ?? null
        };
      }
      if (!hostapdOk) answered++;
    } catch (e) {
      if (!hostapdOk) problems.push(`iwinfo assoclist ${ifname}: ${(e as Error).message}`);
    }
  }));

  lastWdsStations = wdsList;
  const ok = answered > 0;
  wifiDiag = ok ? '' : (problems[0] ?? 'no wireless interfaces found');
  return { map, ok };
}

const MAC_RE = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i;
const IPV4_RE = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/;

function ipToInt(ip: string): number | null {
  const m = ip.match(IPV4_RE);
  if (!m) return null;
  return (((+m[1] << 24) | (+m[2] << 16) | (+m[3] << 8) | +m[4]) >>> 0);
}

function inSubnet(ip: string, netIp: string, maskBits: number): boolean {
  const a = ipToInt(ip);
  const b = ipToInt(netIp);
  if (a == null || b == null) return false;
  const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
  return (a & mask) === (b & mask);
}

function cleanHostname(name: string): string {
  return name.trim().replace(/\.lan$/i, '');
}

async function getLanBridgeState(): Promise<{
  lanIp: string;
  lanMask: number;
  fdbPortByMac: Record<string, string>;
  activeNeighMacs: Set<string>;
  neighIpByMac: Record<string, string>;
  staticNamesByMac: Record<string, string>;
}> {
  let lanIp = '192.168.1.1';
  let lanMask = 24;
  const fdbPortByMac: Record<string, string> = {};
  const activeNeighMacs = new Set<string>();
  const neighIpByMac: Record<string, string> = {};
  const staticNamesByMac: Record<string, string> = {};

  await Promise.all([
    call<any>('network.interface.lan', 'status')
      .then((st) => {
        const a = st?.['ipv4-address']?.[0];
        if (typeof a?.address === 'string' && a.address) lanIp = a.address;
        if (typeof a?.mask === 'number') lanMask = a.mask;
      })
      .catch(() => {}),
    call<any>('phoenixboard.lan', 'status')
      .then((r) => {
        for (const f of r?.fdb ?? []) {
          if (f?.mac && f?.port) fdbPortByMac[String(f.mac).toUpperCase()] = String(f.port);
        }
        for (const n of r?.neigh ?? []) {
          if (!n?.mac) continue;
          const m = String(n.mac).toUpperCase();
          if (n.ip) neighIpByMac[m] = String(n.ip);
          const state = String(n.state ?? '').toUpperCase();
          if (state === 'REACHABLE' || state === 'DELAY' || state === 'PROBE') activeNeighMacs.add(m);
        }
      })
      .catch(() => {}),
    uciGet('dhcp')
      .then((r: any) => {
        for (const s of Object.values<any>(r?.values ?? r ?? {})) {
          if (s?.['.type'] !== 'host' || !s?.mac || !s?.name) continue;
          const macs = Array.isArray(s.mac) ? s.mac : [s.mac];
          for (const raw of macs) {
            const m = String(raw).toUpperCase();
            if (MAC_RE.test(m)) staticNamesByMac[m] = String(s.name);
          }
        }
      })
      .catch(() => {})
  ]);

  return { lanIp, lanMask, fdbPortByMac, activeNeighMacs, neighIpByMac, staticNamesByMac };
}

export async function getClients(): Promise<Client[]> {
  const [hints, leases, wifi, lan] = await Promise.all([
    call<any>('luci-rpc', 'getHostHints').catch(() => ({})),
    call<any>('luci-rpc', 'getDHCPLeases').catch(() => ({ dhcp_leases: [] })),
    getWirelessAssoc().catch(
      () => ({ map: {} as Record<string, AssocEntry>, ok: false })
    ),
    getLanBridgeState()
  ]);
  const assoc = wifi.map;
  const wifiOk = wifi.ok;
  const hasFdb = Object.keys(lan.fdbPortByMac).length > 0;

  const byMac = new Map<string, Client>();
  const put = (mac: string, patch: Partial<Client>) => {
    if (!MAC_RE.test(mac)) return;
    const m = mac.toUpperCase();
    const cur =
      byMac.get(m) ??
      ({ id: m.replace(/:/g, ''), name: '', mac: m, ip: '', kind: 'd-generic', band: '?', signal: 0 } as Client);
    byMac.set(m, {
      ...cur,
      ...patch,
      name: patch.name || cur.name,
      ip: patch.ip || cur.ip
    });
  };

  for (const [mac, h] of Object.entries<any>(hints ?? {})) {
    const ip = String(h?.ipv4 || h?.ipaddrs?.[0] || '');
    if (ip && !inSubnet(ip, lan.lanIp, lan.lanMask)) continue;
    put(mac, { name: cleanHostname(String(h?.name || h?.host || '')), ip });
  }
  for (const l of leases?.dhcp_leases ?? []) {
    if (!l?.macaddr) continue;
    const ip = String(l.ipaddr || '');
    if (ip && !inSubnet(ip, lan.lanIp, lan.lanMask)) continue;
    put(l.macaddr, {
      name: l.hostname && l.hostname !== '*' ? cleanHostname(String(l.hostname)) : '',
      ip
    });
  }
  for (const [mac, ip] of Object.entries(lan.neighIpByMac)) {
    if (inSubnet(ip, lan.lanIp, lan.lanMask)) put(mac, { ip });
  }
  for (const [mac, name] of Object.entries(lan.staticNamesByMac)) {
    const cur = byMac.get(mac);
    if (cur) cur.name = name;
  }

  const out: Client[] = [];
  for (const c of byMac.values()) {
    // Skip router's own LAN IP
    if (c.ip === lan.lanIp) continue;
    const a = assoc[c.mac];
    const port = lan.fdbPortByMac[c.mac];
    const hasCustomName = !!c.name && c.name !== c.ip && c.name !== c.mac;
    const name = c.name || c.ip || c.mac;

    let online = false;
    let band: Band = '?';
    let signal = 0;

    if (a) {
      online = true;
      band = a.band;
      signal = a.signal;
    } else if (hasFdb) {
      if (port || lan.activeNeighMacs.has(c.mac)) {
        online = true;
        // Physical LAN port vs WDS peer port (WDS clients may still be refined by uSteer)
        band = 'wired';
        signal = 4;
      }
    } else if (wifiOk) {
      online = true;
      band = 'wired';
      signal = 4;
    }

    out.push({
      ...c,
      name,
      online,
      port,
      kind: guessKind(name),
      band,
      signal,
      signalDbm: a?.signalDbm ?? null,
      txMbps: a?.txMbps ?? null,
      rxMbps: a?.rxMbps ?? null,
      rxBytes: a?.rxBytes ?? null,
      txBytes: a?.txBytes ?? null,
      connectedSec: a?.connectedSec ?? null
    });
    void hasCustomName;
  }

  // Sort named devices first, then unnamed IPs numerically/alphabetically
  return out
    .filter((c) => c.ip)
    .sort((a, b) => {
      const aNamed = a.name !== a.ip && a.name !== a.mac ? 0 : 1;
      const bNamed = b.name !== b.ip && b.name !== b.mac ? 0 : 1;
      return aNamed - bNamed || a.name.localeCompare(b.name, undefined, { numeric: true });
    });
}

export function formatUptime(sec: number): string {
  if (!sec) return '—';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m`;
}

export const bandName: Record<Band, string> = { '5': '5 GHz', '24': '2.4 GHz', '6': '6 GHz', wired: 'Wired', '?': 'Unknown' };
export const bandStroke: Record<Band, string> = { '5': '#0fb5c4', '24': '#f79009', '6': '#7a5af8', wired: '#17b26a', '?': '#7c8d97' };
export const bandClass: Record<Band, string> = { '5': 'b5', '24': 'b24', '6': 'b6', wired: 'bwired', '?': 'bunk' };

// ---- Traffic (per-device byte counters from network.device status) ---------
export interface DevStat {
  name: string; up: boolean;
  rxBytes: number; txBytes: number;
}
export async function getDevices(): Promise<DevStat[]> {
  const st = await call<any>('network.device', 'status');
  const out: DevStat[] = [];
  for (const [name, d] of Object.entries<any>(st ?? {})) {
    const s = d?.statistics ?? {};
    out.push({ name, up: !!d?.up, rxBytes: num(s.rx_bytes), txBytes: num(s.tx_bytes) });
  }
  return out;
}

export function formatBytes(b: number): string {
  if (b >= 1e12) return (b / 1e12).toFixed(2) + ' TB';
  if (b >= 1e9) return (b / 1e9).toFixed(2) + ' GB';
  if (b >= 1e6) return (b / 1e6).toFixed(1) + ' MB';
  if (b >= 1e3) return (b / 1e3).toFixed(0) + ' KB';
  return b + ' B';
}

// ---- System log (logd ubus) ------------------------------------------------
export interface LogEntry { time: number; priority: number; source: number; msg: string; }

export const LOG_LEVELS = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];

export async function getLog(lines = 200): Promise<LogEntry[]> {
  const r = await call<any>('log', 'read', { lines, stream: false });
  const arr = Array.isArray(r?.log) ? r.log : [];
  return arr.map((e: any) => ({
    time: num(e.time),
    // logd reports the full syslog PRI (facility*8 + level); keep only the level
    // (0 emerg … 7 debug), which is what every consumer here compares against.
    priority: num(e.priority) & 7,
    source: num(e.source),
    msg: String(e.msg ?? '')
  }));
}

export function logLevelClass(p: number): string {
  return p <= 3 ? 'lv-err' : p === 4 ? 'lv-warn' : 'lv-info';
}

/** logd timestamps vary by build (us / ms / s); normalize to ms. */
export function logTimeMs(t: number): number {
  if (t > 1e14) return Math.floor(t / 1000);
  if (t > 1e11) return t;
  return t * 1000;
}
export function formatClock(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
