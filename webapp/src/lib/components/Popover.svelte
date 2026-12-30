<script lang="ts">
  import type { Snippet } from 'svelte';

  let {
    label,
    trigger,
    children,
    triggerClass = '',
    panelClass = '',
    placement = 'below',
    role = 'dialog',
    id,
    disabled = false,
    onopen,
    ontriggerkey,
  }: {
    label: string;
    trigger: Snippet;
    children: Snippet<[() => void]>;
    triggerClass?: string;
    panelClass?: string;
    placement?: 'below' | 'above' | 'start';
    role?: 'dialog' | 'menu';
    id?: string;
    disabled?: boolean;
    onopen?: (panel: HTMLDivElement) => void;
    ontriggerkey?: (event: KeyboardEvent, panel: HTMLDivElement) => void;
  } = $props();

  const panelId = $props.id();
  let panel: HTMLDivElement;
  let button: HTMLButtonElement;
  let open = $state(false);

  function close(): void {
    panel.hidePopover();
    button.focus({ preventScroll: true });
  }
</script>

<button
  {id}
  class={triggerClass}
  type="button"
  {disabled}
  bind:this={button}
  popovertarget={panelId}
  aria-haspopup={role}
  aria-controls={panelId}
  aria-expanded={open}
  aria-label={label}
  title={label}
  onkeydown={(event) => ontriggerkey?.(event, panel)}
>
  {@render trigger()}
</button>

<div
  id={panelId}
  class="popover-surface {panelClass}"
  data-placement={placement}
  {role}
  aria-label={label}
  popover="auto"
  bind:this={panel}
  onbeforetoggle={(event) => {
    open = event.newState === 'open';
    if (open && document.activeElement !== button) button.focus({ preventScroll: true });
  }}
  ontoggle={(event) => {
    if (event.newState === 'open') onopen?.(panel);
  }}
>
  {@render children(close)}
</div>
