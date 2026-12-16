import type { SearchParams } from "nuqs/server"

type RedirectSearchOptions = {
  /** Params carried over; every param when absent. */
  only?: readonly string[]
  /** Old param name → name it has on the new page, for the carried params. */
  rename?: Readonly<Record<string, string>>
  /** Params written last, replacing a carried value of the same name. */
  set?: Readonly<Record<string, string>>
}

/**
 * Serializes a page's `searchParams` back into a query string so a redirect
 * stub can forward filters (e.g. `?account=…&from=…`) to the moved route;
 * `options` narrows, renames and overrides what is forwarded.
 */
export function buildRedirectSearch(
  searchParams: SearchParams,
  options: RedirectSearchOptions = {},
): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(searchParams)) {
    if (options.only && !options.only.includes(key)) {
      continue
    }
    const name = options.rename?.[key] ?? key
    if (typeof value === "string") {
      params.set(name, value)
      continue
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        params.append(name, entry)
      }
    }
  }
  for (const [key, value] of Object.entries(options.set ?? {})) {
    params.set(key, value)
  }
  const query = params.toString()
  return query ? `?${query}` : ""
}
