<script lang="ts">
  import { t } from '../i18n';

  let {
    checked,
    disabled = false,
    label = '开关',
    id,
    descriptionId,
    onchange,
  }: {
    checked: boolean;
    disabled?: boolean;
    label?: string;
    id?: string;
    descriptionId?: string;
    onchange: (v: boolean) => void;
  } = $props();
</script>

<button
  class="switch"
  class:on={checked}
  {disabled}
  {id}
  type="button"
  role="switch"
  aria-describedby={descriptionId}
  aria-checked={checked}
  aria-label={$t(label)}
  onclick={() => onchange(!checked)}
>
  <span class="knob"></span>
</button>

<style>
  .switch {
    width: var(--switch-width);
    height: var(--switch-height);
    border-radius: var(--radius-pill);
    background: var(--track);
    border: var(--control-border);
    position: relative;
    cursor: pointer;
    padding: 0;
    transition:
      background var(--duration-control),
      border-color var(--duration-control);
    flex: none;
  }
  .knob {
    position: absolute;
    top: var(--space-2);
    left: var(--space-2);
    width: var(--switch-thumb);
    height: var(--switch-thumb);
    border-radius: var(--radius-circle);
    background: var(--muted);
    transition:
      left var(--duration-control),
      background var(--duration-control);
  }
  .switch.on {
    background: var(--accent);
    border-color: var(--accent);
  }
  .switch.on .knob {
    left: calc(100% - var(--switch-thumb) - var(--space-2));
    background: var(--switch-thumb-on);
  }
  :global(label[for]:has(+ .switch:enabled)),
  :global(.switch-field:has(.switch:enabled) label[for]),
  :global(.switch-label) {
    cursor: pointer;
  }
  .switch:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
