/**
 * A `ref` for the active tab of a strip that scrolls sideways on a phone:
 * brings the tab into view, so the open page is never the cut-off one.
 */
export const keepTabInView = (tab: HTMLElement | null): void => {
  // Optional call: jsdom has no `scrollIntoView`.
  tab?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
}
