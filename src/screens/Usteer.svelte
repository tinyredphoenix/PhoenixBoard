<script lang="ts">
  import { onMount } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import { bandName, bandClass, getBoard, getClients, type BoardInfo } from '../lib/net';
  import {
    loadUsteerSnapshot,
    loadUsteerConfig,
    saveUsteerConfig,
    formatMbps,
    formatBytes,
    type UsteerSnapshot,
    type UsteerConfig
  } from '../lib/usteer';
  import { toast } from '../lib/toast';

  let loading = true;
  let saving = false;
  let board: BoardInfo | null = null;
  let snap: UsteerSnapshot | null = null;
  let cfg: UsteerConfig | null = null;

  async function load() {
    loading = true;
    try {
      const [b, clients, c] = await Promise.all([
        getBoard().catch(() => null),
        getClients().catch(() => []),
        loadUsteerConfig()
      ]);
      board = b;
      cfg = c;
      const hintNames = Object.fromEntries(clients.filter((x) => x.ip && x.name !== x.ip).map((x) => [x.ip, x.name]));
      snap = await loadUsteerSnapshot(b, hintNames);
    } finally {
      loading = false;
    }
  }
  onMount(load);

  async function save() {
    if (!cfg) return;
    saving = true;
    try {
      await saveUsteerConfig(cfg);
      toast('uSteer settings saved & applied live');
      await load();
    } catch (e) {
      toast(`Could not save uSteer settings: ${(e as Error).message}`);
    } finally {
      saving = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">General</div>
    <h1>uSteer Roaming</h1>
    <p>Multi-AP Wi-Fi steering, neighbor visibility, WDS backhaul metrics, and roaming thresholds across your OpenWrt routers.</p>
  </div>
  <button class="btn" on:click={load} disabled={loading || saving}>Refresh</button>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">Reading uSteer state…</div></div>
{:else if !snap?.available}
  <div class="panel"><div class="panel-b">
    <div class="caution"><Icon name="i-wifi" size={20} /><span><span class="mono">usteer</span> is not running on this router. Install <span class="mono">usteer</span> and ensure the service is started to view multi-AP roaming nodes.</span></div>
  </div></div>
{:else}
  <div class="cardgrid ugrid" style="margin-bottom:18px">
    {#each snap.routers as r}
      <div class="gcard">
        <div class="gc-top">
          <div>
            <b>{r.name}</b>
            <div class="hint mono">{r.ip} · {r.isLocal ? 'Main Router' : 'Remote AP'}</div>
          </div>
          <span class="chip">{r.clientCount} clients</span>
        </div>

        {#if r.backhaul}
          <div class="kv" style="padding:6px 0">
            <span class="l">WDS Backhaul ({r.backhaul.ifname})</span>
            <span class="r">{r.backhaul.signalDbm} dBm · {formatMbps(r.backhaul.txMbps)} / {formatMbps(r.backhaul.rxMbps)}</span>
          </div>
          <div class="kv" style="padding:6px 0">
            <span class="l">Backhaul Traffic</span>
            <span class="r">↓ {formatBytes(r.backhaul.rxBytes)} · ↑ {formatBytes(r.backhaul.txBytes)}</span>
          </div>
        {/if}

        {#each r.radios as rad}
          <div class="kv" style="padding:6px 0;align-items:center">
            <span class="l" style="display:flex;align-items:center;gap:6px;min-width:0">
              <span class="bandchip {bandClass[rad.band]}" style="white-space:nowrap">{bandName[rad.band]}</span>
              <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{rad.ssid || rad.ifname}</span>
            </span>
            <span class="r" style="white-space:nowrap">ch {rad.channel || '—'} · {rad.nAssoc} sta · {rad.load}% · {rad.noise} dBm</span>
          </div>
        {/each}
        {#if !r.radios.length}
          <div class="hint">No active hostapd radios reported by uSteer for this node.</div>
        {/if}

        <div class="gc-meta">
          <span>Roam events: <b class="mono">{r.totalRoams}</b></span>
          {#if board && r.isLocal}<span class="mono">{board.model}</span>{/if}
        </div>
      </div>
    {/each}
  </div>

  {#if cfg}
    <div class="panel">
      <div class="panel-h"><h2>Roaming &amp; Band-Steering Thresholds</h2><span class="sub">/etc/config/usteer</span></div>
      <div class="panel-b">
        <div class="form-row">
          <div class="lbl">Enable uSteer<Help text="Turns multi-AP client steering and neighbor report coordination on or off." /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={cfg.enabled} /><span class="track"></span><span class="knob"></span></label></div>
        </div>
        <div class="form-row">
          <div class="lbl">Association Steering<Help text="Allows uSteer to reject/steer weak association requests so clients connect to the stronger AP first." /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={cfg.assocSteering} /><span class="track"></span><span class="knob"></span></label></div>
        </div>
        <div class="form-row">
          <div class="lbl">Roam Scan SNR / dBm<Help text="Signal threshold (e.g. -65) where uSteer triggers 802.11k beacon requests to look for better APs." /></div>
          <div class="ctl"><input type="number" bind:value={cfg.roamScanSnr} style="width:120px" /></div>
        </div>
        <div class="form-row">
          <div class="lbl">Roam Trigger SNR / dBm<Help text="Signal threshold (e.g. -70) where uSteer actively steers a client to a better AP." /></div>
          <div class="ctl"><input type="number" bind:value={cfg.roamTriggerSnr} style="width:120px" /></div>
        </div>
        <div class="form-row">
          <div class="lbl">Signal Diff Threshold (dB)<Help text="Minimum dB advantage a target AP must have over the current AP before roaming is triggered (default 8)." /></div>
          <div class="ctl"><input type="number" bind:value={cfg.signalDiffThreshold} style="width:120px" /></div>
        </div>
        <div class="form-row">
          <div class="lbl">Roam Kick Delay (ms)<Help text="Grace period after BSS transition request before disassociating an unresponsive client." /></div>
          <div class="ctl"><input type="number" bind:value={cfg.roamKickDelay} style="width:120px" /></div>
        </div>
        <div class="form-row">
          <div class="lbl">Scan / Trigger Interval (ms)<Help text="Intervals between 802.11k scans and roam attempts." /></div>
          <div class="ctl">
            <input type="number" bind:value={cfg.roamScanInterval} style="width:120px" aria-label="Roam scan interval" />
            <input type="number" bind:value={cfg.roamTriggerInterval} style="width:120px" aria-label="Roam trigger interval" />
          </div>
        </div>
        <div class="form-row">
          <div class="lbl">Band Steering Threshold (dB)<Help text="Signal advantage / threshold used when steering dual-band clients from 2.4 GHz to 5 GHz." /></div>
          <div class="ctl"><input type="number" bind:value={cfg.bandSteeringThreshold} style="width:120px" /></div>
        </div>
        <div class="form-actions">
          <button class="btn primary" on:click={save} disabled={saving}>{saving ? 'Saving…' : 'Save & Apply Live'}</button>
        </div>
      </div>
    </div>
  {/if}
{/if}

<style>
  .ugrid { grid-template-columns: repeat(auto-fit, minmax(310px, 1fr)); }
  input[type=number] {
    background: var(--panel);
    border: 1px solid var(--line);
    color: var(--ink);
    border-radius: 10px;
    padding: 10px 12px;
    font-size: 13px;
    font-family: var(--font-mono);
  }
</style>
