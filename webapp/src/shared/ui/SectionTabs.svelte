<script lang="ts" generics="Id extends string">
  import { t } from '../i18n';

  let {
    sections,
    active,
    label,
    vertical,
    onselect,
  }: {
    sections: readonly { id: Id; label: string; unread?: boolean; attention?: boolean }[];
    active: Id | '';
    label: string;
    vertical: boolean;
    onselect: (id: Id) => void;
  } = $props();
  function onKeydown(event: KeyboardEvent, index: number): void {
    let next: number;
    switch (event.key) {
      case vertical ? 'ArrowUp' : 'ArrowLeft':
        next = (index + sections.length - 1) % sections.length;
        break;
      case vertical ? 'ArrowDown' : 'ArrowRight':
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

<div
  class="section-tabs"
  class:vertical
  role="tablist"
  aria-label={$t(label)}
  aria-orientation={vertical ? 'vertical' : 'horizontal'}
>
  {#each sections as section, index (section.id)}
    <button
      type="button"
      role="tab"
      class:unread={section.unread}
      class:attention={!section.unread && section.attention}
      aria-describedby={section.unread
        ? 'new-notice'
        : section.attention
          ? 'attention-notice'
          : undefined}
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
    gap: var(--space-2) clamp(var(--space-8), 2vw, var(--space-16));
    margin-top: var(--section-tabs-margin, var(--page-card-gap));
    border-bottom: 1px solid var(--border);
  }
  button {
    padding: var(--space-8) var(--space-4) var(--space-10);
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
    font-weight: var(--weight-semibold);
  }
  .vertical {
    flex-direction: column;
    flex-wrap: nowrap;
    gap: var(--space-4);
    border: 0;
  }
  .vertical button {
    padding: var(--space-9) var(--space-12);
    border: 0;
    border-radius: var(--radius-control);
    text-align: start;
    min-height: var(--control-height-lg);
  }
  .vertical button:hover {
    background: var(--panel);
  }
  .vertical button[aria-selected='true'] {
    background: var(--active-tab);
  }
  .vertical button:focus-visible {
    outline-offset: var(--focus-inset);
  }
</style>
