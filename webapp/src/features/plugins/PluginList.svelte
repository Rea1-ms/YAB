<script lang="ts">
  import type { pluginProfile } from './plugin-notices.svelte';
  import { t, locale } from '../../shared/i18n';
  import { label, type Plugin } from './plugins';
  let {
    profile,
    tool,
    busy,
    error,
    select,
  }: {
    profile: ReturnType<typeof pluginProfile>;
    tool?: Plugin;
    busy: boolean;
    error: string;
    select: (plugin: Plugin) => void;
  } = $props();
  const catalog = $derived(profile.catalog);
</script>

<nav class="card" aria-label={$t('插件')}>
  {#each catalog.plugins as p (p.id)}
    {const attention = $derived(profile.issues.has(p.id))}
    <button
      class={['btn tool', { attention }]}
      aria-describedby={attention ? 'attention-notice' : undefined}
      aria-current={tool?.id === p.id ? 'true' : undefined}
      disabled={busy}
      onclick={() => tool?.id !== p.id && select(p)}
    >
      <span class={['dot', { enabled: p.enabled }]}></span
      ><strong>
        {label(p.name, $locale)}
      </strong><small class="dim">
        {p.enabled ? $t('已启用') : $t('未启用')}
      </small>
    </button>
  {:else}
    {#if !busy && !error}<p class="dim">{$t('暂无插件，可点击上方「安装插件包」。')}</p>{/if}
  {/each}
</nav>

<style>
  nav {
    display: grid;
    gap: var(--space-2);
    padding: var(--space-6);
  }
  .tool {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    text-align: start;
    gap: var(--space-8);
    background: transparent;
    border: 1px solid transparent;
    padding: var(--space-9) var(--space-10);
  }
  .tool.attention {
    grid-template-columns: auto 1fr auto auto;
  }
  .tool strong {
    overflow-wrap: anywhere;
  }
  .tool[aria-current='true'] {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    color: var(--accent);
    border-color: color-mix(in srgb, var(--accent) 18%, transparent);
  }
  .dot {
    width: 7px;
    height: 7px;
    background: var(--faint);
    border-radius: var(--radius-circle);
  }
  .dot.enabled {
    background: var(--ok);
  }
  @container (max-width:720px) {
    nav {
      grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr));
    }
  }
</style>
