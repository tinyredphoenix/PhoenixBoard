<script lang="ts">
  import Icon from './Icon.svelte';
  import { nav } from '../lib/nav';
  import { plugins, buildNav } from '../lib/plugins';
  import { route, go } from '../lib/stores';
  import { APP_NAME, UPSTREAM_NAME, UPSTREAM_AUTHOR, UPSTREAM_EMAIL, UPSTREAM_URL, REPO_URL } from '../lib/brand';

  export let open: boolean = false;
  export let onNavigate: () => void = () => {};

  const version = __APP_VERSION__;

  $: groups = buildNav(nav, $plugins);

  function navigate(id: string) {
    go(id);
    onNavigate();
  }
</script>

<nav class="sidebar" class:open aria-label="Main navigation">
  {#each groups as group}
    <div class="nav-label">{group.label}</div>
    <div class="nav-group">
      {#each group.items as item}
        <button class="nav-item" class:active={$route === item.id} on:click={() => navigate(item.id)}>
          <Icon name={item.icon} />
          {item.label}
          {#if item.soon}<span class="tag">soon</span>{/if}
        </button>
      {/each}
    </div>
  {/each}

  <div class="nav-foot">
    <div class="ver">{APP_NAME} {version}-beta</div>
    <div>Fork of <a href={UPSTREAM_URL} target="_blank" rel="noopener">{UPSTREAM_NAME}</a> by <a href={`mailto:${UPSTREAM_EMAIL}`}>{UPSTREAM_AUTHOR}</a></div>
    <a class="gh" href={REPO_URL} target="_blank" rel="noopener"><svg><use href="#i-github" /></svg> GitHub</a>
  </div>
</nav>
