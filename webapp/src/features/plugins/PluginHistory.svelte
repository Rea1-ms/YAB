<script lang="ts">
  import type { pluginProfile } from './plugin-notices.svelte';
  import { t, locale } from '../../shared/i18n';
  import { active, label } from './plugins';
  import { redact, isSensitive } from '../../shared/utils/privacy';
  let {
    profile,
    busy,
    cancel,
  }: { profile: ReturnType<typeof pluginProfile>; busy: boolean; cancel: (id: string) => void } =
    $props();
  const catalog = $derived(profile.catalog);
  function display(result: unknown) {
    return redact(JSON.stringify(result, (key, value) => (isSensitive(key) ? '••••' : value), 2));
  }
</script>

{#if profile.history.length}
  <section class="card settings-card history">
    <h2>{$t('插件任务')}</h2>
    {#each profile.history as job (job.id)}
      {const p = $derived(catalog.plugins.find((p) => p.id === job.plugin_id))}
      {const failure = $derived(profile.pending.find((f) => f.id === job.id))}
      <details open={active(job)}>
        <summary
          class={{ attention: !!failure }}
          aria-describedby={failure ? 'attention-notice' : undefined}
        >
          {label(p?.name, $locale) || job.plugin_id} ·
          {label(p?.actions.find((a) => a.id === job.action_id)?.name, $locale) || job.action_id} ·
          {$t(
            {
              queued: '等待中',
              running: '运行中',
              succeeded: '已完成',
              failed: failure?.timeout || job.error?.code === 'ACTION_TIMEOUT' ? '超时' : '失败',
              cancelled: '已取消',
            }[job.state] ?? job.state,
          )}
        </summary>
        {#if active(job)}
          <button class="btn" disabled={busy} onclick={() => cancel(job.id)}>
            {$t('取消')}
          </button>
        {/if}
        {#if job.error}<p role="alert">{redact(job.error.message)}</p>{/if}
        {#if job.result !== undefined}<pre>{display(job.result)}</pre>{/if}
      </details>
    {/each}
  </section>
{/if}

<style>
  .history {
    grid-column: 2;
  }
  details + details {
    border-top: 1px solid var(--border);
  }
  details {
    padding-block: var(--space-8);
  }
  pre {
    overflow: auto;
    max-height: 24rem;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  @container (max-width:720px) {
    .history {
      grid-column: 1;
    }
  }
</style>
