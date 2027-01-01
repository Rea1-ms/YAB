<script lang="ts">
  /** 按组渲染配置字段，可选展开与收起交互。 */
  import AccordionCard from '../../../shared/ui/AccordionCard.svelte';
  import FieldControl from './FieldControl.svelte';
  import { trackInput } from '../input';
  import { t } from '../../../shared/i18n';
  import type { ConfigArgs, Panel } from '../../../shared/api/types';
  import { readWhenVisible, type PanelBadge } from '../notices.svelte';

  let {
    dir,
    panel,
    args,
    collapsible = true,
    open = $bindable(false),
    anchorId,
    badge,
  }: {
    dir: string;
    panel: Panel;
    args: ConfigArgs;
    collapsible?: boolean;
    open?: boolean;
    anchorId?: string;
    badge?: PanelBadge;
  } = $props();

  const id = $props.id();
  let activityChanged = $state(false);
  $effect(() => {
    if (badge?.fields.get('__activity_actions')?.kind === 'activity') activityChanged = true;
  });
</script>

{#snippet fields()}
  {#each panel.groups as g, gi (gi)}
    <div
      class="group"
      oninputcapture={panel.page === 'settings' ? undefined : (event) => trackInput(dir, event)}
    >
      {#if g.title}
        <h3 class="gtitle" id={anchorId ? anchorId + '-' + gi : undefined} tabindex="-1">
          {$t(g.title)}
        </h3>
      {/if}
      {#each g.fields as f, fi (fi)}
        {const key = $derived(id + '-' + gi + '-' + fi)}
        {const fieldId = $derived(
          [
            'switch',
            'text',
            'number',
            'select',
            'student_text',
            'sweep_editor',
            'tag_list',
          ].includes(f.type)
            ? key
            : undefined,
        )}
        {const descriptionId = $derived(f.help ? key + '-help' : undefined)}
        {const notice = $derived(f.key ? badge?.fields.get(f.key) : undefined)}
        <div
          class={[
            'form-field',
            { 'switch-field': f.type === 'switch', 'short-number-field': f.type === 'number' },
          ]}
        >
          <div
            class="field-heading"
            {@attach notice && notice.kind !== 'review' ? readWhenVisible(notice) : undefined}
          >
            {#if fieldId}
              <label class={['form-field-label', { unread: !!notice }]} for={fieldId}>
                {$t(f.label)}
              </label>
            {:else}
              <div
                class={[
                  'form-field-label',
                  { unread: !!notice, attention: !!f.key && badge?.pendingField === f.key },
                ]}
                id={key + '-label'}
              >
                {$t(f.label)}
              </div>
            {/if}
            {#if f.help}<div class="hint" id={descriptionId}>{$t(f.help)}</div>{/if}
            {#if activityChanged && f.key === '__activity_actions'}
              <div class="hint" role="status">{$t('当前区服的活动支持已更新。')}</div>
            {/if}
          </div>
          <div
            class="form-field-control"
            data-config-key={f.type === 'lesson_editor' ? f.key : undefined}
            {@attach notice?.kind === 'review' ? readWhenVisible(notice) : undefined}
            role={fieldId ? undefined : 'group'}
            aria-labelledby={fieldId ? undefined : key + '-label'}
            aria-describedby={fieldId ? undefined : descriptionId}
          >
            <FieldControl {dir} field={f} {args} id={fieldId} {descriptionId} />
          </div>
        </div>
      {/each}
    </div>
  {/each}
{/snippet}

<AccordionCard
  title={panel.name}
  tip={panel.tip}
  {collapsible}
  {anchorId}
  unread={badge?.unread}
  attention={badge?.attention}
  bind:open
>
  {@render fields()}
</AccordionCard>

<style>
  .field-heading {
    display: grid;
    gap: var(--space-4);
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .group + .group {
    margin-top: var(--space-8);
    padding-top: var(--space-8);
    border-top: 1px solid var(--border);
  }
  .gtitle {
    color: var(--text);
    font-size: var(--font-size-body);
    font-weight: var(--weight-strong);
    margin: var(--space-6) 0 var(--space-2);
    scroll-margin-block-start: calc(var(--page-title-height, 0px) + 12px);
  }
</style>
