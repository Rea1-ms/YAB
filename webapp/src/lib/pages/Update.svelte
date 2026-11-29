<script lang="ts">
  /** 全局页：更新设置（setup.toml）与帮助文档 */
  import { api } from '../api';
  import { connected } from '../stores';
  import { toast } from '../toast';
  import { LOCALES, t, tNow } from '../i18n';
  import { styleHelpDocument } from '../help-document';
  import DesktopUpdate from '../components/DesktopUpdate.svelte';
  import type { HelpLangEntry, ShaTestResult, UpdateInfo } from '../types';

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

  // —— 帮助文档 ——
  let helpList = $state<HelpLangEntry[]>([]);
  let helpLang = $state('');
  let helpName = $state('');
  let helpHtml = $state('');

  async function loadHelp(): Promise<void> {
    const r = await api.help.list();
    if (r) {
      helpList = r;
      helpLang = r.some((x) => x.lang === 'zh_CN') ? 'zh_CN' : (r[0]?.lang ?? '');
    }
  }

  const langEntry = $derived(helpList.find((x) => x.lang === helpLang) ?? null);

  /** 帮助语言 tab 名：按 LOCALES 原文 label 显示（不翻译），未知代码回退原值 */
  function langLabel(code: string): string {
    return LOCALES.find((l) => l.code === code)?.label ?? code;
  }

  async function openHelp(name: string): Promise<void> {
    const r = await api.help.open(helpLang, name);
    if (r) {
      helpName = name;
      helpHtml = r.html;
    }
  }

  const styledHtml = $derived(styleHelpDocument(helpHtml));

  // 挂载时加载（全局页无 dir 依赖）
  $effect(() => {
    if (!$connected) return;
    void load();
    void loadHelp();
  });
</script>

