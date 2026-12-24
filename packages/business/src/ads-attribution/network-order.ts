/** Orders rows by network, so a click with no network comes last. */
export const byNetwork = (
  a: { network: string | null },
  b: { network: string | null },
): number =>
  Number(a.network === null) - Number(b.network === null) ||
  (a.network ?? "").localeCompare(b.network ?? "")
