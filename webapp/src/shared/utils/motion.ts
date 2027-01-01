import { slide } from 'svelte/transition';

export function motionDuration(): number {
  const theme = getComputedStyle(document.documentElement);
  return Number(theme.getPropertyValue('--duration-normal-ms'));
}

export function scrollBehavior(): ScrollBehavior {
  return motionDuration() ? 'smooth' : 'instant';
}

export function collapse(node: HTMLElement) {
  return slide(node, { duration: motionDuration() });
}
