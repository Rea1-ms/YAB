<script lang="ts">
  import { editor } from './stores';
  import { get } from 'svelte/store';
  import { api } from '../../shared/api/api';
  import { t, tNow } from '../../shared/i18n';
  import { navigate, pendingNavDir, type GlobalPageId, type PageId } from '../../app/router';
  import { toast } from '../../shared/utils/toast';
  import type { ConfigEntry } from '../../shared/api/types';
  import Icon from '../../shared/ui/Icon.svelte';
  import Modal from '../../shared/ui/Modal.svelte';
  import PopupMenu from '../../shared/ui/PopupMenu.svelte';

  type ConfigAction = 'add' | 'rename' | 'delete';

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
  let renameDir = $state('');
  let saveName = $state<(name: string) => Promise<boolean>>();
  $effect(() => {
    if (showRename && dir !== renameDir) showRename = false;
    if (!showRename) {
      saveName = undefined;
      renameValue = '';
    }
  });
  let showDelete = $state(false);
  const unavailable = $derived(!dir || !!configError);
  const snapshot = $derived(unavailable ? undefined : editor(dir).args);
  const defaultProfile = $derived(dir.toLowerCase() === 'default_config');

  function openConfigDialog(action: ConfigAction): void {
    if (action === 'add') {
      newName = '';
      showAdd = true;
    } else if (action === 'rename') {
      renameDir = dir;
      const session = editor(dir).beginRename(currentName);
      saveName = session.save;
      renameValue = session.name;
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
    const target = renameDir;
    const submit = saveName;
    if (target !== dir || !submit) return;
    const saved = await submit(name);
    if (
      target === dir &&
      submit === saveName &&
      renameValue.trim() === name &&
      (saved || get(editor(target).conflict))
    )
      showRename = false;
  }

  async function doDelete(): Promise<void> {
    const target = dir;
    const r = await api.profiles.remove(target);
    if (r !== undefined) {
      showDelete = false;
    }
  }
  const hasError = $derived(scan.some((profile) => !!profile.error));
</script>

<div class={['cfg-block', { attention: hasError }]}>
  <select
    class="input"
    value={dir}
    aria-label={$t('当前配置')}
    aria-describedby={hasError ? 'attention-notice' : undefined}
    onchange={onConfigChange}
    disabled={scan.length === 0}
  >
    {#each scan as c (c.dir)}
      <option value={c.dir}>
        {c.name}{c.name !== c.dir ? `（${c.dir}）` : ''}{c.error ? ` · ${$t('配置异常')}` : ''}
      </option>
    {/each}
  </select>
  <PopupMenu
    label={$t('配置操作')}
    triggerClass="btn cfg-toggle"
    panelClass="cfg-btns"
    items={[
      { value: 'add', label: $t('新建') },
      { value: 'rename', label: $t('重命名'), disabled: !$snapshot },
      {
        value: 'delete',
        label: $t('删除'),
        disabled: unavailable || defaultProfile,
        title: defaultProfile ? $t('default_config 不允许删除') : undefined,
      },
    ]}
    onselect={openConfigDialog}
  >
    {#snippet trigger()}
      {#if scan.length === 0}{$t('配置操作')}{:else}<Icon name="more" />{/if}
    {/snippet}
  </PopupMenu>
</div>

<Modal bind:open={showAdd} title={$t('新建配置')} confirmText="创建" onconfirm={doAdd}>
  <input
    class="input"
    aria-label={$t('配置名称（同时作为目录名）')}
    placeholder={$t('配置名称（同时作为目录名）')}
    bind:value={newName}
  />
</Modal>

{#key saveName}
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
{/key}

<Modal bind:open={showDelete} title={$t('删除配置')} confirmText="删除" danger onconfirm={doDelete}>
  <p>{$t('确认删除配置「{0}」？该操作不可恢复。').replace('{0}', () => currentName)}</p>
</Modal>

<style>
  .cfg-block {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--space-6);
  }
  .cfg-block.attention {
    position: relative;
  }
  .cfg-block.attention::after {
    position: absolute;
    top: -2px;
    inset-inline-start: -8px;
    pointer-events: none;
  }
  .cfg-block select {
    min-width: 0;
  }
  .cfg-block :global(.cfg-toggle) {
    display: grid;
    height: 100%;
    min-width: 34px;
    place-items: center;
    padding: 0 var(--space-6);
  }
  @media (max-width: 620px) {
    .cfg-block {
      grid-column: 2 / -1;
    }
  }
</style>
