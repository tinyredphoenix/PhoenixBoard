<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import {
    getBoard, getSysInfo, getWan, getClients, formatUptime, isPrivateIp, getPublicIp, wifiDiag,
    bandName, bandStroke, bandClass,
    type BoardInfo, type SysInfo, type WanStatus, type Client, type Band
  } from '../lib/net';
  import {
    loadUsteerSnapshot, enrichClientsWithUsteer, formatBytes, formatMbps,
    type UsteerSnapshot, type RouterNode
  } from '../lib/usteer';
  import {
    loadJioTvStatus, restartJioTv, checkJioTvUpdate,
    type JioTvStatus, type JioTvUpdateCheck
  } from '../lib/jiotv';
  import { go } from '../lib/stores';
  import { toast } from '../lib/toast';

  let loading = true;
  let error = '';
  let board: BoardInfo | null = null;
  let sys: SysInfo | null = null;
  let wan: WanStatus | null = null;
  let clients: Client[] = [];
  let usteerSnap: UsteerSnapshot = { available: false, localIp: '192.168.1.1', routers: [], byMac: {} };
  let jio: JioTvStatus | null = null;
  let jioUpdate: JioTvUpdateCheck | null = null;
  let jioBusy = '';
  let publicIp: string | null = null;
  let diag = '';
  let selected: string = 'router'; // 'router' | 'internet' | `node:<id>` | client id
  let routerFilter: string = 'all'; // 'all' | 'local' | '<remote-ip>'
  let expandedBand: Band | null = null;
  let query = '';
  let timer: ReturnType<typeof setInterval> | undefined;

  const routerHost = typeof location !== 'undefined' && location.hostname ? location.hostname : '192.168.1.1';

  async function refreshData(initial = false) {
    const [b, s, w, rawClients, j] = await Promise.all([
      initial || !board ? getBoard() : Promise.resolve(board),
      getSysInfo(),
      getWan(),
      getClients(),
      initial || !jio ? loadJioTvStatus().catch(() => null) : Promise.resolve(jio)
    ]);
    const hintNames = Object.fromEntries(
      rawClients.filter((c) => c.ip && c.name !== c.ip).map((c) => [c.ip, c.name])
    );
    const snap = await loadUsteerSnapshot(b, hintNames);
    const enriched = enrichClientsWithUsteer(rawClients, snap);
    board = b;
    sys = s;
    wan = w;
    usteerSnap = snap;
    clients = enriched;
    jio = j;
    diag = wifiDiag;
    if (initial && isPrivateIp(w.ipv4)) publicIp = await getPublicIp();
  }

  async function loadAll() {
    try {
      await refreshData(true);
      error = '';
    } catch {
      error = 'Could not read status from the router. Check the connection and try again.';
    } finally {
      loading = false;
    }
  }

  async function refreshLight() {
    try {
      await refreshData(false);
    } catch { /* keep last good values */ }
  }

  onMount(() => {
    loadAll().then(() => setTimeout(refreshLight, 1000));
    timer = setInterval(refreshLight, 5000);
  });
  onDestroy(() => clearInterval(timer));

  async function quickRestartJio() {
    jioBusy = 'restart';
    try {
      const r = await restartJioTv();
      toast(r.message);
      jio = await loadJioTvStatus();
    } catch (e) {
      toast(`JioTV restart failed: ${(e as Error).message}`);
    } finally {
      jioBusy = '';
    }
  }

  async function quickCheckJio() {
    jioBusy = 'check';
    try {
      jioUpdate = await checkJioTvUpdate();
      toast(jioUpdate.updateAvailable ? `JioTV update available: ${jioUpdate.latestVersion}` : `JioTV is up to date (${jioUpdate.currentVersion})`);
    } catch (e) {
      toast(`JioTV update check failed: ${(e as Error).message}`);
    } finally {
      jioBusy = '';
    }
  }

  // ---- topology & device lists ----
  $: endClients = clients.filter((c) => !c.isRouterNode);
  $: remoteRouters = usteerSnap.routers.filter((r) => !r.isLocal);
  $: hasMultiRouter = remoteRouters.length > 0;

  $: scopedClients = routerFilter === 'all'
    ? endClients
    : endClients.filter((c) => c.routerId === routerFilter);

  const VW = 800, RX = 400;
  const BAND_ORDER: Band[] = ['5', '24', '6', 'wired', '?'];
  const HUB_SPREAD = 640, DEV_SPREAD = 720, DEV_PER_ROW = 8, ROW_GAP = 92;

  $: INET_Y = 48;
  $: MAIN_Y = hasMultiRouter ? 172 : 205;
  $: REMOTE_Y = 304;
  $: HUB_Y = hasMultiRouter ? 436 : 360;

  $: groups = BAND_ORDER
    .map((band) => ({ band, items: scopedClients.filter((c) => c.band === band) }))
    .filter((g) => g.items.length > 0);

  $: expandedItems = expandedBand ? scopedClients.filter((c) => c.band === expandedBand) : [];
  $: expandedRows = Math.ceil(expandedItems.length / DEV_PER_ROW) || 0;
  $: baseH = hasMultiRouter ? 540 : 470;
  $: svgH = baseH + (expandedBand ? 100 + Math.max(0, expandedRows - 1) * ROW_GAP : 0);

  function spreadX(i: number, n: number, spread: number) {
    return n <= 1 ? RX : RX - spread / 2 + (spread / (n - 1)) * i;
  }
  function remoteX(i: number) {
    return spreadX(i, remoteRouters.length, Math.min(520, remoteRouters.length * 240));
  }
  function hubX(i: number, n: number) {
    return spreadX(i, n, HUB_SPREAD);
  }
  function devX(i: number) {
    const col = i % DEV_PER_ROW;
    const row = Math.floor(i / DEV_PER_ROW);
    const len = Math.min(DEV_PER_ROW, expandedItems.length - row * DEV_PER_ROW);
    return spreadX(col, len, DEV_SPREAD);
  }
  function devY(i: number) {
    return HUB_Y + 148 + Math.floor(i / DEV_PER_ROW) * ROW_GAP;
  }
  function toggleBand(b: Band) {
    expandedBand = expandedBand === b ? null : b;
  }
  function selectRouterNode(r: RouterNode) {
    selected = `node:${r.id}`;
    routerFilter = routerFilter === r.id ? 'all' : r.id;
  }

  function bars(sig: number) {
    return [1, 2, 3, 4].map((n) => n <= sig);
  }
  const selectedClient = () => clients.find((c) => c.id === selected) || null;
  const selectedRouterNode = (): RouterNode | null => {
    if (selected === 'router') return usteerSnap.routers.find((r) => r.isLocal) ?? null;
    if (selected.startsWith('node:')) return usteerSnap.routers.find((r) => r.id === selected.slice(5)) ?? null;
    return null;
  };

  $: filtered = query.trim()
    ? scopedClients.filter((c) => {
        const q = query.toLowerCase();
        return (
          c.name.toLowerCase().includes(q) ||
          c.ip.toLowerCase().includes(q) ||
          c.mac.toLowerCase().includes(q) ||
          (c.routerName ?? '').toLowerCase().includes(q) ||
          (c.ssid ?? '').toLowerCase().includes(q)
        );
      })
    : scopedClients;
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">General</div>
    <h1>Network Map</h1>
    <p>Unified live view of all routers, WDS backhaul links, connected devices, per-node stats, and JioTV status.</p>
  </div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="text-align:center;color:var(--muted);padding:48px">Reading status from the router…</div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px">
    <p style="color:var(--crit);margin:0 0 14px">{error}</p>
    <button class="btn primary" on:click={() => { loading = true; loadAll(); }}>Retry</button>
  </div></div>
{:else}
  <div class="tiles" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr))">
    <div class="tile">
      <div class="k"><Icon name="i-wan" size={15} /> Internet</div>
      <div class="v" style="font-size:16px;margin-top:11px;color:{wan?.up ? 'var(--good)' : 'var(--crit)'}">{wan?.up ? 'Connected' : 'Offline'}</div>
      {#if isPrivateIp(wan?.ipv4)}
        <div class="hint mono" style="margin-top:4px">{publicIp ?? wan?.ipv4}</div>
        <div class="hint" style="margin-top:2px">behind carrier NAT</div>
      {:else}
        <div class="hint mono" style="margin-top:4px">{wan?.ipv4 ?? '—'}</div>
      {/if}
    </div>
    <div class="tile" style="cursor:pointer" on:click={() => go('usteer')} role="button" tabindex="0" on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go('usteer'); } }}>
      <div class="k"><Icon name="d-router" size={15} /> Routers</div>
      <div class="v">{usteerSnap.routers.length} <small>online</small></div>
      <div class="hint" style="margin-top:4px">{usteerSnap.available ? 'uSteer coordinated' : 'Single router'}</div>
    </div>
    <div class="tile">
      <div class="k"><Icon name="i-clients" size={15} /> Clients</div>
      <div class="v">{endClients.length} <small>online</small></div>
      {#if diag && endClients.length && endClients.every((c) => c.band === '?')}
        <div class="hint" style="margin-top:4px" title={diag}>Wi-Fi status unavailable: {diag}</div>
      {:else}
        <div class="hint" style="margin-top:4px">{routerFilter === 'all' ? 'Across all nodes' : `Filtered: ${scopedClients.length}`}</div>
      {/if}
    </div>
    {#if jio && (jio.helperInstalled || jio.portalConfigured)}
      <div class="tile" style="cursor:pointer" on:click={() => go('jiotv')} role="button" tabindex="0" on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go('jiotv'); } }}>
        <div class="k"><Icon name="d-tv" size={15} /> JioTV</div>
        <div class="v" style="font-size:16px;margin-top:11px;color:{!jio.helperInstalled ? 'var(--ink)' : jio.serverUp ? (jio.needsRelogin ? 'var(--warn)' : 'var(--good)') : 'var(--crit)'}">
          {!jio.helperInstalled ? 'Portal Ready' : jio.serverUp ? (jio.needsRelogin ? 'Needs OTP' : 'Online') : 'Offline'}
        </div>
        <div class="hint mono" style="margin-top:4px">{jio.helperInstalled ? jio.version : `:${jio.portalPort}`}</div>
      </div>
    {/if}
    <div class="tile">
      <div class="k"><Icon name="i-cpu" size={15} /> CPU</div>
      {#if sys?.cpuUsedPct != null}
        <div class="v">{sys.cpuUsedPct}<small>%</small></div>
      {:else}
        <div class="v">—</div>
      {/if}
      <div class="meter"><i style="width:{sys?.cpuUsedPct ?? 0}%"></i></div>
    </div>
    <div class="tile">
      <div class="k"><Icon name="i-mem" size={15} /> Memory</div>
      <div class="v">{sys?.memUsedPct ?? 0}<small>%</small></div>
      <div class="meter"><i style="width:{sys?.memUsedPct ?? 0}%"></i></div>
    </div>
    <div class="tile">
      <div class="k"><Icon name="i-clock" size={15} /> Uptime</div>
      <div class="v" style="font-size:16px;margin-top:11px">{formatUptime(sys?.uptimeSec ?? 0)}</div>
    </div>
  </div>

  {#if hasMultiRouter}
    <div class="cardgrid" style="margin-bottom:18px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))">
      {#each usteerSnap.routers as r}
        <button type="button" class="gcard router-card" class:active={routerFilter === r.id} on:click={() => selectRouterNode(r)}>
          <div class="gc-top">
            <div>
              <b>{r.name}</b>
              <div class="hint mono">{r.ip} · {r.isLocal ? 'Main Router' : 'Remote AP'}</div>
            </div>
            <span class="chip">{r.clientCount} devices</span>
          </div>
          {#if r.backhaul}
            <div class="kv" style="padding:5px 0">
              <span class="l">WDS Link</span>
              <span class="r">{r.backhaul.signalDbm} dBm · {formatMbps(r.backhaul.txMbps)}</span>
            </div>
          {/if}
          {#each r.radios as rad}
            <div class="kv" style="padding:5px 0">
              <span class="l"><span class="bandchip {bandClass[rad.band]}">{bandName[rad.band]}</span> <span class="mono">{rad.ssid || rad.ifname}</span></span>
              <span class="r">ch {rad.channel || '—'} · {rad.nAssoc} · {rad.load}%</span>
            </div>
          {/each}
        </button>
      {/each}
    </div>
  {/if}

  <div class="grid map-grid">
    <div class="panel">
      <div class="panel-h">
        <h2>Topology</h2>
        {#if routerFilter !== 'all'}
          <button class="btn sm" style="padding:4px 10px;font-size:11.5px" on:click={() => (routerFilter = 'all')}>Show all routers</button>
        {/if}
        <span class="sub">{wan?.device || 'wan'}</span>
      </div>
      <div class="mapwrap">
        <svg class="topo" viewBox="0 0 {VW} {svgH}" role="img" aria-label="Network topology">
          <!-- internet → main router -->
          <line class="link ilink" x1="400" y1={INET_Y + 30} x2="400" y2={MAIN_Y - 40} stroke-width="2.5" />

          {#if hasMultiRouter}
            <!-- main router → remote APs -->
            {#each remoteRouters as rr, i}
              <path
                class="link"
                d={`M400,${MAIN_Y + 40} C400,${MAIN_Y + 85} ${remoteX(i)},${REMOTE_Y - 75} ${remoteX(i)},${REMOTE_Y - 32}`}
                stroke="#0fb5c4"
                stroke-width="2.5"
                stroke-dasharray={rr.backhaul ? 'none' : '5 4'}
              />
              {#if rr.backhaul}
                <text x={(400 + remoteX(i)) / 2} y={(MAIN_Y + REMOTE_Y) / 2 + 4} text-anchor="middle" font-size="10.5" fill="var(--muted)">
                  {rr.backhaul.signalDbm} dBm · {formatMbps(rr.backhaul.txMbps)}
                </text>
              {/if}
            {/each}
            <!-- router tier → band hubs -->
            {#each groups as g, i}
              <path class="link" d={`M400,${REMOTE_Y + 34} C400,${REMOTE_Y + 84} ${hubX(i, groups.length)},${HUB_Y - 74} ${hubX(i, groups.length)},${HUB_Y - 34}`} stroke={bandStroke[g.band]} stroke-width="2.5" />
            {/each}
          {:else}
            <!-- single router → band hub links -->
            {#each groups as g, i}
              <path class="link" d={`M400,${MAIN_Y + 40} C400,${MAIN_Y + 95} ${hubX(i, groups.length)},${HUB_Y - 60} ${hubX(i, groups.length)},${HUB_Y - 34}`} stroke={bandStroke[g.band]} stroke-width="2.5" />
            {/each}
          {/if}

          <!-- expanded hub → device links -->
          {#each expandedItems as c, i}
            <path class="link" d={`M${hubX(groups.findIndex((g) => g.band === expandedBand), groups.length)},${HUB_Y + 34} C${hubX(groups.findIndex((g) => g.band === expandedBand), groups.length)},${HUB_Y + 110} ${devX(i)},${devY(i) - 70} ${devX(i)},${devY(i) - 26}`} stroke={bandStroke[c.band]} stroke-width="2" opacity="0.8" />
          {/each}

          <!-- internet -->
          <g class="node" class:sel={selected === 'internet'} role="button" tabindex="0"
             on:click={() => (selected = 'internet')} on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selected = 'internet'; } }}>
            <circle class="nbg" cx="400" cy={INET_Y} r="30" />
            <use class="inet-ic" href="#d-cloud" x="384" y={INET_Y - 16} width="32" height="32" />
            <text x="400" y={INET_Y + 46} text-anchor="middle" font-size="12">Internet</text>
          </g>

          <!-- main router -->
          <g class="node" class:sel={selected === 'router' || selected === 'node:local'} role="button" tabindex="0"
             on:click={() => { selected = 'router'; }} on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selected = 'router'; } }}>
            <circle class="nbg-router" cx="400" cy={MAIN_Y} r="40" />
            <use class="router-ic" href="#d-router" x="378" y={MAIN_Y - 22} width="44" height="44" />
            <text x="400" y={MAIN_Y + 58} text-anchor="middle" font-size="12.5" font-weight="700">{board?.hostname ?? board?.model ?? 'Router'} ({usteerSnap.localIp})</text>
          </g>

          <!-- remote usteer APs -->
          {#each remoteRouters as rr, i}
            <g class="node" class:sel={selected === `node:${rr.id}` || routerFilter === rr.id} role="button" tabindex="0"
               on:click={() => selectRouterNode(rr)}
               on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectRouterNode(rr); } }}>
              <circle class="nbg hub" cx={remoteX(i)} cy={REMOTE_Y} r="32" style="--band:#0fb5c4" />
              <use class="router-ic" href="#d-router" x={remoteX(i) - 16} y={REMOTE_Y - 16} width="32" height="32" />
              <text class="nlabel" x={remoteX(i)} y={REMOTE_Y + 48} text-anchor="middle" font-size="11.5" font-weight="600">{rr.ip} · {rr.clientCount}</text>
            </g>
          {/each}

          <!-- band hubs -->
          {#each groups as g, i}
            <g class="node" class:sel={expandedBand === g.band} role="button" tabindex="0"
               aria-label={`${bandName[g.band]} — ${g.items.length} devices`} aria-pressed={expandedBand === g.band}
               on:click={() => toggleBand(g.band)}
               on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleBand(g.band); } }}>
              <circle class="nbg hub" cx={hubX(i, groups.length)} cy={HUB_Y} r="30" style="--band:{bandStroke[g.band]}" />
              <text x={hubX(i, groups.length)} y={HUB_Y + 6} text-anchor="middle" font-size="18" font-weight="700" fill={bandStroke[g.band]}>{g.items.length}</text>
              <text class="nlabel" x={hubX(i, groups.length)} y={HUB_Y + 50} text-anchor="middle" font-size="11">{bandName[g.band]}</text>
            </g>
          {/each}

          <!-- expanded devices -->
          {#each expandedItems as c, i}
            <g class="node" class:sel={selected === c.id} role="button" tabindex="0" aria-label={c.name}
               on:click={() => (selected = c.id)} on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selected = c.id; } }}>
              <circle class="nbg" cx={devX(i)} cy={devY(i)} r="24" />
              <use href={'#' + c.kind} x={devX(i) - 13} y={devY(i) - 13} width="26" height="26" color={bandStroke[c.band]} />
              <text class="nlabel" x={devX(i)} y={devY(i) + 40} text-anchor="middle" font-size="10.5">{c.name.split(' ')[0]}</text>
            </g>
          {/each}
        </svg>
        <div class="legend">
          <span><i class="lg" style="background:var(--band5,#0fb5c4)"></i> 5 GHz</span>
          <span><i class="lg" style="background:#f79009"></i> 2.4 GHz</span>
          <span><i class="lg" style="background:#17b26a"></i> Wired</span>
          <span style="opacity:.8">{expandedBand ? 'Tap a hub to collapse' : 'Tap a hub to expand'}</span>
        </div>
      </div>
    </div>

    <div class="panel detail">
      <div class="panel-h"><h2>{selected === 'internet' ? 'Internet' : selectedClient() ? 'Device' : selectedRouterNode()?.isLocal === false ? 'Remote AP' : 'This Router'}</h2></div>
      <div class="panel-b">
        {#if selected === 'internet'}
          <div class="big"><div class="devicon"><Icon name="d-cloud" size={24} /></div><div><b>WAN · {wan?.up ? 'Connected' : 'Offline'}</b><div class="m">{wan?.proto}</div></div></div>
          {#if isPrivateIp(wan?.ipv4)}
            <div class="kv"><span class="l">Public IP</span><span class="r">{publicIp ?? '—'}</span></div>
            <div class="kv"><span class="l">Router WAN IP</span><span class="r">{wan?.ipv4}</span></div>
            <div class="hint" style="margin:6px 0 10px">Your internet provider puts this router behind carrier-grade NAT (the WAN address is private).</div>
          {:else}
            <div class="kv"><span class="l">Public IP</span><span class="r">{wan?.ipv4 ?? '—'}</span></div>
          {/if}
          <div class="kv"><span class="l">Gateway</span><span class="r">{wan?.gateway ?? '—'}</span></div>
          <div class="kv"><span class="l">DNS</span><span class="r">{wan?.dns?.join(' · ') || '—'}</span></div>
          <div class="kv"><span class="l">Uptime</span><span class="r">{formatUptime(wan?.uptimeSec ?? 0)}</span></div>
        {:else if selectedClient()}
          {@const c = selectedClient()}
          <div class="big"><div class="devicon"><Icon name={c!.kind} size={24} /></div><div><b>{c!.name}</b><div class="m mono">{c!.mac}</div></div></div>
          <div class="kv"><span class="l">Connected Router</span><span class="r">{c!.routerName || '—'}</span></div>
          <div class="kv"><span class="l">Connection</span><span class="r"><span class="bandchip {bandClass[c!.band]}">{bandName[c!.band]}</span>{c!.ssid ? ` · ${c!.ssid}` : ''}</span></div>
          <div class="kv"><span class="l">IP address</span><span class="r">{c!.ip}</span></div>
          <div class="kv"><span class="l">Signal</span><span class="r">{c!.signalDbm != null ? `${c!.signalDbm} dBm ` : ''}<span class="sig">{#each bars(c!.signal) as on, bi}<i class:on style="height:{(bi + 1) * 3 + 2}px"></i>{/each}</span></span></div>
          {#if c!.txMbps != null || c!.rxMbps != null}
            <div class="kv"><span class="l">PHY Rate (TX/RX)</span><span class="r">{formatMbps(c!.txMbps)} / {formatMbps(c!.rxMbps)}</span></div>
          {/if}
          {#if c!.rxBytes != null || c!.txBytes != null}
            <div class="kv"><span class="l">Traffic (↓ / ↑)</span><span class="r">{formatBytes(c!.rxBytes)} / {formatBytes(c!.txBytes)}</span></div>
          {/if}
          {#if c!.connectedSec != null}
            <div class="kv"><span class="l">Connected Time</span><span class="r">{formatUptime(c!.connectedSec)}</span></div>
          {/if}
          {#if c!.heardBy?.length}
            <div style="margin-top:12px">
              <div class="hint" style="font-weight:700;margin-bottom:6px;text-transform:uppercase;letter-spacing:.6px">uSteer Visibility</div>
              {#each c!.heardBy as h}
                <div class="kv" style="padding:5px 0">
                  <span class="l">{h.routerName} · {bandName[h.band]}</span>
                  <span class="r">{h.signalDbm} dBm{h.connected ? ' ✓' : ''}</span>
                </div>
              {/each}
            </div>
          {/if}
        {:else if selectedRouterNode() && !selectedRouterNode()!.isLocal}
          {@const rn = selectedRouterNode()!}
          <div class="big"><div class="devicon"><Icon name="d-router" size={24} /></div><div><b>{rn.name}</b><div class="m mono">{rn.ip}</div></div></div>
          <div class="kv"><span class="l">Role</span><span class="r">Remote uSteer AP</span></div>
          <div class="kv"><span class="l">Clients</span><span class="r">{rn.clientCount} online</span></div>
          <div class="kv"><span class="l">Roam Events</span><span class="r">{rn.totalRoams}</span></div>
          {#if rn.backhaul}
            <div class="kv"><span class="l">WDS Backhaul</span><span class="r">{rn.backhaul.signalDbm} dBm</span></div>
            <div class="kv"><span class="l">Link Rate (TX/RX)</span><span class="r">{formatMbps(rn.backhaul.txMbps)} / {formatMbps(rn.backhaul.rxMbps)}</span></div>
            <div class="kv"><span class="l">Backhaul Traffic</span><span class="r">{formatBytes(rn.backhaul.rxBytes)} / {formatBytes(rn.backhaul.txBytes)}</span></div>
          {/if}
          {#each rn.radios as rad}
            <div class="kv"><span class="l">{bandName[rad.band]} ({rad.ssid || rad.ifname})</span><span class="r">ch {rad.channel} · load {rad.load}% · {rad.noise} dBm</span></div>
          {/each}
        {:else}
          <div class="big"><div class="devicon"><Icon name="d-router" size={24} /></div><div><b>{board?.model}</b><div class="m">{board?.hostname} · {usteerSnap.localIp}</div></div></div>
          <div class="kv"><span class="l">Firmware</span><span class="r">{board?.firmware}</span></div>
          <div class="kv"><span class="l">WAN IP</span><span class="r">{wan?.ipv4 ?? '—'}</span></div>
          <div class="kv"><span class="l">Gateway</span><span class="r">{wan?.gateway ?? '—'}</span></div>
          <div class="kv"><span class="l">Uptime</span><span class="r">{formatUptime(sys?.uptimeSec ?? 0)}</span></div>
          <div class="kv"><span class="l">Total Clients</span><span class="r">{endClients.length} online ({usteerSnap.routers.length} routers)</span></div>
        {/if}
      </div>
    </div>
  </div>

  <div class="panel" style="margin-top:18px">
    <div class="panel-h" style="flex-wrap:wrap">
      <h2>Connected Devices</h2>
      {#if hasMultiRouter}
        <div class="rfilters">
          <button class="chip fchip" class:on={routerFilter === 'all'} on:click={() => (routerFilter = 'all')}>All ({endClients.length})</button>
          {#each usteerSnap.routers as r}
            <button class="chip fchip" class:on={routerFilter === r.id} on:click={() => (routerFilter = r.id)}>
              {r.isLocal ? r.name : r.ip} ({endClients.filter((c) => c.routerId === r.id).length})
            </button>
          {/each}
        </div>
      {/if}
      <input
        class="tsearch"
        type="search"
        placeholder="Search name, IP, MAC, router…"
        bind:value={query}
        aria-label="Search connected clients" />
      <span class="sub">{filtered.length} of {scopedClients.length} devices</span>
    </div>
    <div style="overflow-x:auto">
      <table class="clients">
        <thead>
          <tr>
            <th>Device</th>
            <th>Router</th>
            <th>IP Address</th>
            <th>Connection</th>
            <th>Signal</th>
            <th>Rate / Traffic</th>
          </tr>
        </thead>
        <tbody>
          {#each filtered as c}
            <tr class:sel={selected === c.id} on:click={() => (selected = c.id)}>
              <td><div class="cname"><span class="mi"><Icon name={c.kind} size={17} /></span><span><b>{c.name}</b><small>{c.mac}</small></span></div></td>
              <td>
                <span class="chip" style="margin:0">{c.routerName || 'Local'}</span>
              </td>
              <td class="mono">{c.ip}</td>
              <td>
                <span class="bandchip {bandClass[c.band]}">{bandName[c.band]}</span>
                {#if c.ssid}<div class="hint" style="margin-top:2px">{c.ssid}</div>{/if}
              </td>
              <td>
                <span class="sig">{#each bars(c.signal) as on, bi}<i class:on style="height:{(bi + 1) * 3 + 2}px"></i>{/each}</span>
                {#if c.signalDbm != null}<span class="hint mono" style="margin-left:6px">{c.signalDbm} dBm</span>{/if}
              </td>
              <td class="mono" style="font-size:12px">
                {#if c.txMbps != null || c.rxMbps != null}
                  <div>{formatMbps(c.txMbps)} / {formatMbps(c.rxMbps)}</div>
                  {#if c.rxBytes != null || c.txBytes != null}
                    <div class="hint">↓ {formatBytes(c.rxBytes)} · ↑ {formatBytes(c.txBytes)}</div>
                  {/if}
                {:else if c.heardBy && c.heardBy.length > 1}
                  <span class="hint">seen by {c.heardBy.length} APs</span>
                {:else}
                  <span class="hint">—</span>
                {/if}
              </td>
            </tr>
          {/each}
          {#if !scopedClients.length}
            <tr><td colspan="6" style="color:var(--muted);padding:22px">No clients seen on this filter yet.</td></tr>
          {:else if !filtered.length}
            <tr><td colspan="6" style="color:var(--muted);padding:22px">No devices match “{query}”.</td></tr>
          {/if}
        </tbody>
      </table>
    </div>
  </div>

  {#if jio && (jio.helperInstalled || jio.portalConfigured)}
    <div class="panel" style="margin-top:18px">
      <div class="panel-h" style="flex-wrap:wrap">
        <h2>JioTV Management</h2>
        <span class="chip">{jio.helperInstalled ? (jio.serverUp ? 'Server Online' : 'Server Offline') : 'Portal :'+jio.portalPort}</span>
        {#if jio.helperInstalled}
          <span class="chip">{jio.needsRelogin ? 'Needs Jio OTP Login' : 'Session Authenticated'}</span>
          <span class="chip mono">{jio.version}</span>
        {/if}
        <span class="sub">
          {#if jio.helperInstalled}
            <button class="btn" style="padding:5px 11px;font-size:12px" on:click={quickCheckJio} disabled={!!jioBusy}>
              {jioBusy === 'check' ? 'Checking…' : 'Check Update'}
            </button>
            <button class="btn" style="padding:5px 11px;font-size:12px" on:click={quickRestartJio} disabled={!!jioBusy}>
              {jioBusy === 'restart' ? 'Restarting…' : 'Restart TV'}
            </button>
          {/if}
          <button class="btn primary" style="padding:5px 12px;font-size:12px" on:click={() => go('jiotv')}>
            Open JioTV Manager
          </button>
        </span>
      </div>
      <div class="panel-b" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
        <div class="hint" style="font-size:12.5px">
          {#if jio.helperInstalled}
            JioTV Go stream server on <span class="mono">:{jio.jiotvPort}</span> · Mobile hint: <span class="mono">{jio.mobileHint || 'unset'}</span>
            {#if jioUpdate}
              · Latest: <span class="mono">{jioUpdate.latestVersion}</span>{jioUpdate.updateAvailable ? ' (update ready in JioTV Manager)' : ' (up to date)'}
            {/if}
          {:else}
            Portal detected on <span class="mono">:{jio.portalPort}</span>. Install <span class="mono">untangled.jiotv</span> rpcd helper for OTP login, updates, and restart directly inside UnTangled.
          {/if}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <a class="btn" style="padding:6px 12px;font-size:12px" href={`http://${routerHost}:${jio.jiotvPort}`} target="_blank" rel="noopener">Player :{jio.jiotvPort}</a>
          <a class="btn" style="padding:6px 12px;font-size:12px" href={`http://${routerHost}:${jio.portalPort}`} target="_blank" rel="noopener">Portal :{jio.portalPort}</a>
        </div>
      </div>
    </div>
  {/if}
{/if}

<style>
  .router-card { text-align: left; font: inherit; color: inherit; cursor: pointer; transition: .14s; }
  .router-card:hover { border-color: var(--accent); }
  .router-card.active { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-soft); }
  .rfilters { display: flex; gap: 6px; flex-wrap: wrap; }
  .fchip { cursor: pointer; margin: 0; font-size: 11.5px; transition: .12s; }
  .fchip.on { background: var(--accent-soft); border-color: var(--accent); color: var(--accent-deep); font-weight: 700; }
</style>
