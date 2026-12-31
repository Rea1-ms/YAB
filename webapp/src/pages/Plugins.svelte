<script lang="ts">
  import { pageWidths } from '../shared/ui/layout';
  import PluginWorkspace from '../features/plugins/PluginWorkspace.svelte';
  import PageLayout from '../shared/ui/PageLayout.svelte';
  import { t } from '../shared/i18n';
  let { dir }: { dir: string } = $props();
  let workspace: PluginWorkspace;
  let fileInput: HTMLInputElement;
  let busy = $state(false);
</script>

<PageLayout title="插件" maxWidth={pageWidths.withNavigation}>
  {#snippet actions()}
    <div class="tools">
      <button class="btn" disabled={busy} onclick={() => fileInput.click()}>
        {$t('安装插件包')}
      </button>
      <input
        hidden
        bind:this={fileInput}
        type="file"
        accept=".zip"
        disabled={busy}
        onchange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          void workspace.installPackage(file);
        }}
      />
      <button class="btn" disabled={busy} onclick={() => workspace.refresh()}>
        {$t('刷新')}
      </button>
    </div>
  {/snippet}

  <PluginWorkspace {dir} bind:this={workspace} bind:busy />
</PageLayout>

<style>
  .tools {
    display: flex;
    align-items: center;
    gap: var(--space-8);
    flex-wrap: wrap;
  }
</style>
