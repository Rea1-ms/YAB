<script lang="ts">
  import PageLayout from '../shared/ui/PageLayout.svelte';
  import HelpDocuments from '../features/update/HelpDocuments.svelte';
  import VersionSettings from '../features/update/VersionSettings.svelte';
</script>

<PageLayout title="更新与帮助" className="update-page" wide>
  <div class="update-content">
    <VersionSettings />
    <HelpDocuments />
  </div>
</PageLayout>

<style>
  .update-content {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: var(--page-card-gap);
  }
</style>
