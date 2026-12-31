// 页面宽度作为组件参数传递，分栏断点同时决定键盘导航方向和目录挂载。
export const pageWidths = {
  content: 968,
  withNavigation: 1180,
  game: 1220,
  default: 1440,
};

export const sectionBreakpoints = {
  navigation: '(min-width: 1280px)',
  auxiliary: '(min-width: 1440px)',
};

export function pageCardGap(element: Element): number {
  return parseFloat(getComputedStyle(element).getPropertyValue('--page-card-gap'));
}
