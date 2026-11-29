<script lang="ts" generics="Value extends string">
  import { tick, type Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import Popover from './Popover.svelte';

  let {
    label,
    trigger,
    triggerClass,
    panelClass = '',
    placement = 'below',
    items,
    selected,
    onselect,
  }: {
    label: string;
    trigger: Snippet;
    triggerClass: string;
    panelClass?: string;
    placement?: 'below' | 'above';
    items: { value: Value; label: string; disabled?: boolean; title?: string }[];
    selected?: Value;
    onselect: (value: Value) => void;
  } = $props();

  let initialFocus: 'selected' | 'first' | 'last' = 'selected';

  function enabledItems(panel: Element): HTMLButtonElement[] {
    return [...panel.querySelectorAll<HTMLButtonElement>('.menu-item:not(:disabled)')];
  }

  async function focusOnOpen(panel: HTMLDivElement): Promise<void> {
    const focus = initialFocus;
    initialFocus = 'selected';
    await tick();
    if (!panel.matches(':popover-open')) return;
    const buttons = enabledItems(panel);
    const target = buttons.find((button) => button.getAttribute('aria-checked') === 'true');
    (focus === 'last'
      ? buttons.at(-1)
      : focus === 'first'
        ? buttons[0]
        : (target ?? buttons[0])
    )?.focus();
  }

  function openWithArrow(event: KeyboardEvent): void {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const button = event.currentTarget as HTMLButtonElement;
    if (button.getAttribute('aria-expanded') === 'true') return;
    initialFocus = event.key === 'ArrowUp' ? 'last' : 'first';
    button.click();
  }

  function navigate(event: KeyboardEvent, close: () => void): void {
    const buttons = enabledItems(event.currentTarget as HTMLElement);
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Tab') {
      close();
      return;
    }
    const next = { Home: 0, End: buttons.length - 1, ArrowDown: current + 1, ArrowUp: current - 1 }[
      event.key as 'Home' | 'End' | 'ArrowDown' | 'ArrowUp'
    ];
    if (next === undefined || buttons.length === 0) return;
    event.preventDefault();
    buttons[(next + buttons.length) % buttons.length].focus();
  }
</script>

<Popover
  {label}
  {trigger}
  {triggerClass}
  {panelClass}
  {placement}
  role="menu"
  onopen={focusOnOpen}
  ontriggerkey={openWithArrow}
>
  {#snippet children(close)}
    <div class="menu-items" role="presentation" onkeydown={(event) => navigate(event, close)}>
      {#each items as item (item.value)}
        <button
          class="menu-item"
          type="button"
          role={selected === undefined ? 'menuitem' : 'menuitemradio'}
          aria-checked={selected === undefined ? undefined : item.value === selected}
          tabindex="-1"
          disabled={item.disabled}
          title={item.title}
          onclick={() => {
            close();
            onselect(item.value);
          }}
        >
          {item.label}
          {#if item.value === selected}<Icon name="check" size={14} />{/if}
        </button>
      {/each}
    </div>
  {/snippet}
</Popover>
