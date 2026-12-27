<script lang="ts">
  import { untrack } from 'svelte';
  import { api } from '../api';
  import { styleHelpDocument } from '../help-document';
  import { locale, t } from '../i18n';
  import { connected } from '../stores';
  import type { HelpLangEntry } from '../types';

  let helpList = $state<HelpLangEntry[]>([]);
  let helpLang = $state('');
  let helpName = $state('');
  let helpHtml = $state('');
  let loadingList = $state(true);
  let loadingDocument = $state(false);
  let listFailed = $state(false);
  let refresh = $state(0);
  let requestId = 0;

  const langEntry = $derived(helpList.find((entry) => entry.lang === $locale));
  const styledHtml = $derived(helpLang === $locale ? styleHelpDocument(helpHtml) : '');

  async function openHelp(lang: string, name: string): Promise<void> {
    if (lang === helpLang && name === helpName && (loadingDocument || helpHtml)) return;
    const id = ++requestId;
    helpLang = lang;
    helpName = name;
    helpHtml = '';
    loadingDocument = true;
    const result = await api.help.open(lang, name);
    if (id !== requestId) return;
    helpHtml = result?.html ?? '';
    loadingDocument = false;
  }

  $effect(() => {
    if (!$connected) return;
    void refresh;
    let active = true;
    loadingList = true;
    void api.help.list().then((result) => {
      if (!active) return;
      loadingList = false;
      listFailed = !result;
      if (result) helpList = result.filter((entry) => entry.files.length > 0);
    });
    return () => {
      active = false;
    };
  });

  $effect(() => {
    if (!$connected || !langEntry) return;
    const { lang, files } = langEntry;
    untrack(() => {
      const name = lang === helpLang && files.includes(helpName) ? helpName : files[0];
      void openHelp(lang, name);
    });
  });
</script>

<section class="card settings-card help-card">
  <h2>{$t('帮助文档')}</h2>

  {#if langEntry}
    <div class="help-body">
      <nav class="help-files" aria-label={$t('文档目录')}>
        {#each langEntry.files as file (file)}
          <button
            type="button"
            aria-current={helpLang === $locale && helpName === file ? 'true' : undefined}
            onclick={() => void openHelp(langEntry.lang, file)}
          >
            {file.replace(/\.html$/, '')}
          </button>
        {/each}
      </nav>
      <div class="help-reader" aria-busy={loadingDocument}>
        {#if styledHtml}
          <iframe
            title={helpName.replace(/\.html$/, '')}
            class="doc-frame"
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            srcdoc={styledHtml}
          ></iframe>
        {:else}
          <p class="dim" role="status">
            {loadingDocument ? $t('正在加载文档…') : $t('文档加载失败，请重试')}
            {#if !loadingDocument && $connected}
              <button class="mini" type="button" onclick={() => openHelp(helpLang, helpName)}>
                {$t('重试')}
              </button>
            {/if}
          </p>
        {/if}
      </div>
    </div>
  {:else}
    <p class="dim" role="status">
      {loadingList ? $t('正在加载文档…') : listFailed ? $t('无法加载文档目录') : $t('暂无帮助文档')}
      {#if !loadingList && $connected}
        <button class="mini" type="button" onclick={() => refresh++}>{$t('刷新')}</button>
      {/if}
    </p>
  {/if}
</section>

<style>
  .help-card {
    container-type: inline-size;
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 12px;
  }
  .help-card h2 {
    margin: 0;
  }
  .help-files,
  .help-reader {
    min-width: 0;
  }
  .help-files button {
    border: 0;
    border-radius: 5px;
    background: none;
    color: var(--muted);
    cursor: pointer;
    font: inherit;
    padding: 7px 9px;
    text-align: start;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
  button:hover {
    background: var(--panel2);
    color: var(--text);
  }
  button[aria-current='true'] {
    background: var(--panel2);
    color: var(--accent);
  }
  .help-body {
    display: grid;
    grid-template-columns: minmax(180px, 26%) minmax(0, 1fr);
    flex: 1;
  }
  .help-files {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-inline-end: 12px;
    border-inline-end: 1px solid var(--border);
  }
  .help-reader {
    display: flex;
    padding-inline-start: 12px;
  }
  .doc-frame {
    flex: 1;
    width: 100%;
    height: auto;
    min-height: 360px;
    border: 0;
    border-radius: 6px;
    color-scheme: dark;
  }
  @container (max-width: 580px) {
    .help-body {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(360px, 1fr);
    }
    .help-files {
      max-height: 164px;
      overflow: auto;
      padding-inline-end: 0;
      padding-block-end: 8px;
      border-inline-end: 0;
      border-block-end: 1px solid var(--border);
    }
    .help-reader {
      padding-inline-start: 0;
      padding-block-start: 8px;
    }
  }
</style>
