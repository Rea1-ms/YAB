<script lang="ts">
  /** 全局页：更新设置（setup.toml）与帮助文档 */
  import { api } from '../../shared/api/api';
  import { connected } from '../../shared/api/connection';

  import { toast } from '../../shared/utils/toast';
  import { t, tNow } from '../../shared/i18n';
  import DesktopUpdate from './DesktopUpdate.svelte';
  import UpdateVersionBar from './UpdateVersionBar.svelte';
  import type { ShaTestResult, UpdateInfo } from '../../shared/api/types';

  // —— 更新设置 ——
  let info = $state<UpdateInfo | null>(null);
  let repo = $state('');
  let shaMethod = $state('');
  let testingSha = $state(false);
  let shaResult = $state<ShaTestResult | null>(null);

  const REPOS: [string, string][] = [
    ['https://github.com/pur1fying/blue_archive_auto_script.git', 'GitHub 主仓库'],
    ['https://gitee.com/pur1fy/blue_archive_auto_script.git', 'Gitee 国内镜像'],
    ['https://gitcode.com/m0_74686738/blue_archive_auto_script.git', 'GitCode 国内镜像'],
    ['https://e.coding.net/g-jbio0266/baas/blue_archive_auto_script.git', '腾讯工蜂 国内镜像'],
  ];

  async function load(): Promise<void> {
    const r = await api.update.get();
    if (r) {
      info = r;
      repo = r.repo_url_http ?? '';
      shaMethod = r.get_remote_sha_method ?? '';
    }
  }

  const editable = $derived(info?.has_setup_toml === true);

  async function saveRepo(url: string): Promise<void> {
    const r = await api.update.save({ repo_url_http: url });
    if (r) {
      info = r;
      repo = r.repo_url_http ?? '';
    }
  }

  async function saveShaMethod(): Promise<void> {
    if (!info || shaMethod === (info.get_remote_sha_method ?? '')) return;
    const r = await api.update.save({ get_remote_sha_method: shaMethod });
    if (r) {
      info = r;
      shaMethod = r.get_remote_sha_method ?? '';
      toast('success', tNow()('SHA 获取方式已保存'));
    }
  }

  async function testSha(): Promise<void> {
    testingSha = true;
    shaResult = null;
    try {
      shaResult = (await api.update.testSha(repo)) ?? null;
    } finally {
      testingSha = false;
    }
  }

  $effect(() => {
    if ($connected) void load();
  });
</script>

{#if window.yabDesktop?.getUpdateState}
  <DesktopUpdate upstream={info?.upstream} />
{:else}
  <UpdateVersionBar upstream={info?.upstream}>
    {#snippet current()}
      {$t('当前版本：')}{info?.current_version ?? '…'}
    {/snippet}
  </UpdateVersionBar>
  <section class="card settings-card web-update">
    <h2>{$t('版本与更新')}</h2>
    {#if info && !editable}
      <p class="hint">{$t('未找到 setup.toml，网页端无法配置更新仓库。')}</p>
    {/if}
    {#if editable}
      <div class="form-field">
        <label class="form-field-label" for="upd-repo">{$t('Git 更新仓库')}</label>
        <div class="form-field-control">
          <select
            id="upd-repo"
            class="input"
            value={repo}
            onchange={(e) => void saveRepo((e.currentTarget as HTMLSelectElement).value)}
          >
            <option value="" disabled>{$t('请选择')}</option>
            {#each REPOS as [url, label] (url)}
              <option value={url}>{$t(label)}</option>
            {/each}
          </select>
          <div class="row">
            <button class="btn" type="button" disabled={testingSha} onclick={() => void testSha()}>
              {testingSha ? $t('测试中…') : $t('测试仓库连接')}
            </button>
          </div>
          {#if shaResult}
            {const sr = $derived(shaResult)}
            {#if sr.ok && sr.sha}
              <div class="result ok">
                {$t('连接正常：SHA {0}…（耗时 {1} 秒）')
                  .replace('{0}', () => sr.sha!.slice(0, 12))
                  .replace('{1}', () => String(sr.elapsed ?? '?'))}
              </div>
            {:else}
              <div class="result err">
                {$t('连接失败：{0}').replace('{0}', () => sr.error ?? sr.sha ?? tNow()('未知错误'))}
              </div>
            {/if}
          {/if}
        </div>
      </div>

      <div class="form-field">
        <label class="form-field-label" for="upd-sha">{$t('SHA获取方式')}</label>
        <div class="form-field-control">
          <select
            id="upd-sha"
            class="input"
            value={shaMethod}
            onchange={(e) => {
              shaMethod = e.currentTarget.value;
              void saveShaMethod();
            }}
          >
            <option value="">{$t('自动选择')}</option>
            <option value="github">{$t('GitHub 主仓库')}</option>
            <option value="gitee">{$t('Gitee 国内镜像')}</option>
            <option value="gitcode">{$t('GitCode 国内镜像')}</option>
            <option value="tencent_c_coding">{$t('腾讯工蜂 国内镜像')}</option>
          </select>
          <div class="help">{$t('取远端最新提交 SHA 的方式，保存后用于检查更新')}</div>
        </div>
      </div>
    {/if}
  </section>
{/if}

<style>
  .form-field {
    max-inline-size: 420px;
  }
  .row {
    display: flex;
    gap: var(--space-8);
  }
  .result {
    font-size: var(--font-size-detail);
    border-radius: var(--radius-control);
    padding: var(--space-6) var(--space-10);
    word-break: break-all;
    max-width: 560px;
  }
  .result.ok {
    color: var(--ok);
    background: var(--ok-soft);
    border: 1px solid var(--ok-border);
  }
  .result.err {
    color: var(--danger);
    background: var(--danger-soft);
    border: 1px solid var(--danger-border);
  }
  .help {
    color: var(--faint);
    font-size: var(--font-size-caption);
    line-height: var(--line-body);
  }
</style>
