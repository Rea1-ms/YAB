<script lang="ts">
  import { cubicOut } from 'svelte/easing';
  import { motionDuration } from '../utils/motion';
  import { toasts, dismissToast, type Toast } from '../utils/toast';
  import { t as translate } from '../i18n';

  // Keep the deadline beside the rendered notification so its interaction and
  // countdown share one lifetime. Expiry waits for both pointer and focus to leave.
  function lifetime(node: HTMLElement, notification: Toast) {
    let expired = false;
    const closeIfExpired = () => {
      if (expired && !node.matches(':hover') && !node.contains(node.ownerDocument.activeElement)) {
        dismissToast(notification.id);
      }
    };
    const onFocusOut = () => queueMicrotask(closeIfExpired);
    const timeout = setTimeout(() => {
      expired = true;
      closeIfExpired();
    }, notification.duration);
    node.addEventListener('pointerleave', closeIfExpired);
    node.addEventListener('focusout', onFocusOut);
    return () => {
      clearTimeout(timeout);
      node.removeEventListener('pointerleave', closeIfExpired);
      node.removeEventListener('focusout', onFocusOut);
    };
  }

  function toastMotion(node: HTMLElement) {
    const duration = motionDuration();
    if (!duration) return { duration };
    const style = getComputedStyle(node);
    const height = node.getBoundingClientRect().height;
    const paddingTop = parseFloat(style.paddingTop);
    const paddingBottom = parseFloat(style.paddingBottom);
    const borderTop = parseFloat(style.borderTopWidth);
    const borderBottom = parseFloat(style.borderBottomWidth);
    const marginBottom = parseFloat(style.marginBottom);
    return {
      duration,
      easing: cubicOut,
      css: (t: number) => `
        opacity: ${t};
        transform: translateX(${(1 - t) * 20}px);
        height: ${t * height}px;
        min-height: 0;
        padding-top: ${t * paddingTop}px;
        padding-bottom: ${t * paddingBottom}px;
        border-top-width: ${t * borderTop}px;
        border-bottom-width: ${t * borderBottom}px;
        margin-bottom: ${t * marginBottom}px;
      `,
    };
  }
</script>

<div class="toast-host">
  {#each $toasts as t (t.id)}
    <div
      class="toast {t.kind}"
      role="status"
      {@attach (node) => lifetime(node, t)}
      transition:toastMotion
    >
      <span
        class="toast-timer"
        aria-hidden="true"
        style:animation-duration={`${t.duration}ms`}
      ></span>
      <span class="toast-text">{t.text}</span>
      <button
        class="tclose"
        type="button"
        aria-label={$translate('关闭')}
        onclick={() => dismissToast(t.id)}
      >
        ×
      </button>
    </div>
  {/each}
</div>

<style>
  .toast-host {
    position: fixed;
    top: var(--space-16);
    right: var(--space-16);
    z-index: 200;
    display: flex;
    flex-direction: column;
  }
  .toast {
    background: var(--panel2);
    border: 1px solid var(--border);
    --toast-color: var(--accent);
    position: relative;
    overflow: hidden;
    padding: var(--space-10) var(--space-14);
    margin-bottom: var(--space-8);
    border-radius: var(--radius-panel);
    display: flex;
    gap: var(--space-12);
    align-items: center;
    min-width: min(220px, calc(100vw - 2 * var(--space-16)));
    max-width: min(420px, calc(100vw - 2 * var(--space-16)));
    box-shadow: var(--toast-shadow);
    font-size: var(--font-size-control);
  }
  .toast.error {
    --toast-color: var(--danger);
  }
  .toast.success {
    --toast-color: var(--ok);
  }
  .toast-text {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .toast-timer {
    position: absolute;
    inset: 0 0 auto;
    height: 3px;
    background: var(--toast-color);
    transform-origin: left;
  }
  @media (prefers-reduced-motion: no-preference) {
    .toast-timer {
      animation: countdown linear forwards;
    }
  }
  .tclose {
    flex: 0 0 20px;
    width: 20px;
    height: 20px;
    display: grid;
    place-items: center;
    margin-left: auto;
    background: none;
    border: none;
    color: var(--muted);
    cursor: pointer;
    font-size: var(--font-size-subtitle);
    padding: 0;
    line-height: 1;
  }
  .tclose:hover {
    color: var(--text);
  }
  @keyframes countdown {
    from {
      transform: scaleX(1);
    }
    to {
      transform: scaleX(0);
    }
  }
</style>
