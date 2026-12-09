/** Wait for a later sibling Toaster to subscribe before showing a restored result. */
export function mountRestoreToast(showToast: () => void) {
  setTimeout(showToast, 0)
}

/** Why a connect flow could not start, set on the page it began on. */
export const CONNECT_START_ERROR_PARAM = "connectError"

/**
 * Drops the result parameters a return page was opened with, plus any `extra`
 * ones, so a reload does not show them again.
 */
export function clearConnectSessionParam(
  router: { replace: (href: string) => void },
  extra: readonly string[] = [],
) {
  const url = new URL(window.location.href)
  for (const name of ["connectSession", CONNECT_START_ERROR_PARAM, ...extra]) {
    url.searchParams.delete(name)
  }
  router.replace(`${url.pathname}${url.search}${url.hash}`)
}
