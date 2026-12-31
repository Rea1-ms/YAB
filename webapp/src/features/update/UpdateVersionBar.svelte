<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from '../../shared/i18n';
  import type { UpdateInfo } from '../../shared/api/types';

  let { current, upstream }: { current: Snippet; upstream?: UpdateInfo['upstream'] } = $props();
</script>

<header class="version-bar">
  <img src="/favicon.ico" alt="" width="64" height="64" />
  <div class="version-details">
    <h2>YAB</h2>
    <div class="current">{@render current()}</div>
    {#if upstream}
      <div class="upstream">
        {$t('原始仓库：')}<a
          class="mono"
          href={`${upstream.repository}/commit/${upstream.commit}`}
          target="_blank"
          rel="noopener noreferrer"
          title={upstream.commit}
        >
          {upstream.version} · {upstream.commit.slice(0, 8)}
        </a>
      </div>
    {/if}
    <div class="links">
      <a href="https://github.com/Rea1-ms/YAB" target="_blank" rel="noopener noreferrer">
        {$t('项目主页')}
      </a>
      <a href="https://github.com/Rea1-ms/YAB/releases" target="_blank" rel="noopener noreferrer">
        {$t('发行记录')}
      </a>
      <a href="https://www.gnu.org/licenses/gpl-3.0.html" target="_blank" rel="noopener noreferrer">
        GPL-3.0
      </a>
    </div>
  </div>
</header>

<style>
  .version-bar {
    display: flex;
    align-items: center;
    gap: clamp(var(--space-12), 2vw, 22px);
    padding: var(--space-6) var(--space-4) var(--space-10);
    font-size: var(--font-size-control);
  }
  img {
    width: clamp(44px, 8vw, 64px);
    height: auto;
  }
  .version-details {
    display: grid;
    gap: var(--space-5);
    min-width: 0;
    overflow-wrap: anywhere;
  }
  h2 {
    margin: 0;
    font-size: var(--font-size-display);
  }
  .upstream {
    color: var(--muted);
  }
  .links {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-6) var(--space-16);
    margin-top: var(--space-4);
  }
  a {
    color: var(--accent);
    text-decoration: none;
  }
  a:hover {
    text-decoration: underline;
  }
</style>
