/** Client-side cookie write for UI preferences (path=/); server reads it via next/headers cookies(). */
export function setClientCookie(
  name: string,
  value: string,
  maxAgeSeconds: number,
): void {
  // biome-ignore lint/suspicious/noDocumentCookie: cookieStore is not available in all supported browsers
  document.cookie = `${name}=${value}; path=/; max-age=${maxAgeSeconds}`
}

/** How long a section menu remembers whether it was open. */
export const SECTION_PANEL_COOKIE_MAX_AGE = 60 * 60 * 24 * 365
