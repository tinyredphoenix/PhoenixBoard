<script lang="ts">
  import { go } from '../lib/stores';
  import type { JioTvStatus, JioTvUpdateCheck } from '../lib/jiotv';

  export let jio: JioTvStatus | null = null;
  export let jioUpdate: JioTvUpdateCheck | null = null;
  export let jioBusy: string = '';
  export let routerHost: string = '192.168.1.1';
  export let onCheck: () => void = () => {};
  export let onRestart: () => void = () => {};
</script>

{#if jio && (jio.helperInstalled || jio.portalConfigured)}
  <div class="panel" style="margin-top:18px">
    <div class="panel-h" style="flex-wrap:wrap">
      <h2>JioTV Management</h2>
      <span class="chip">{jio.helperInstalled ? (jio.serverUp ? 'Server Online' : 'Server Offline') : 'Portal :' + jio.portalPort}</span>
      {#if jio.helperInstalled}
        <span class="chip">{jio.needsRelogin ? 'Needs Jio OTP Login' : 'Session Authenticated'}</span>
        <span class="chip mono">{jio.version}</span>
      {/if}
      <span class="sub">
        {#if jio.helperInstalled}
          <button class="btn" style="padding:5px 11px;font-size:12px" on:click={onCheck} disabled={!!jioBusy}>
            {jioBusy === 'check' ? 'Checking…' : 'Check Update'}
          </button>
          <button class="btn" style="padding:5px 11px;font-size:12px" on:click={onRestart} disabled={!!jioBusy}>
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
          Portal detected on <span class="mono">:{jio.portalPort}</span>. Install <span class="mono">phoenixboard.jiotv</span> rpcd helper for OTP login, updates, and restart directly inside PhoenixBoard.
        {/if}
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <a class="btn" style="padding:6px 12px;font-size:12px" href={`http://${routerHost}:${jio.jiotvPort}`} target="_blank" rel="noopener">Player :{jio.jiotvPort}</a>
        <a class="btn" style="padding:6px 12px;font-size:12px" href={`http://${routerHost}:${jio.portalPort}`} target="_blank" rel="noopener">Portal :{jio.portalPort}</a>
      </div>
    </div>
  </div>
{/if}
