<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '../i18n';
  import AccordionCard from './AccordionCard.svelte';

  let { dir }: { dir: string } = $props();
  const shortcut = window.yabDesktop?.shortcut;
  let id = $state<string>();
  let saved = $state('');
  let draft = $state('');
  let busy = $state(false);
  let error = $state('');

  async function sync(key?: string) {
    if (!shortcut || busy) return;
    busy = true;
    try {
      const result = await shortcut(dir, key, id);
      if (result.id) {
        id = result.id;
        saved = draft = result.key ?? '';
      }
      error = result.error;
    } catch {
      error = 'unavailable';
    } finally {
      if (error === 'missing' || error === 'unavailable') id = undefined;
      busy = false;
    }
  }
  onMount(() => void sync());
</script>

{#if shortcut}
  <AccordionCard title="全局启停快捷键" className="shortcut-settings" collapsible={false}>
    <p class="dim">
      {$t('仅控制此配置的调度。用 Ctrl 或 Alt 搭配字母、数字或 F1 至 F12，可加 Shift。')}
    </p>
    <div class="keys">
      <input
        type="text"
        aria-label={$t('全局启停快捷键')}
        placeholder="Ctrl+Alt+F8"
        maxlength="48"
        bind:value={draft}
        disabled={!id || busy}
      />
      <button
        class="btn primary"
        disabled={!id || busy || !draft.trim()}
        onclick={() => sync(draft)}
      >
        {$t('保存')}
      </button>
      <button class="btn" disabled={!id || busy || !saved} onclick={() => sync('')}>
        {$t('解除绑定')}
      </button>
      <button class="btn" disabled={busy} onclick={() => sync()}>{$t('刷新')}</button>
    </div>
    <p role="status">
      {#if error === 'conflict'}
        {$t('快捷键已被占用，请换一个组合。')}
      {:else if error === 'invalid'}
        {$t('快捷键格式不正确')}
      {:else if error}
        {$t('无法确认快捷键状态，请刷新。')}
      {/if}
      {#if id}
        {$t('已保存的快捷键')} · {saved || $t('未启用')}
      {/if}
    </p>
  </AccordionCard>
{/if}

<style>
  .keys {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }
  input {
    min-width: 0;
    flex: 1 1 140px;
    border: 1px solid var(--border);
    border-radius: 6px;
    color: var(--text);
    background: var(--panel2);
    padding: 7px;
  }
  p {
    margin: 0;
    overflow-wrap: anywhere;
    font-size: 13px;
  }
</style>
