<script module lang="ts">
  import type { DirectoryEntry } from '../../shared/ui/SectionDirectory.svelte';

  export const desktopSettingsEntry = {
    id: 'settings-desktop',
    label: '桌面应用',
    defaultOpen: false,
  } satisfies DirectoryEntry;
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import { closeActions, type CloseAction } from '../../shared/api/desktop';
  import { t, tNow } from '../../shared/i18n';
  import { toast } from '../../shared/utils/toast';
  import AccordionCard from '../../shared/ui/AccordionCard.svelte';

  let { open = $bindable(desktopSettingsEntry.defaultOpen) }: { open?: boolean } = $props();
  const desktop = window.yabDesktop;
  let saved = $state<CloseAction>();
  let draft = $state<CloseAction>();

  $effect(() => {
    if (!desktop?.getCloseAction) return;
    const previous = untrack(() => saved);
    let cancelled = false;
    void desktop
      .getCloseAction()
      .then((value) => {
        if (!cancelled && saved === previous) saved = value;
      })
      .catch(() => {
        if (!cancelled) toast('error', tNow()('无法读取桌面设置'));
      });
    return () => {
      cancelled = true;
    };
  });

  async function save(action: CloseAction): Promise<void> {
    if (!desktop?.setCloseAction || action === saved || draft) return;
    draft = action;
    try {
      saved = await desktop.setCloseAction(action);
      toast('success', tNow()('桌面设置已保存'));
    } catch {
      toast('error', tNow()('无法保存桌面设置'));
    } finally {
      draft = undefined;
    }
  }
</script>

{#if desktop?.getCloseAction}
  <AccordionCard
    title={desktopSettingsEntry.label}
    tip="适用于当前桌面应用，选择后立即生效。"
    className="desktop-settings"
    anchorId={desktopSettingsEntry.id}
    bind:open
  >
    <div class="form-field">
      <label class="form-field-label" for="desktop-close-action">{$t('关闭窗口时的操作')}</label>
      <div class="form-field-control">
        <select
          id="desktop-close-action"
          class="input"
          value={draft ?? saved ?? '询问'}
          disabled={saved === undefined || draft !== undefined}
          onchange={(event) => void save(event.currentTarget.value as CloseAction)}
        >
          {#each closeActions as option (option)}
            <option value={option}>{$t(option)}</option>
          {/each}
        </select>
        <p class="hint">{$t('仅关闭窗口会隐藏到托盘；轻量模式会释放界面，后台任务继续运行。')}</p>
      </div>
    </div>
  </AccordionCard>
{/if}
