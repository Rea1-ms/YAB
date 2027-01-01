<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '../../shared/i18n';
  import { shortcutSettings } from './settings-notices.svelte';
  import AccordionCard from '../../shared/ui/AccordionCard.svelte';

  let { dir, open = $bindable(true) }: { dir: string; open?: boolean } = $props();
  const shortcut = $derived(shortcutSettings(dir));
  onMount(() => {
    if (shortcut?.saved || shortcut?.error) void shortcut.sync(undefined, true);
  });
</script>

{#if shortcut}
  <AccordionCard
    title="全局启停快捷键"
    tip="仅控制此配置的调度。用 Ctrl 或 Alt 搭配字母、数字或 F1 至 F12，可加 Shift。"
    className="shortcut-settings"
    attention={!!shortcut.error}
    bind:open
  >
    <div class="form-field">
      <div class="keys">
        <input
          class="input"
          type="text"
          aria-label={$t('全局启停快捷键')}
          placeholder="Ctrl+Alt+F8"
          maxlength="48"
          bind:value={shortcut.draft}
          disabled={!shortcut.available || shortcut.busy}
        />
        <div class="actions">
          <button
            class="btn primary"
            disabled={!shortcut.available || shortcut.busy || !shortcut.draft.trim()}
            onclick={() => shortcut.sync(shortcut.draft)}
          >
            {$t('保存')}
          </button>
          <button
            class="btn"
            disabled={!shortcut.available || shortcut.busy || !shortcut.saved}
            onclick={() => shortcut.sync('')}
          >
            {$t('解除绑定')}
          </button>
          <button class="btn" disabled={shortcut.busy} onclick={() => shortcut.sync()}>
            {$t('刷新')}
          </button>
        </div>
      </div>
      <p class={{ hint: !shortcut.error }} role="status">
        {#if shortcut.error === 'conflict'}
          {$t('快捷键已被占用，请换一个组合。')}
        {:else if shortcut.error === 'invalid'}
          {$t('快捷键格式不正确')}
        {:else if shortcut.error}
          {$t('无法确认快捷键状态，请刷新。')}
        {/if}
        {#if shortcut.available}
          {$t('已保存的快捷键')} · {shortcut.saved || $t('未启用')}
        {/if}
      </p>
    </div>
  </AccordionCard>
{/if}

<style>
  .keys,
  .actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-8);
  }
  input {
    min-width: 0;
    flex: 1 1 180px;
    min-height: var(--control-height);
  }
  p {
    margin: 0;
    overflow-wrap: anywhere;
  }
</style>
