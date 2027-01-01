<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '../../shared/i18n';
  import type { DesktopUpdateState } from '../../shared/api/desktop';
  import { updates } from '../profile/notices.svelte';
  import type { UpdateInfo } from '../../shared/api/types';
  import DateTimePicker from '../../shared/ui/DateTimePicker.svelte';
  import Switch from '../../shared/ui/Switch.svelte';
  import UpdateVersionBar from './UpdateVersionBar.svelte';

  let { upstream }: { upstream?: UpdateInfo['upstream'] } = $props();

  let updateState = $state<DesktopUpdateState | null>(null);
  let requestError = $state('');
  let scheduleError = $state('');
  let savingSchedule = $state(false);
  let scheduleEnabled = $state(false);
  let scheduleTime = $state('08:00');
  const bridge = window.yabDesktop;
  $effect(() => {
    if (updateState?.enabled && updateState.latestVersion)
      updates.viewed(updateState.latestVersion);
  });
  const busy = $derived(
    !!updateState &&
      ['checking', 'downloading', 'preparing', 'installing'].includes(updateState.phase),
  );
  const downloadStatus = $derived(
    updateState?.downloadMode === 'differential'
      ? '正在差分下载…'
      : updateState?.downloadMode === 'full'
        ? '差分下载未完成，正在下载完整包…'
        : '正在准备下载…',
  );
  const status = $derived(
    updateState
      ? {
          idle: '尚未检查更新',
          checking: '正在检查更新…',
          current: '已是最新版本',
          available: '有新版本可用',
          downloading: downloadStatus,
          downloaded: '更新已下载',
          preparing: '正在停止任务并准备安装…',
          installing: '正在启动安装器…',
          error: '更新失败，可重试',
        }[updateState.phase]
      : '正在读取更新状态…',
  );
  const variant = $derived(
    { offline: '完整包', lite: '轻量包', 'lite-system': '系统工具轻量包' }[
      updateState?.variant ?? 'offline'
    ],
  );
  const error = $derived(requestError || updateState?.error || '');
  const message = $derived(
    requestError || (updateState && !updateState.enabled ? updateState.reason : error || status),
  );

  function receive(next: DesktopUpdateState): void {
    if (!updateState || next.revision >= updateState.revision) {
      updateState = next;
      scheduleEnabled = next.schedule.enabled;
      scheduleTime = next.schedule.time;
    }
  }

  async function saveSchedule(schedule: DesktopUpdateState['schedule']): Promise<void> {
    if (savingSchedule || !updateState) return;
    scheduleError = '';
    savingSchedule = true;
    scheduleEnabled = schedule.enabled;
    scheduleTime = schedule.time;
    try {
      if (!bridge?.setUpdateSchedule) throw new Error('Unavailable');
      receive(await bridge.setUpdateSchedule(schedule));
    } catch {
      scheduleEnabled = updateState.schedule.enabled;
      scheduleTime = updateState.schedule.time;
      scheduleError = '更新检查设置保存失败，请重试';
    } finally {
      savingSchedule = false;
    }
  }

  async function run(
    action: 'checkUpdate' | 'downloadUpdate' | 'installUpdate',
    automatic = false,
  ): Promise<void> {
    requestError = '';
    try {
      const method = bridge?.[action];
      if (!method) {
        requestError = '桌面更新不可用';
        return;
      }
      receive(
        action === 'checkUpdate'
          ? await bridge!.checkUpdate!(automatic ? { automatic: true } : undefined)
          : await method(),
      );
    } catch {
      requestError = {
        checkUpdate: '检查更新失败，请稍后重试',
        downloadUpdate: '下载更新失败，请稍后重试',
        installUpdate: '安装未完成，请重试',
      }[action];
    }
  }

  onMount(() => {
    let active = true;
    const unsubscribe = bridge?.onUpdateState?.(receive);
    void (async () => {
      try {
        const next = await bridge?.getUpdateState?.();
        if (!active) return;
        if (!next) {
          requestError = '桌面更新不可用';
          return;
        }
        receive(next);
        if (next.enabled) await run('checkUpdate', true);
      } catch {
        if (active) requestError = '读取更新状态失败，请稍后重试';
      }
    })();
    return () => {
      active = false;
      unsubscribe?.();
    };
  });
</script>

