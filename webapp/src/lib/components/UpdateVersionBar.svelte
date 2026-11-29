<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from '../i18n';
  import type { UpdateInfo } from '../types';

  let {
    current,
    upstream,
    actions,
  }: {
    current: Snippet;
    upstream?: UpdateInfo['upstream'];
    actions?: Snippet;
  } = $props();
</script>

<div class="version-bar">
  <div class="version-details">
    <h2>{$t('版本与更新')}</h2>
    <span class="current">{@render current()}</span>
    {#if upstream}
      <span class="upstream">
        {$t('原始仓库：')}<a
          href={`${upstream.repository}/commit/${upstream.commit}`}
          target="_blank"
          rel="noopener noreferrer"
          title={upstream.commit}
        >
          {upstream.version} · {upstream.commit.slice(0, 8)}
        </a>
      </span>
    {/if}
  </div>
  {@render actions?.()}
</div>

<style>
  .version-bar,
  .version-details {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 14px;
  }
  .version-bar {
    justify-content: space-between;
  }
  .version-details h2 {
    margin: 0;
  }
  .current,
  .upstream {
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  .current {
    font-weight: 600;
  }
  .upstream,
  .upstream a {
    color: var(--muted);
  }
  .upstream a {
    font-family: var(--mono);
    text-decoration: none;
  }
  .upstream a:hover {
    color: var(--accent);
  }
</style>
