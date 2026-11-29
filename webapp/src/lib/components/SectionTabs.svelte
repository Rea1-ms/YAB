<script lang="ts" generics="Id extends string">
  import { t } from '../i18n';

  let {
    sections,
    active,
    label,
    onselect,
  }: {
    sections: readonly { id: Id; label: string }[];
    active: Id | '';
    label: string;
    onselect: (id: Id) => void;
  } = $props();
  function onKeydown(event: KeyboardEvent, index: number): void {
    let next: number;
    switch (event.key) {
      case 'ArrowLeft':
        next = (index + sections.length - 1) % sections.length;
        break;
      case 'ArrowRight':
        next = (index + 1) % sections.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = sections.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const tabs = (event.currentTarget as HTMLButtonElement).parentElement?.querySelectorAll(
      'button',
    );
    tabs?.[next]?.focus({ preventScroll: true });
    onselect(sections[next].id);
  }
</script>

<div class="section-tabs" role="tablist" aria-label={$t(label)}>
  {#each sections as section, index (section.id)}
    <button
      type="button"
      role="tab"
      id={section.id + '-tab'}
      aria-controls={section.id}
      aria-selected={active === section.id}
      tabindex={active === section.id ? 0 : -1}
      onclick={() => onselect(section.id)}
      onkeydown={(event) => onKeydown(event, index)}
    >
      {$t(section.label)}
    </button>
  {/each}
</div>

<style>
  .section-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 2px clamp(8px, 2vw, 16px);
    margin-top: 12px;
    border-bottom: 1px solid var(--border);
  }
  button {
    padding: 8px 4px 10px;
    border: 0;
    border-bottom: 2px solid transparent;
    background: none;
    color: var(--muted);
    font: inherit;
    min-width: 0;
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  button:hover {
    color: var(--text);
  }
  button[aria-selected='true'] {
    color: var(--accent);
    border-color: var(--accent);
    font-weight: 600;
  }
</style>
