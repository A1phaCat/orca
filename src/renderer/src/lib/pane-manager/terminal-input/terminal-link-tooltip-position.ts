import type { IDisposable, Terminal } from '@xterm/xterm'

export function installTerminalLinkTooltipPosition(
  terminal: Terminal,
  pane: HTMLElement,
  tooltip: HTMLElement
): (() => void) | null {
  const screen = terminal.element?.querySelector('.xterm-screen')
  const view = tooltip.ownerDocument.defaultView
  if (!screen || !view) {
    return null
  }

  let frame: number | undefined
  let subscriptions: IDisposable[] = []
  const position = () => {
    const { cursorY, baseY, viewportY } = terminal.buffer.active
    const row = cursorY + baseY - viewportY
    const grid = screen.getBoundingClientRect()
    const rowHeight = grid.height / terminal.rows
    const rowTop = grid.top + rowHeight * row
    const paneBottom = pane.getBoundingClientRect().bottom
    const tooltipHeight = tooltip.getBoundingClientRect().height
    // Compare with the default bottom position even after the tooltip has moved.
    tooltip.classList.toggle(
      'pane-link-tooltip-top',
      row >= 0 &&
        row < terminal.rows &&
        rowHeight > 0 &&
        tooltipHeight > 0 &&
        rowTop < paneBottom &&
        rowTop + rowHeight > paneBottom - tooltipHeight
    )
  }
  const schedule = () => {
    frame ??= view.requestAnimationFrame(() => {
      frame = undefined
      position()
    })
  }
  const resize = new view.ResizeObserver(schedule)
  const stopTracking = () => {
    resize.disconnect()
    for (const subscription of subscriptions) {
      subscription.dispose()
    }
    subscriptions = []
    if (frame !== undefined) {
      view.cancelAnimationFrame(frame)
      frame = undefined
    }
  }
  const visibility = new view.MutationObserver(() => {
    if (tooltip.style.display === 'none') {
      stopTracking()
      return
    }
    if (subscriptions.length === 0) {
      subscriptions = [terminal.onCursorMove(schedule), terminal.onScroll(schedule)]
      resize.observe(pane)
      resize.observe(screen)
    }
    position()
  })
  visibility.observe(tooltip, { attributes: true, attributeFilter: ['style'] })
  return () => {
    visibility.disconnect()
    stopTracking()
  }
}
