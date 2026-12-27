// 只在数字框获得焦点期间拦截滚轮，避免影响其余区域的原生滚动和缩放。
function scrollPastNumber(event: WheelEvent): void {
  const input = event.currentTarget as HTMLInputElement;
  if (event.ctrlKey || !event.deltaY || !event.cancelable) return;
  event.preventDefault();
  let node = input.parentElement;
  while (node) {
    const container = node;
    node = container.parentElement;
    const end = container.scrollHeight - container.clientHeight;
    if (end <= 0 || (event.deltaY < 0 ? container.scrollTop <= 0 : container.scrollTop >= end - 1))
      continue;
    if (!['auto', 'scroll'].includes(getComputedStyle(container).overflowY)) continue;
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? container.clientHeight
        : event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : 1;
    container.scrollBy(event.deltaX * unit, event.deltaY * unit);
    break;
  }
}

export function visiblePageTop(page: Element, viewport: DOMRect): number {
  const bar =
    page.querySelector('.section-layout:not(.vertical) .section-navigation') ??
    page.querySelector('.section-header');
  return bar && getComputedStyle(bar).position === 'sticky'
    ? bar.getBoundingClientRect().bottom
    : viewport.top;
}

export function assistInputs(page: HTMLElement) {
  let frame = 0;
  function focus(event: FocusEvent): void {
    const field = event.target;
    if (!(field instanceof HTMLElement) || !field.matches('input, textarea, select, [role=switch]'))
      return;
    if (field instanceof HTMLInputElement && field.type === 'number') {
      field.addEventListener('wheel', scrollPastNumber, { passive: false });
      field.addEventListener('blur', () => field.removeEventListener('wheel', scrollPastNumber), {
        once: true,
      });
      field.select();
    }
    // 等浏览器完成原生焦点滚动，再补偿吸顶栏遮住的部分。
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (document.activeElement !== field || field.closest('.section-header, :popover-open'))
        return;
      const viewport = page.getBoundingClientRect();
      const top = visiblePageTop(page, viewport) + 6;
      const bottom = viewport.bottom - 6;
      const bounds = field.getBoundingClientRect();
      if (bounds.top < top) page.scrollBy(0, bounds.top - top);
      else if (bounds.bottom > bottom && bounds.height <= bottom - top)
        page.scrollBy(0, bounds.bottom - bottom);
    });
  }
  page.addEventListener('focusin', focus);
  return () => {
    cancelAnimationFrame(frame);
    page.removeEventListener('focusin', focus);
  };
}
