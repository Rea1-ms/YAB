<script lang="ts">
  import { untrack } from 'svelte';
  import { closeActions, type CloseAction } from '../desktop';
  import { t, tNow } from '../i18n';
  import { toast } from '../toast';

  const desktop = window.yabDesktop;
  let {
    draft = $bindable(),
    saved = $bindable(),
  }: {
    draft?: CloseAction;
    saved?: CloseAction;
  } = $props();
  const action = $derived(draft ?? saved ?? '询问');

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

  export async function save(): Promise<boolean> {
    if (!draft) return true;
    if (!desktop?.setCloseAction) return false;
    try {
      saved = await desktop.setCloseAction(draft);
      draft = undefined;
      return true;
    } catch {
      toast('error', tNow()('无法保存桌面设置'));
      return false;
    }
  }
</script>

{#if desktop?.getCloseAction}
  <section class="card settings-card desktop-settings">
    <h2>{$t('桌面应用')}</h2>
    <div class="form-field">
      <label class="form-field-label" for="desktop-close-action">{$t('关闭窗口时的操作')}</label>
      <div class="form-field-control">
        <select
          id="desktop-close-action"
          class="input"
          value={action}
          disabled={saved === undefined}
          onchange={(event) => {
            const value = event.currentTarget.value as CloseAction;
            draft = value === saved ? undefined : value;
          }}
        >
          {#each closeActions as option (option)}
            <option value={option}>{$t(option)}</option>
          {/each}
        </select>
        <p class="hint">{$t('仅关闭窗口会隐藏到托盘；轻量模式会释放界面，后台任务继续运行。')}</p>
        <p class="hint">{$t('适用于当前桌面应用，保存后立即生效。')}</p>
      </div>
    </div>
  </section>
{/if}
