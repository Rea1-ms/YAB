<script lang="ts">
  import { scale } from 'svelte/transition';
  import { api } from '../api';
  import { t, tNow } from '../i18n';
  import { motionDuration } from '../motion';
  import { navigate, pendingNavDir, type GlobalPageId, type PageId } from '../router';
  import { forgetProfileDraft } from '../settings-drafts.svelte';
  import { toast } from '../toast';
  import type { ConfigEntry } from '../types';
  import Icon from './Icon.svelte';
  import Modal from './Modal.svelte';

  let {
    scan,
    dir,
    page,
    globalPage,
    currentName,
    configError,
  }: {
    scan: ConfigEntry[];
    dir: string;
    page: PageId;
    globalPage: GlobalPageId | null;
    currentName: string;
    configError?: string;
  } = $props();

  // —— 新建 / 重命名 / 删除 ——
  let showAdd = $state(false);
  let newName = $state('');
  let showRename = $state(false);
  let renameValue = $state('');
  let showDelete = $state(false);
  let showConfigActions = $state(false);
  let configActions: HTMLDivElement;
  let configActionsButton: HTMLButtonElement;

  function dismissConfigActions(event: MouseEvent): void {
    if (showConfigActions && !configActions.contains(event.target as Node))
      showConfigActions = false;
  }

  function onMenuKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !showConfigActions) return;
    showConfigActions = false;
    configActionsButton.focus();
  }

  function onConfigActionsFocusout(event: FocusEvent): void {
    if (event.relatedTarget instanceof Node && !configActions.contains(event.relatedTarget)) {
      showConfigActions = false;
    }
  }

  function openConfigDialog(action: 'add' | 'rename' | 'delete'): void {
    configActionsButton.focus({ preventScroll: true });
    showConfigActions = false;
    if (action === 'add') {
      newName = '';
      showAdd = true;
    } else if (action === 'rename') {
      renameValue = currentName;
      showRename = true;
    } else {
      showDelete = true;
    }
  }

  function onConfigChange(e: Event): void {
    const v = (e.currentTarget as HTMLSelectElement).value;
    if (v && (v !== dir || globalPage)) navigate(v, page);
  }

  async function doAdd(): Promise<void> {
    const name = newName.trim();
    if (!name) {
      toast('info', tNow()('请输入配置名称'));
      return;
    }
    const r = await api.profiles.create(name);
    if (r !== undefined) {
      showAdd = false;
      newName = '';
      pendingNavDir.set(name); // 服务端以 name 作为目录名
    }
  }

  async function doRename(): Promise<void> {
    const name = renameValue.trim();
    if (!name) {
      toast('info', tNow()('名称不能为空'));
      return;
    }
    const r = await api.profiles.rename(dir, name);
    if (r !== undefined) showRename = false;
  }

  async function doDelete(): Promise<void> {
    const target = dir;
    const r = await api.profiles.remove(target);
    if (r !== undefined) {
      forgetProfileDraft(target);
      showDelete = false;
    }
  }
</script>

<svelte:window onclick={dismissConfigActions} onkeydown={onMenuKeydown} />

<div class="cfg-block">
  <select
    class="input"
    value={dir}
    aria-label={$t('当前配置')}
    onchange={onConfigChange}
    disabled={scan.length === 0}
  >
    {#each scan as c (c.dir)}
      <option value={c.dir}>{c.name}{c.name !== c.dir ? `（${c.dir}）` : ''}</option>
    {/each}
  </select>
  <div class="cfg-actions" bind:this={configActions} onfocusout={onConfigActionsFocusout}>
    <button
      class="btn cfg-toggle"
      type="button"
      bind:this={configActionsButton}
      aria-label={$t('配置操作')}
      title={$t('配置操作')}
      aria-expanded={showConfigActions}
      aria-controls={showConfigActions ? 'config-actions' : undefined}
      onclick={() => (showConfigActions = !showConfigActions)}
    >
      <Icon name="more" />
    </button>
    {#if showConfigActions}
      <div
        class="cfg-btns"
        id="config-actions"
        transition:scale={{ duration: motionDuration(140), start: 0.97 }}
      >
        <button type="button" onclick={() => openConfigDialog('add')}>{$t('新建')}</button>
        <button
          type="button"
          disabled={!dir || !!configError}
          onclick={() => openConfigDialog('rename')}
        >
          {$t('重命名')}
        </button>
        <button
          type="button"
          disabled={!dir || !!configError || dir.toLowerCase() === 'default_config'}
          title={dir.toLowerCase() === 'default_config'
            ? $t('default_config 不允许删除')
            : undefined}
          onclick={() => openConfigDialog('delete')}
        >
          {$t('删除')}
        </button>
      </div>
    {/if}
  </div>
</div>

<Modal bind:open={showAdd} title={$t('新建配置')} confirmText="创建" onconfirm={doAdd}>
  <input
    class="input"
    aria-label={$t('配置名称（同时作为目录名）')}
    placeholder={$t('配置名称（同时作为目录名）')}
    bind:value={newName}
  />
</Modal>

<Modal
  bind:open={showRename}
  title={$t('重命名「{0}」').replace('{0}', () => currentName)}
  confirmText="确定"
  onconfirm={doRename}
>
  <input
    class="input"
    aria-label={$t('新的显示名称')}
    placeholder={$t('新的显示名称')}
    bind:value={renameValue}
  />
</Modal>

<Modal bind:open={showDelete} title={$t('删除配置')} confirmText="删除" danger onconfirm={doDelete}>
  <p>{$t('确认删除配置「{0}」？该操作不可恢复。').replace('{0}', () => currentName)}</p>
</Modal>

<style>
  .cfg-block {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 6px;
  }
  .cfg-block select {
    min-width: 0;
  }
  .cfg-actions {
    position: relative;
  }
  .cfg-toggle {
    display: grid;
    height: 100%;
    min-width: 34px;
    place-items: center;
    padding: 0 6px;
  }
  .cfg-btns {
    position: absolute;
    z-index: 3;
    inset: calc(100% + 5px) 0 auto auto;
    min-width: 126px;
    padding: var(--menu-padding);
    border: 1px solid var(--border);
    border-radius: var(--menu-radius);
    background: var(--menu-background);
    box-shadow: var(--menu-shadow);
    transform-origin: top right;
  }
  .cfg-btns button {
    display: block;
    width: 100%;
    border: 0;
    min-block-size: var(--menu-item-height);
    border-radius: var(--menu-item-radius);
    background: none;
    color: var(--text);
    padding: var(--menu-item-padding);
    text-align: start;
    white-space: nowrap;
    font: inherit;
    cursor: pointer;
  }
  .cfg-btns button:hover:not(:disabled) {
    background: var(--menu-item-highlight);
  }
  .cfg-btns button:focus-visible {
    outline-offset: -2px;
  }
  .cfg-btns button:disabled {
    color: var(--muted);
    opacity: 0.55;
    cursor: not-allowed;
  }
  @media (max-width: 620px) {
    .cfg-block {
      grid-column: 2 / -1;
    }
  }
</style>
