<script lang="ts">
  let {
    tone,
    label,
    detail,
  }: {
    tone: 'ok' | 'warning' | 'error' | 'unknown';
    label: string;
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
    aria-describedby={detail ? `${id}-detail` : undefined}
    bind:this={trigger}
    style:anchor-name={anchor}
    onfocus={() => {
      if (trigger.matches(':focus-visible')) showTooltip();
    }}
    onblur={() => tooltip.hidePopover()}
  >
    <span class="status-dot" aria-hidden="true"></span>
    <span class="status-label" class:visually-hidden={tone === 'ok' || tone === 'unknown'}>
      {label}
    </span>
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
  .status-indicator {
    min-width: 0;
  }
  .side-indicator {
    display: flex;
    position: relative;
    align-items: flex-start;
    gap: 6px;
    max-width: 100%;
    min-width: 19px;
    min-height: 20px;
    padding: 1px 5px;
    border: 0;
    border-radius: 4px;
    background: none;
    color: var(--faint);
    cursor: pointer;
    font: inherit;
    text-align: start;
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
    margin-block: 5px;
    background: currentColor;
    border-radius: 50%;
  }
  .status-label {
    overflow-wrap: anywhere;
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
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
    padding: 7px 10px;
    border: 1px solid var(--border);
    border-radius: var(--menu-radius);
    background: var(--menu-background);
    color: var(--text);
    box-shadow: var(--menu-shadow);
  }
  .status-detail {
    margin-block-start: 4px;
    color: var(--muted);
    white-space: pre-wrap;
  }
  @supports (position-area: block-end span-inline-end) {
    .status-tooltip {
      inset: auto;
      position-area: block-end span-inline-end;
      position-try-fallbacks: flip-inline, flip-block;
    }
  }
</style>
