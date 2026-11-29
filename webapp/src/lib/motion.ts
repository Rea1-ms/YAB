import { slide } from 'svelte/transition';

export function motionDuration(duration = 180): number {
  return matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : duration;
}

export function collapse(node: HTMLElement) {
  return slide(node, { duration: motionDuration() });
}
