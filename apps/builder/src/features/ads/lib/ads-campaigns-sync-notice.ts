import type { SyncHealth } from "@chatbotx.io/business/ads-sync/schema"

export type InventoryNotice = "none" | "firstSync" | "attention"

const NEEDS_ATTENTION: ReadonlySet<SyncHealth["accounts"][number]["health"]> =
  new Set(["failing", "delayed", "incomplete", "notSynced", "waiting"])

/**
 * Whether the copy the tree shows is whole: `firstSync` while no account has
 * been read yet or the accounts are still being listed (an empty list then is
 * not "no campaigns"), `attention` when
 * an account's last sync failed, is late, was cut or waits (the list may be
 * old or incomplete). Only the accounts the tree lists count.
 */
export function inventoryNoticeOf(
  health: Pick<SyncHealth, "accounts" | "networkStatuses">,
  listed: readonly { network: string; adAccountId: string }[],
): InventoryNotice {
  if (listed.length === 0) {
    // No account is known yet. One being listed now will bring them (an empty list is not "no campaigns");
    // a listing that failed means we do not know what the accounts hold.
    const listing = health.networkStatuses.filter(
      (status) => status.syncStatus === "on",
    )
    if (listing.some((status) => status.discovery.status === "failed")) {
      return "attention"
    }
    return listing.some((status) => status.discovery.status === "discovering")
      ? "firstSync"
      : "none"
  }
  const scoped = health.accounts.filter((account) =>
    listed.some(
      (item) =>
        item.network === account.network &&
        item.adAccountId === account.adAccountId,
    ),
  )
  // None of the listed accounts is in the health read (a cut list): nothing to say about the copy.
  if (scoped.length === 0) {
    return "none"
  }
  if (scoped.every((account) => account.lastSyncedAt === null)) {
    // A first read that already failed is not "being copied".
    return scoped.some((account) => account.health === "failing")
      ? "attention"
      : "firstSync"
  }
  return scoped.some((account) => NEEDS_ATTENTION.has(account.health))
    ? "attention"
    : "none"
}

/** True while a sync or a listing is running or waiting: the health is read often, and the list again when it ends. */
export const isInventorySyncActive = (
  health: Pick<SyncHealth, "accounts" | "networkStatuses"> | undefined,
): boolean =>
  health !== undefined &&
  (health.accounts.some((account) => account.pending) ||
    health.networkStatuses.some(
      (status) => status.discovery.status === "discovering",
    ))

/** Changes whenever a sync or a listing finishes: the list is read again then. */
export const inventorySyncSignature = (
  health: Pick<SyncHealth, "accounts" | "networkStatuses"> | undefined,
): string =>
  health === undefined
    ? ""
    : [
        ...health.accounts.map(
          (account) =>
            `${account.network}:${account.adAccountId}:${account.lastSyncedAt}`,
        ),
        ...health.networkStatuses.map(
          (status) => `${status.network}:${status.discovery.lastCompletedAt}`,
        ),
      ].join("|")
