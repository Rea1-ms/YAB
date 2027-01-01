<script lang="ts">
  import { t } from '../i18n';
  import { isSensitive, redact } from '../utils/privacy';
  import type { ConflictRow } from '../utils/merge';
  let {
    dir,
    rows,
    onresolve,
    canKeep = true,
    title,
  }: {
    dir: string;
    rows: ConflictRow[];
    onresolve: (keep: boolean) => void;
    canKeep?: boolean;
    title?: string;
  } = $props();
  function renderValue(value: unknown) {
    if (typeof value === 'string' && value) return redact(value);
    return redact(
      JSON.stringify(value, (key, item) => (isSensitive(key) ? '••••' : item), 2) ?? '—',
    );
  }
</script>

<aside role="alert">
  <strong>{title ?? $t('配置已在其他地方修改，自动保存已暂停')} · {dir}</strong>
  <details>
    <summary>{$t('查看最新值和未保存的修改')}</summary>
    {#each rows as row (row)}
      <p>{row.key}</p>
      {#if isSensitive(row.key)}
        <p>{$t('敏感字段已修改，内容已隐藏')}</p>
      {:else}
        <pre>{$t('原始值')} {renderValue(row.base)}</pre>
        <pre>{$t('最新值')} {renderValue(row.latest)}</pre>
        <pre>{$t('我的修改')} {renderValue(row.mine)}</pre>
      {/if}
    {/each}
  </details>
  <button class="btn" onclick={() => onresolve(false)}>
    {$t(title ? '使用最新值' : '放弃本页修改，使用最新值')}
  </button>
  {#if canKeep}
    <button class="btn primary" onclick={() => onresolve(true)}>
      {$t(title ? '保留我的修改' : '按最新版本保存我的修改')}
    </button>
  {/if}
</aside>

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
    max-height: calc(100dvh - 32px);
    overflow: auto;
    overflow-wrap: anywhere;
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
  p,
  pre {
    margin: var(--space-4) 0;
  }
  @media (max-height: 400px) {
    aside {
      bottom: 6px;
      right: 6px;
      max-width: calc(100vw - 12px);
      max-height: calc(100dvh - 12px);
      padding: var(--space-8);
    }
    details {
      max-height: none;
      margin: var(--space-4) 0;
    }
  }
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  button {
    margin: var(--space-4);
  }
</style>
