<script lang="ts">
  import { t } from '../../shared/i18n';
  import { forgetProfileDraft } from '../settings/settings-drafts.svelte';
  import type { editor } from './stores';
  let { dir, profile }: { dir: string; profile: ReturnType<typeof editor> } = $props();
  const conflict = $derived(profile.conflict);
  function discard() {
    forgetProfileDraft(dir);
    profile.resolve(false);
  }
</script>

{#if $conflict}
  <aside role="alert">
    <strong>{$t('配置已在其他地方修改，自动保存已暂停')} · {dir}</strong>
    <details>
      <summary>{$t('查看最新值和未保存的修改')}</summary>
      {#each Object.entries($conflict.mine) as [key, value] (key)}
        <p>{key}</p>
        <pre>{$t('最新值')} {JSON.stringify($conflict.latest[key], null, 2)}</pre>
        <pre>{$t('我的修改')} {JSON.stringify(value, null, 2)}</pre>
      {:else}
        <pre>{JSON.stringify($conflict.changed, null, 2)}</pre>
      {/each}
    </details>
    <button class="btn" onclick={discard}>{$t('放弃本页修改，使用最新值')}</button>
    {#if Object.keys($conflict.mine).length}
      <button class="btn primary" onclick={() => profile.resolve(true)}>
        {$t('按最新版本保存我的修改')}
      </button>
    {/if}
  </aside>
{/if}

<style>
  aside {
    position: fixed;
    bottom: 16px;
    right: 16px;
    z-index: 1100;
    color: var(--text);
    background: var(--panel);
    border: var(--control-border);
    border-radius: var(--radius-card);
    padding: var(--space-16);
    max-width: min(540px, 90vw);
    box-shadow: 0 4px 20px #0003;
  }
  details {
    margin: var(--space-10) 0;
    max-height: 45vh;
    overflow: auto;
  }
  summary {
    cursor: pointer;
  }
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  button {
    margin: var(--space-4);
  }
</style>
