<script lang="ts">
  import { bandName, bandClass } from '../lib/net';
  import { formatMbps, type RouterNode } from '../lib/usteer';

  export let routers: RouterNode[] = [];
  export let routerFilter: string = 'all';
  export let onSelect: (r: RouterNode) => void = () => {};
</script>

{#if routers.length > 1}
  <div class="cardgrid" style="margin-bottom:18px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))">
    {#each routers as r}
      <button type="button" class="gcard router-card" class:active={routerFilter === r.id} on:click={() => onSelect(r)}>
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

<style>
  .router-card { text-align: left; font: inherit; color: inherit; cursor: pointer; transition: .14s; }
  .router-card:hover { border-color: var(--accent); }
  .router-card.active { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-soft); }
</style>
