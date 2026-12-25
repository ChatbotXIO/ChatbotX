/**
 * A readable label for a network's advice type code, never a translation of
 * it (the vendor's own words stay the vendor's): `bid_and_budget:SUGGEST_BUDGET`
 * becomes "Bid and budget: Suggest budget", `CAMPAIGN_BUDGET` "Campaign budget".
 */
export function adviceTypeLabel(type: string | null): string | null {
  const parts = (type ?? "")
    .split(":")
    .map((part) => part.replaceAll("_", " ").trim().toLowerCase())
    .filter((part) => part !== "")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
  return parts.length === 0 ? null : parts.join(": ")
}