<UpdateVersionBar {upstream}>
  {#snippet current()}
    {$t('当前版本：')}{updateState?.currentVersion ?? '…'}{#if updateState?.enabled}
      · {$t(variant)}
    {/if}
  {/snippet}
</UpdateVersionBar>
<section class="card settings-card desktop-update" aria-busy={busy}>
  <div class="update-heading">
    <h2>{$t('版本与更新')}</h2>
    <div class="actions">
      {#if updateState?.enabled}
        <button
          class="btn"
          disabled={busy || updateState.phase === 'downloaded'}
          onclick={() => void run('checkUpdate')}
        >
          {$t('检查更新')}
        </button>
      {/if}
      <span class={['status', { error: !!error }]} role="status" aria-live="polite">
        {$t(message)}
      </span>
      {#if updateState?.enabled}
        {#if
          updateState.phase === 'available' ||
          (updateState.phase === 'error' && updateState.latestVersion)
        }
          <button class="btn primary" onclick={() => void run('downloadUpdate')}>
            {$t('下载更新')}
          </button>
        {/if}
        {#if updateState.phase === 'downloaded'}
          <button
            class="btn primary attention"
            aria-describedby="attention-notice"
            onclick={() => void run('installUpdate')}
          >
            {$t('重启并更新')}
          </button>
        {/if}
      {/if}
    </div>
  </div>
  {#if updateState?.latestVersion}
    <p class="latest-version">{$t('新版本：')}{updateState.latestVersion}</p>
  {/if}
  {#if updateState?.lastResult}<p class="result">{$t(updateState.lastResult)}</p>{/if}
  {#if updateState?.enabled}
    <div class="schedule">
      <div class="form-field switch-field">
        <label class="form-field-label" for="update-schedule-enabled">{$t('定时检查更新')}</label>
        <Switch
          id="update-schedule-enabled"
          label="定时检查更新"
          checked={scheduleEnabled}
          disabled={savingSchedule}
          onchange={(enabled) => void saveSchedule({ enabled, time: scheduleTime })}
        />
      </div>
      {#if scheduleEnabled}
        <DateTimePicker
          id="update-schedule-time"
          date={false}
          label={$t('检查时间')}
          value={scheduleTime}
          disabled={savingSchedule}
          oncommit={(time) => void saveSchedule({ enabled: true, time })}
        />
      {/if}
      <p class="hint">{$t('安装前会停止所有任务，下载期间任务可以继续运行。')}</p>
    </div>
    {#if scheduleError}<p class="schedule-error" role="alert">{$t(scheduleError)}</p>{/if}
  {/if}
  {#if updateState?.phase === 'downloading'}
    <progress
      max="100"
      value={updateState.total ? updateState.percent : undefined}
      aria-label={$t('下载进度')}
    ></progress>
    {#if updateState.total}
      <p class="transfer">
        {updateState.percent.toFixed(1)}% · {(updateState.transferred / 1048576).toFixed(1)} /
        {(updateState.total / 1048576).toFixed(1)}
        {$t('兆字节')}
      </p>
    {/if}
  {:else if updateState?.phase === 'preparing' || updateState?.phase === 'installing'}
    <progress aria-label={$t(status)}></progress>
    <p class="transfer">{$t('安装进度将在安装窗口显示，完成后会自动打开 YAB。')}</p>
  {/if}
  {#if updateState?.notes}<pre class="notes">{updateState.notes}</pre>{/if}
</section>

<style>
  .update-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-10) var(--space-20);
  }
  .update-heading h2 {
    margin: 0;
  }
  .actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-12);
  }
  .schedule {
    margin-top: var(--space-12);
    border-top: 1px solid var(--border);
    padding-top: var(--space-4);
  }
  .schedule-error {
    color: var(--danger);
    font-size: var(--font-size-caption);
    margin: var(--space-4) 0 0;
  }
  .status {
    min-height: 1.5em;
    overflow-wrap: anywhere;
  }
  .schedule .hint {
    margin: var(--space-6) 0 0;
  }
  .latest-version {
    margin-block: var(--space-8) 0;
  }
  .latest-version,
  .hint,
  .transfer {
    font-size: var(--font-size-caption);
    color: var(--muted);
    line-height: 1.6;
  }
  .error {
    color: var(--danger);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .notes {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font: inherit;
    max-height: 260px;
    overflow: auto;
  }
  .result {
    color: var(--muted);
  }
  progress {
    width: 100%;
    accent-color: var(--accent);
    margin-top: var(--space-12);
  }
</style>
