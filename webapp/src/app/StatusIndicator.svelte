<script lang="ts">
  let {
    tone,
    label,
    shortLabel,
    detail,
  }: {
    tone: 'ok' | 'warning' | 'error' | 'unknown';
    label: string;
    shortLabel?: string;
    detail?: string | null;
  } = $props();

  const id = $props.id();
  const anchor = `--status-${id}`;
  let indicator: HTMLDivElement;
  let trigger: HTMLButtonElement;
  let tooltip: HTMLDivElement;

  function showTooltip(): void {
    // Focus may change while the browser is still opening or closing another popover.
    requestAnimationFrame(() => {
      if (!indicator?.isConnected || tooltip.matches(':popover-open')) return;
      if (indicator.matches(':hover') || trigger.matches(':focus-visible')) tooltip.showPopover();
    });
  }
</script>

<div
  class="status-indicator"
  role="presentation"
  bind:this={indicator}
  onpointerenter={(event) => {
    if (event.pointerType !== 'touch') showTooltip();
  }}
  onpointerleave={() => {
    if (!trigger.matches(':focus-visible')) tooltip.hidePopover();
  }}
>
  <button
    class="side-indicator"
    data-tone={tone}
    type="button"
    popovertarget={id}
    aria-label={label}
    aria-describedby={detail ? `${id}-detail` : undefined}
    bind:this={trigger}
    style:anchor-name={anchor}
    onfocus={() => {
      if (trigger.matches(':focus-visible')) showTooltip();
    }}
    onblur={() => tooltip.hidePopover()}
  >
    <span class="status-dot" aria-hidden="true"></span>
    {#if shortLabel}<span class="status-label" aria-hidden="true">{shortLabel}</span>{/if}
  </button>
  <div
    class="status-tooltip"
    {id}
    role="tooltip"
    popover="hint"
    bind:this={tooltip}
    style:position-anchor={anchor}
  >
    {label}
    {#if detail}<div class="status-detail" id={`${id}-detail`}>{detail}</div>{/if}
  </div>
</div>

<style>
  .side-indicator {
    display: flex;
    align-items: center;
    gap: var(--space-4);
    width: 100%;
    min-width: 19px;
    min-height: 20px;
    padding: 1px var(--space-4);
    border: 0;
    border-radius: var(--radius-xs);
    background: none;
    color: var(--faint);
    cursor: pointer;
    font: inherit;
    text-align: start;
  }
  .side-indicator:is(:hover, :focus-visible) {
    background: var(--panel2);
  }
  .side-indicator[data-tone='ok'] {
    color: color-mix(in srgb, var(--ok) 65%, var(--panel));
  }
  .side-indicator[data-tone='warning'] {
    color: var(--l2);
  }
  .side-indicator[data-tone='error'] {
    color: var(--danger);
  }
  .status-dot {
    width: 7px;
    height: 7px;
    flex: none;
    background: currentColor;
    border-radius: var(--radius-circle);
  }
  .status-label {
    white-space: nowrap;
  }
  .status-tooltip {
    position: fixed;
    inset: 55px auto auto 12px;
    margin: 0;
    max-inline-size: min(280px, calc(100vw - 16px));
    max-block-size: 50dvh;
    overflow: auto;
    overflow-wrap: anywhere;
    padding: var(--space-7) var(--space-10);
    border: var(--control-border);
    border-radius: var(--menu-radius);
    background: var(--menu-background);
    color: var(--text);
    box-shadow: var(--menu-shadow);
  }
  .status-detail {
    margin-block-start: var(--space-4);
    color: var(--muted);
    white-space: pre-wrap;
  }
  @supports (position-area: inline-end span-block-end) {
    .status-tooltip {
      inset: auto;
      position-area: inline-end span-block-end;
      position-try-fallbacks: flip-inline, flip-block;
    }
  }
</style>
