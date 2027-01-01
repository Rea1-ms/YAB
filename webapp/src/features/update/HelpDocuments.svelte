<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { api } from '../../shared/api/api';
  import { styleHelpDocument } from './help-document';
  import { helpCatalog, refreshHelp, unreadDocument, viewedDocument } from './help-notices.svelte';
  import { locale, t } from '../../shared/i18n';
  import { connected } from '../../shared/api/connection';

  import type { HelpLangEntry } from '../../shared/api/types';

  let current = $state<{
    lang: string;
    name: string;
    revision?: string;
    html?: string;
    selected: boolean;
  }>();
  let frameLoaded = $state(false);

  const langEntry = $derived(helpCatalog.entry($locale));
  const loadingDocument = $derived(current?.lang !== $locale || current.html === undefined);
  const styledHtml = $derived(
    current?.lang === $locale && current.html ? styleHelpDocument(current.html) : '',
  );

  async function openHelp(entry: HelpLangEntry, name: string, selected: boolean): Promise<void> {
    const { lang } = entry;
    const revision = entry.revisions?.[name];
    if (
      current?.lang === lang &&
      current.name === name &&
      current.revision === revision &&
      current.html !== ''
    ) {
      if (selected) current.selected = true;
      return;
    }
    frameLoaded = false;
    current = { lang, name, revision, selected };
    const request = current;
    const result = await api.help.open(lang, name);
    if (current === request) current.html = result?.html ?? '';
  }

  onMount(() => {
    if ($connected) void refreshHelp();
  });

  $effect(() => {
    if (!$connected || !langEntry || helpCatalog.loading) return;
    const { lang, files } = langEntry;
    untrack(() => {
      const name = current?.lang === lang && files.includes(current.name) ? current.name : files[0];
      void openHelp(langEntry, name, false);
    });
  });

  // 默认预览不消除红点。主动选择对应版本且阅读区加载成功后才记为已读。
  $effect(() => {
    if (!current?.selected || !frameLoaded || langEntry?.lang !== current.lang) return;
    if (langEntry.revisions?.[current.name] === current.revision)
      viewedDocument(langEntry, current.name);
  });
</script>

<section class="card settings-card help-card">
  <h2>{$t('帮助文档')}</h2>

  {#if langEntry}
    <div class="help-body">
      <nav class="help-files" aria-label={$t('文档目录')}>
        {#each langEntry.files as file (file)}
          {const unread = $derived(unreadDocument(langEntry, file))}
          <button
            type="button"
            class={{ unread }}
            aria-describedby={unread ? 'new-notice' : undefined}
            aria-current={current?.lang === $locale && current.name === file ? 'true' : undefined}
            onclick={() => void openHelp(langEntry, file, true)}
          >
            {file.replace(/\.html$/, '')}
          </button>
        {/each}
      </nav>
      <div class="help-reader" aria-busy={loadingDocument}>
        {#if styledHtml && current}
          <iframe
            title={current.name.replace(/\.html$/, '')}
            onload={() => (frameLoaded = true)}
            class="doc-frame"
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            srcdoc={styledHtml}
          ></iframe>
        {:else}
          <p class="dim" role="status">
            {loadingDocument ? $t('正在加载文档…') : $t('文档加载失败，请重试')}
            {#if !loadingDocument && $connected && current}
              {const name = $derived(current.name)}
              <button class="mini" type="button" onclick={() => openHelp(langEntry, name, true)}>
                {$t('重试')}
              </button>
            {/if}
          </p>
        {/if}
      </div>
    </div>
  {:else}
    <p class="dim" role="status">
      {helpCatalog.loading
        ? $t('正在加载文档…')
        : helpCatalog.failed
          ? $t('无法加载文档目录')
          : $t('暂无帮助文档')}
      {#if !helpCatalog.loading && $connected}
        <button class="mini" type="button" onclick={refreshHelp}>{$t('刷新')}</button>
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
    gap: var(--space-12);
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
    border-radius: var(--radius-sm);
    background: none;
    color: var(--muted);
    cursor: pointer;
    font: inherit;
    padding: var(--space-7) var(--space-9);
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
    gap: var(--space-2);
    padding-inline-end: var(--space-12);
    border-inline-end: 1px solid var(--border);
  }
  .help-reader {
    display: flex;
    padding-inline-start: var(--space-12);
  }
  .doc-frame {
    flex: 1;
    width: 100%;
    height: auto;
    min-height: 360px;
    border: 0;
    border-radius: var(--radius-control);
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
      padding-block-end: var(--space-8);
      border-inline-end: 0;
      border-block-end: 1px solid var(--border);
    }
    .help-reader {
      padding-inline-start: 0;
      padding-block-start: var(--space-8);
    }
  }
</style>
