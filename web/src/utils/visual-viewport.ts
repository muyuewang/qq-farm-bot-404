/**
 * iOS Safari 的 CSS 固定定位用布局视口，getBoundingClientRect() 用可视视口。
 * 浮层定位必须统一换算到布局视口坐标系，否则工具栏/键盘变化时会对不上。
 */
export interface ViewportMetrics {
  width: number
  height: number
  top: number
  left: number
  bottom: number
  right: number
}

export function getViewportMetrics(): ViewportMetrics {
  const vv = window.visualViewport
  if (vv) {
    return {
      width: vv.width,
      height: vv.height,
      top: vv.offsetTop,
      left: vv.offsetLeft,
      bottom: vv.offsetTop + vv.height,
      right: vv.offsetLeft + vv.width,
    }
  }
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    top: 0,
    left: 0,
    bottom: window.innerHeight,
    right: window.innerWidth,
  }
}

/** 可视视口坐标（getBoundingClientRect / clientX/Y）→ 布局视口坐标（position:fixed）。 */
export function toLayoutRect(rect: DOMRect) {
  const m = getViewportMetrics()
  return {
    top: rect.top + m.top,
    left: rect.left + m.left,
    right: rect.right + m.left,
    bottom: rect.bottom + m.top,
    width: rect.width,
    height: rect.height,
  }
}

export function toLayoutPoint(clientX: number, clientY: number) {
  const m = getViewportMetrics()
  return { x: clientX + m.left, y: clientY + m.top }
}

export function watchViewport(callback: () => void) {
  const vv = window.visualViewport
  vv?.addEventListener('resize', callback)
  vv?.addEventListener('scroll', callback)
  window.addEventListener('resize', callback)
  window.addEventListener('orientationchange', callback)
  return () => {
    vv?.removeEventListener('resize', callback)
    vv?.removeEventListener('scroll', callback)
    window.removeEventListener('resize', callback)
    window.removeEventListener('orientationchange', callback)
  }
}
