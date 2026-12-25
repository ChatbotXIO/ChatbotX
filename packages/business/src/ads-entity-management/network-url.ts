/**
 * The link when it is an https address on one of `hosts` (exact host names,
 * no credentials), else null: a network's advice link is rendered only then.
 */
export function httpsUrlOnHosts(
  raw: string | null,
  hosts: ReadonlySet<string>,
): string | null {
  if (!raw) {
    return null
  }
  try {
    const url = new URL(raw)
    return url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      hosts.has(url.hostname)
      ? url.toString()
      : null
  } catch {
    return null
  }
}
