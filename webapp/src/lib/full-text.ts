import type { Attachment } from 'svelte/attachments';

// 浮层放在滚动容器外，避免被截断。
export function fullText(text: string): Attachment<HTMLElement> {
  return (target) => {
    let tip: HTMLElement | undefined;
    let frame = 0;

    function position() {
      if (!tip) return;
      const rect = target.getBoundingClientRect();
      const { width, height } = tip.getBoundingClientRect();
      const top =
        rect.bottom + height + 12 <= innerHeight ? rect.bottom + 4 : rect.top - height - 4;
      tip.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - width - 8))}px`;
      tip.style.top = `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`;
    }

    function hide() {
      cancelAnimationFrame(frame);
      if (!tip) return;
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      tip.remove();
      tip = undefined;
    }

    function show(event: Event) {
      if (event instanceof PointerEvent && event.pointerType === 'touch') return;
      if (event.type === 'focus' && !target.matches(':focus-visible')) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(open);
    }

    function open() {
      if (
        !target.isConnected ||
        !target.matches(':hover, :focus-visible') ||
        tip?.matches(':popover-open')
      )
        return;
      hide();
      tip = document.createElement('div');
      tip.className = 'popover-surface';
      tip.popover = 'hint';
      tip.setAttribute('role', 'tooltip');
      tip.textContent = text;
      tip.addEventListener('toggle', () => {
        if (tip && !tip.matches(':popover-open')) hide();
      });
      document.body.append(tip);
      tip.showPopover();
      position();
      window.addEventListener('resize', position);
      window.addEventListener('scroll', position, true);
    }

    function leave() {
      if (!target.matches(':focus-visible')) hide();
    }

    target.addEventListener('pointerenter', show);
    target.addEventListener('pointerleave', leave);
    target.addEventListener('focus', show);
    target.addEventListener('blur', hide);
    return () => {
      hide();
      target.removeEventListener('pointerenter', show);
      target.removeEventListener('pointerleave', leave);
      target.removeEventListener('focus', show);
      target.removeEventListener('blur', hide);
    };
  };
}
