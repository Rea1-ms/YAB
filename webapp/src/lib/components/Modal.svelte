<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from '../i18n';

  let {
    open = $bindable(false),
    title = '',
    confirmText = '确定',
    danger = false,
    onconfirm,
    children,
  }: {
    open?: boolean;
    title?: string;
    /** 确认按钮文案（中文原文，显示时经 $t 翻译） */
    confirmText?: string;
    danger?: boolean;
    onconfirm: () => unknown;
    children?: Snippet;
  } = $props();

  const titleId = $props.id();
  let dialog: HTMLDialogElement;
  let confirming = $state(false);
  let pointerOnBackdrop = false;

  $effect(() => {
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  });

  function dismiss(): void {
    if (!confirming) open = false;
  }

  async function confirm(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (confirming) return;
    confirming = true;
    try {
      await onconfirm();
    } finally {
      confirming = false;
    }
  }
</script>

<dialog
  class="modal"
  bind:this={dialog}
  aria-labelledby={titleId}
  oncancel={(event) => {
    event.preventDefault();
    dismiss();
  }}
  onpointerdown={(event) => {
    pointerOnBackdrop = event.target === dialog;
  }}
  onclick={(event) => {
    if (event.target === dialog && pointerOnBackdrop) dismiss();
  }}
>
  <form onsubmit={confirm} aria-busy={confirming}>
    <h2 class="modal-title" id={titleId}>{title}</h2>
    <div class="modal-body">{@render children?.()}</div>
    <div class="modal-foot">
      <button class="btn" type="button" aria-disabled={confirming} onclick={dismiss}>
        {$t('取消')}
      </button>
      <button class="btn {danger ? 'danger' : 'primary'}" type="submit" aria-disabled={confirming}>
        {$t(confirmText)}
      </button>
    </div>
  </form>
</dialog>

<style>
  .modal {
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 10px;
    min-width: min(360px, 90vw);
    max-width: 90vw;
    max-height: 90dvh;
    padding: 0;
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
    overflow-wrap: anywhere;
  }
  .modal::backdrop {
    background: rgba(0, 0, 0, 0.55);
  }
  .modal button[aria-disabled='true'] {
    opacity: 0.45;
    cursor: wait;
  }
  @media (prefers-reduced-motion: no-preference) {
    .modal {
      opacity: 0;
      transform: scale(0.97);
      transition:
        opacity 140ms ease,
        transform 140ms ease,
        display 140ms allow-discrete,
        overlay 140ms allow-discrete;
    }
    .modal::backdrop {
      opacity: 0;
      transition:
        opacity 140ms ease,
        display 140ms allow-discrete,
        overlay 140ms allow-discrete;
    }
    .modal[open] {
      opacity: 1;
      transform: none;
    }
    .modal[open]::backdrop {
      opacity: 1;
    }
    @starting-style {
      .modal[open] {
        opacity: 0;
        transform: scale(0.97);
      }
      .modal[open]::backdrop {
        opacity: 0;
      }
    }
  }
  .modal-title {
    margin: 0;
    font-size: inherit;
    padding: 14px 18px;
    font-weight: 600;
    border-bottom: 1px solid var(--border);
  }
  .modal-body {
    padding: 16px 18px;
    color: var(--text);
  }
  .modal-body :global(p) {
    margin: 0;
  }
  .modal-body :global(input.input) {
    display: block;
    width: 100%;
    min-width: 0;
  }
  .modal-foot {
    padding: 12px 18px;
    display: flex;
    justify-content: flex-end;
    gap: 10px;
    border-top: 1px solid var(--border);
  }
</style>
