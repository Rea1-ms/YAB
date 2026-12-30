<script lang="ts">
  import ConflictPanel from '../../shared/ui/ConflictPanel.svelte';
  import { forgetProfileDraft } from '../settings/settings-drafts.svelte';
  import { clearAppliedDrafts, forgetAdvancedDraft } from './drafts';
  import type { ProfileEditor } from './editor';
  let { dir, profile }: { dir: string; profile: ProfileEditor } = $props();
  const conflict = $derived(profile.conflict);
  function resolve(keep: boolean) {
    const target = dir;
    if (!keep) {
      forgetProfileDraft(target);
      forgetAdvancedDraft(target);
    }
    profile.resolve(keep, (values) => clearAppliedDrafts(target, values));
  }
</script>

{#if $conflict}
  <ConflictPanel {dir} rows={$conflict.rows} canKeep={$conflict.canKeep} onresolve={resolve} />
{/if}
