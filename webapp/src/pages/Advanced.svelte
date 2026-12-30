<script lang="ts">
  import PageLayout from '../shared/ui/PageLayout.svelte';
  import AdvancedFields from '../features/profile/AdvancedFields.svelte';
  let { dir }: { dir: string } = $props();
</script>

<PageLayout title="高级" className="advanced-page"><AdvancedFields {dir} /></PageLayout>
