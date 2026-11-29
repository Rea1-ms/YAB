<script lang="ts">
  /** 面板手风琴卡片：标题可展开收起，内部按组渲染字段 */
  import { collapse } from '../../motion';
  import Icon from '../Icon.svelte';
  import FieldControl from './FieldControl.svelte';
  import { t } from '../../i18n';
  import type { ConfigArgs, Panel } from '../../types';

  let {
    dir,
    panel,
    args,
    defaultOpen = false,
    stage,
    blockActions = false,
  }: {
    dir: string;
    panel: Panel;
    args: ConfigArgs;
    defaultOpen?: boolean;
    stage?: (key: string, value: unknown) => void;
    blockActions?: boolean;
  } = $props();

  // defaultOpen 仅取初始值（首个面板展开），后续由用户点击控制
  // svelte-ignore state_referenced_locally
  let open = $state(defaultOpen);
  const id = $props.id();
</script>

<div class="acc card">
  <button
    class="head"
    type="button"
    onclick={() => (open = !open)}
    aria-expanded={open}
    aria-controls={open ? id : undefined}
  >
    <span class="heading">
      <span class="name">{$t(panel.name)}</span>
      {#if panel.tip}<span class="tip">{$t(panel.tip)}</span>{/if}
    </span>
    <span class="chevron" class:open><Icon name="chevron" /></span>
  </button>
  {#if open}
    <div class="body" {id} transition:collapse>
      {#each panel.groups as g, gi (gi)}
        <div class="group">
          {#if g.title}
            <div class="gtitle">{$t(g.title)}</div>
          {/if}
          {#each g.fields as f, fi (fi)}
            {@const fieldId = ['switch', 'text', 'number', 'select'].includes(f.type)
              ? id + '-' + gi + '-' + fi
              : undefined}
            {@const descriptionId = fieldId && f.help ? fieldId + '-help' : undefined}
            <div class="form-field" class:switch-field={f.type === 'switch'}>
              <div class="field-heading">
                {#if fieldId}
                  <label class="form-field-label" for={fieldId}>{$t(f.label)}</label>
                {:else}
                  <div class="form-field-label">{$t(f.label)}</div>
                {/if}
                {#if f.help}<div class="hint" id={descriptionId}>{$t(f.help)}</div>{/if}
              </div>
              <div class="form-field-control">
                <FieldControl
                  {dir}
                  field={f}
                  {args}
                  {stage}
                  {blockActions}
                  id={fieldId}
                  {descriptionId}
                />
              </div>
            </div>
          {/each}
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .acc {
    overflow: hidden;
  }
  .head {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 13px 16px;
    background: none;
    border: none;
    cursor: pointer;
    color: var(--text);
    font: inherit;
    text-align: start;
  }
  .head:hover {
    background: var(--panel2);
  }
  .head:focus-visible {
    outline-offset: -3px;
  }
  .head .chevron {
    color: var(--muted);
  }
  .heading,
  .field-heading {
    display: grid;
    gap: 4px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .name {
    font-weight: 650;
  }
  .tip {
    color: var(--muted);
    font-size: 12px;
    line-height: 1.5;
  }
  .body {
    padding: 8px 16px 14px;
    border-top: 1px solid var(--border);
  }
  .group + .group {
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
  }
  .gtitle {
    color: var(--muted);
    font-size: 12px;
    margin: 6px 0 2px;
  }
</style>
