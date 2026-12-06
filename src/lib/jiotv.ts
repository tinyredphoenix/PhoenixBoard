// JioTV Go & Parent TV Care Portal management layer.
// Talks to the `phoenixboard.jiotv` (or legacy `untangled.jiotv`) rpcd ubus object when installed on the router
// (which wraps /www-jiotv/cgi-bin/api.sh + logread cleanly over /ubus without
// cross-port CORS or HTTP/HTTPS mixed-content issues), and falls back gracefully
// to probing uhttpd UCI (`jiotv_portal`) if the rpcd helper is not yet present.

import { call, listObjects, uciGet } from './ubus';

export interface JioTvStatus {
  helperInstalled: boolean;
  portalConfigured: boolean;
  serverUp: boolean;
  hasTokens: boolean;
  needsRelogin: boolean;
  updating: boolean;
  version: string;
  mobileHint: string;
  jiotvPort: string;
  portalPort: string;
  reason: string;
}

export interface JioTvUpdateCheck {
  ok: boolean;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  assetSize: number;
  message?: string;
}

export interface JioTvActionResult {
  ok: boolean;
  message: string;
  updated?: boolean;
  rolledBack?: boolean;
  version?: string;
}

const EMPTY: JioTvStatus = {
  helperInstalled: false,
  portalConfigured: false,
  serverUp: false,
  hasTokens: false,
  needsRelogin: false,
  updating: false,
  version: 'unknown',
  mobileHint: '',
  jiotvPort: '5001',
  portalPort: '5005',
  reason: ''
};

function parsePortalPort(uhttpdValues: Record<string, any>): { configured: boolean; port: string } {
  const sec = uhttpdValues?.jiotv_portal;
  if (!sec) return { configured: false, port: '5005' };
  const list = Array.isArray(sec.listen_http) ? sec.listen_http : sec.listen_http ? [sec.listen_http] : [];
  const first = String(list[0] ?? '0.0.0.0:5005');
  const port = first.split(':').pop() || '5005';
  return { configured: true, port };
}

export async function loadJioTvStatus(): Promise<JioTvStatus> {
  let portalConfigured = false;
  let portalPort = '5005';
  try {
    const u = await uciGet('uhttpd') as any;
    const parsed = parsePortalPort((u?.values ?? u ?? {}) as Record<string, any>);
    portalConfigured = parsed.configured;
    portalPort = parsed.port;
  } catch { /* ignore */ }

  let jioObj: 'phoenixboard.jiotv' | 'untangled.jiotv' | null = null;
  try {
    const [pb, ut] = await Promise.all([
      listObjects('phoenixboard.*').catch((): Record<string, unknown> => ({})),
      listObjects('untangled.*').catch((): Record<string, unknown> => ({}))
    ]);
    if (pb?.['phoenixboard.jiotv']) jioObj = 'phoenixboard.jiotv';
    else if (ut?.['untangled.jiotv']) jioObj = 'untangled.jiotv';
  } catch {
    jioObj = null;
  }

  // Fallback: direct ubus probe in case wildcard list was cached/filtered
  if (!jioObj) {
    try {
      const probe = await call<any>('phoenixboard.jiotv', 'status');
      if (probe && typeof probe === 'object') jioObj = 'phoenixboard.jiotv';
    } catch { /* helper not present */ }
  }

  if (!jioObj) {
    return {
      ...EMPTY,
      helperInstalled: false,
      portalConfigured,
      portalPort,
      reason: portalConfigured
        ? 'jiotv_portal is configured in uhttpd, but the phoenixboard.jiotv rpcd helper is not installed on the router yet.'
        : 'Neither phoenixboard.jiotv nor uhttpd.jiotv_portal was found on this router.'
    };
  }

  try {
    const r = await call<any>(jioObj, 'status');
    return {
      helperInstalled: true,
      portalConfigured: true,
      serverUp: !!r?.server_up,
      hasTokens: !!r?.has_tokens,
      needsRelogin: !!r?.needs_relogin,
      updating: !!r?.updating,
      version: String(r?.version || 'unknown'),
      mobileHint: String(r?.mobile_hint || ''),
      jiotvPort: String(r?.jiotv_port || '5001'),
      portalPort: String(r?.portal_port || portalPort),
      reason: r?.ok === false ? String(r?.message || 'JioTV status error') : ''
    };
  } catch (e) {
    return {
      ...EMPTY,
      helperInstalled: true,
      portalConfigured,
      portalPort,
      reason: `Could not query ${jioObj}: ${(e as Error).message}`
    };
  }
}

async function callJio<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  try {
    return await call<T>('phoenixboard.jiotv', method, params);
  } catch {
    return await call<T>('untangled.jiotv', method, params);
  }
}

export async function sendJioOtp(mobile: string): Promise<JioTvActionResult> {
  const r = await callJio<any>('send_otp', { number: mobile });
  return { ok: !!r?.ok, message: String(r?.message || (r?.ok ? 'OTP sent' : 'Failed to send OTP')) };
}

export async function verifyJioOtp(mobile: string, otp: string): Promise<JioTvActionResult> {
  const r = await callJio<any>('verify_otp', { number: mobile, otp });
  return { ok: !!r?.ok, message: String(r?.message || (r?.ok ? 'Verified' : 'Invalid OTP')) };
}

export async function checkJioTvUpdate(): Promise<JioTvUpdateCheck> {
  const r = await callJio<any>('check_update');
  return {
    ok: r?.ok !== false,
    currentVersion: String(r?.current_version || 'unknown'),
    latestVersion: String(r?.latest_version || 'unknown'),
    updateAvailable: !!r?.update_available,
    assetSize: typeof r?.asset_size === 'number' ? r.asset_size : 0,
    message: r?.message ? String(r.message) : undefined
  };
}

export async function applyJioTvUpdate(): Promise<JioTvActionResult> {
  const r = await callJio<any>('apply_update');
  return {
    ok: !!r?.ok,
    updated: !!r?.updated,
    rolledBack: !!r?.rolled_back,
    version: r?.version ? String(r.version) : undefined,
    message: String(r?.message || (r?.ok ? 'Update completed' : 'Update failed'))
  };
}

export async function restartJioTv(): Promise<JioTvActionResult> {
  const r = await callJio<any>('restart');
  return { ok: !!r?.ok, message: String(r?.message || (r?.ok ? 'Restarted' : 'Restart failed')) };
}

export async function loadJioTvLogs(): Promise<string[]> {
  try {
    const r = await call<any>('log', 'read', { lines: 120, oneshot: true });
    const list = Array.isArray(r?.log) ? r.log : [];
    return list
      .map((item: any) => (typeof item === 'string' ? item : `${item?.time ?? ''} ${item?.msg ?? ''}`.trim()))
      .filter((line: string) => /jiotv|token|otp/i.test(line))
      .slice(-25)
      .reverse();
  } catch {
    return [];
  }
}
