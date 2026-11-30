import { getDomain } from "tldts"

const TEMPLATES_HOME_PATH = "/templates"

/**
 * The templates page on the root domain of the host serving the public
 * template pages: `https://app.chatbotx.io/t/…` → `https://chatbotx.io/templates`.
 *
 * Derived from the request's own host rather than a configured URL, so a
 * white-label tenant's pages (`app.reseller.com`) send visitors to that
 * tenant's site (`reseller.com`), never to the platform's.
 *
 * The root domain comes from the Public Suffix List, so `reseller.com.vn` stays
 * whole instead of becoming `com.vn`; private suffixes count too, so
 * `myapp.vercel.app` is not collapsed onto the shared `vercel.app`. A host with
 * no registrable domain (localhost, an IP) keeps the current origin.
 */
export const buildTemplatesHomeUrl = (currentUrl: string): string | null => {
  let url: URL
  try {
    url = new URL(currentUrl)
  } catch {
    return null
  }

  const rootDomain = getDomain(url.hostname, { allowPrivateDomains: true })
  const origin = rootDomain ? `${url.protocol}//${rootDomain}` : url.origin

  return `${origin}${TEMPLATES_HOME_PATH}`
}