<div class="page">
  {#if window.yabDesktop?.getUpdateState}
    <DesktopUpdate />
  {:else}
    <div class="card sec settings-card">
      <h2>{$t('更新设置')}</h2>
      <div class="ver">
        {$t('当前版本：')}<b class="mono">{info?.current_version ?? '…'}</b>
        {#if info && !editable}
          <span class="warn">{$t('开发环境，更新设置不可用')}</span>
        {/if}
      </div>

      <div class="form-field">
        <label class="form-field-label" for="upd-repo">{$t('Git 更新仓库')}</label>
        <div class="form-field-control">
          <select
            id="upd-repo"
            class="input"
            value={repo}
            disabled={!editable}
            onchange={(e) => void saveRepo((e.currentTarget as HTMLSelectElement).value)}
          >
            <option value="" disabled>{$t('请选择')}</option>
            {#each REPOS as [url, label] (url)}
              <option value={url}>{$t(label)}</option>
            {/each}
          </select>
          <div class="row">
            <button
              class="btn"
              type="button"
              disabled={!editable || testingSha}
              onclick={() => void testSha()}
            >
              {testingSha ? $t('测试中…') : $t('测试仓库连接')}
            </button>
          </div>
          {#if shaResult}
            {@const sr = shaResult}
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
            disabled={!editable}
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
    </div>
  {/if}
  <div class="card sec settings-card">
    <h2>{$t('帮助文档')}</h2>
    {#if helpList.length === 0}
      <div class="dim">{$t('暂无帮助文档')}</div>
    {:else}
      <div class="tabs">
        {#each helpList as entry (entry.lang)}
          <button
            class="tab"
            type="button"
            class:active={helpLang === entry.lang}
            onclick={() => (helpLang = entry.lang)}
          >
            {langLabel(entry.lang)}
          </button>
        {/each}
      </div>
      <div class="help-body">
        <div class="files">
          {#each langEntry?.files ?? [] as f (f)}
            <button
              class="file"
              type="button"
              class:active={helpName === f}
              onclick={() => void openHelp(f)}
            >
              {f.replace(/\.html$/, '')}
            </button>
          {/each}
        </div>
        <div class="doc">
          {#if helpHtml}
            <iframe
              title={helpName || $t('帮助文档')}
              class="doc-frame"
              sandbox="allow-popups allow-popups-to-escape-sandbox"
              srcdoc={styledHtml}
            ></iframe>
          {:else}
            <div class="dim doc-empty">{$t('从左侧选择文档查看')}</div>
          {/if}
        </div>
      </div>
    {/if}
  </div>
  {#if info?.upstream}
    <footer class="upstream">
      {$t('原始仓库：')}
      <a
        href={`${info.upstream.repository}/commit/${info.upstream.commit}`}
        target="_blank"
        rel="noopener noreferrer"
        title={info.upstream.commit}
      >
        <span class="mono">{info.upstream.version} · {info.upstream.commit.slice(0, 8)}</span>
      </a>
    </footer>
  {/if}
</div>

<style>
  .page {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px;
    overflow: auto;
  }
  .form-field {
    max-inline-size: 420px;
  }
  .ver {
    font-size: 13px;
    margin-bottom: 12px;
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .upstream {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 0 4px 4px;
    color: var(--muted);
    font-size: 12px;
  }
  .upstream a {
    color: var(--muted);
    text-decoration: none;
    overflow-wrap: anywhere;
  }
  .upstream a:hover {
    color: var(--accent);
    text-decoration: underline;
  }
  .ver b {
    color: var(--text);
  }
  .warn {
    color: var(--l2);
    font-size: 12px;
    background: rgba(224, 175, 104, 0.08);
    border: 1px solid rgba(224, 175, 104, 0.3);
    border-radius: 6px;
    padding: 2px 10px;
  }
  .row {
    display: flex;
    gap: 8px;
  }
  .result {
    font-size: 12.5px;
    border-radius: 6px;
    padding: 6px 10px;
    word-break: break-all;
    max-width: 560px;
  }
  .result.ok {
    color: var(--ok);
    background: rgba(158, 206, 106, 0.08);
    border: 1px solid rgba(158, 206, 106, 0.3);
  }
  .result.err {
    color: var(--danger);
    background: rgba(247, 118, 142, 0.08);
    border: 1px solid rgba(247, 118, 142, 0.3);
  }
  .help {
    color: var(--faint);
    font-size: 12px;
    line-height: 1.5;
  }
  .tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 10px;
  }
  .tab {
    border: 1px solid var(--border);
    background: var(--panel2);
    color: var(--muted);
    border-radius: 6px;
    padding: 4px 14px;
    font-size: 12.5px;
    cursor: pointer;
    font-family: var(--mono);
  }
  .tab.active {
    color: var(--accent);
    border-color: var(--accent);
    background: rgba(122, 162, 247, 0.1);
  }
  .help-body {
    display: flex;
    gap: 12px;
    align-items: stretch;
  }
  .files {
    width: 200px;
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 560px;
    overflow: auto;
  }
  .file {
    text-align: left;
    border: 1px solid var(--border);
    background: var(--panel2);
    color: var(--text);
    border-radius: 6px;
    padding: 6px 10px;
    font-size: 12.5px;
    cursor: pointer;
    font-family: inherit;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .file:hover {
    border-color: var(--accent);
  }
  .file.active {
    color: var(--accent);
    border-color: var(--accent);
  }
  .doc {
    flex: 1;
    min-width: 0;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--panel2);
    min-height: 320px;
    display: flex;
  }
  .doc-frame {
    flex: 1;
    width: 100%;
    min-height: 560px;
    border: none;
    border-radius: 8px;
    background: var(--panel2);
    color-scheme: dark;
  }
  .doc-empty {
    margin: auto;
    padding: 12px;
  }
  @media (max-width: 620px) {
    .help-body {
      flex-direction: column;
    }
    .files {
      width: 100%;
      max-height: 180px;
    }
  }
</style>
