import type { DatabaseClient } from "@chatbotx.io/database/client"
import type {
  AdvertisingAuthorizationKind,
  AdvertisingEntityStatus,
  AdvertisingNetwork,
  AdvertisingSyncErrorCategory,
  AdvertisingSyncWaitReason,
  CredentialType,
} from "@chatbotx.io/database/partials"
import type {
  InventoryAdRow,
  InventoryAdSetRow,
  InventoryCampaignRow,
  InventoryUnreadFields,
} from "@chatbotx.io/database/repositories"
import type { AdPerformanceReportFailure } from "../ads-analytics/ad-performance-report-schema"
import type { AdmissionRefusal } from "./admission"
import type { BulkJobClass } from "./cost-model"

/** Why a read did not complete. A closed gate is `throttled` ("later"), never a permanent failure. */
export type ReadFailure = {
  category: AdvertisingSyncErrorCategory
  retryAfterSeconds?: number
  /** A postponed read (`throttled`): whose gate closed. */
  waitReason?: AdvertisingSyncWaitReason
}

export type AccountAccess = {
  authorizationKind: AdvertisingAuthorizationKind
  authorizationId: string
  loginCustomerId: string | null
}

export type DiscoveredAccount = {
  accountKey: string
  name: string | null
  currency: string | null
  timezone: string | null
  status: AdvertisingEntityStatus
  providerStatus: string | null
  /** False when the workspace left the account out of its Ads selection. */
  selected: boolean
  access: AccountAccess[]
}

export type AccountsRead = {
  accounts: DiscoveredAccount[]
  /**
   * True only when every authorization was read to its end and none needs a
   * reconnect. Only then may an account the pass did not see be marked missing;
   * a cut, throttled or lost-access discovery never deletes anything.
   */
  isComplete: boolean
  /** Authorizations whose list was read to its end: access paths they no longer show are lost. */
  verifiedAuthorizations: { kind: AdvertisingAuthorizationKind; id: string }[]
  /** Authorizations that need a reconnect. */
  lostAuthorizations: { kind: AdvertisingAuthorizationKind; id: string }[]
  /** The listing did not go through: nothing of it is written. */
  failure: ReadFailure | null
  /**
   * The listing went through for some authorizations while others could not
   * be read now (a temporary error, a closed gate): what was read is written,
   * but the network keeps this failure and is retried like a failed listing.
   */
  partialFailure?: ReadFailure
  /**
   * What the listing refreshed on the connection itself (TikTok's stored
   * advertisers), written in discovery's claimed transaction. False when the
   * authorization the read used was replaced or removed meanwhile: the whole
   * read is stale and nothing of it is written.
   */
  writeConnection?: (tx: DatabaseClient) => Promise<boolean>
}

export type InventoryRead =
  | {
      /** The run was taken over while reading: nothing may be written or settled. */
      outcome: "superseded"
    }
  | {
      /** `complete`: every edge read to its end through an authorization that still had access. */
      outcome: "complete" | "partial"
      campaigns: InventoryCampaignRow[]
      adSets: InventoryAdSetRow[]
      ads: InventoryAdRow[]
      /** What this network's reader does not read: the pass leaves those fields as stored. */
      unreadFields: InventoryUnreadFields
    }
  | { outcome: "failed"; failure: ReadFailure }

export type AdsInventoryAdapter = {
  network: AdvertisingNetwork
  /** The credential the network connects and reads with; a workspace syncs the network only when it resolves one (its owner's, else the platform's). */
  credentialType: CredentialType
  /**
   * Operations a day the workspace plans against on this network: its own share,
   * capped by an even split of the credential's budget among `activeWorkspaceCount`;
   * null = unlimited.
   */
  inventoryDailyBudget(
    workspaceId: string,
    activeWorkspaceCount: number,
  ): Promise<number | null>
  /** Operations one inventory run of an average account costs (cost model). */
  runOperations: number
  readAccounts(input: {
    workspaceId: string
    /** The effective credential the workspace reads the network with: the admission budget's key. */
    credentialId: string
    jobClass: BulkJobClass
    /** Same as `readInventory`'s: before every physical request. */
    heartbeat: () => Promise<void>
  }): Promise<AccountsRead>
  readInventory(input: {
    workspaceId: string
    /** Same as `readAccounts`'. */
    credentialId: string
    accountKey: string
    currency: string | null
    /** The account's time zone (IANA): Google sends campaign dates in it. */
    timezone: string | null
    jobClass: BulkJobClass
    /** The access paths we hold for the account (so a read needs no account-list call). */
    access: AccountAccess[]
    /**
     * Called before every physical request: renews the run's heartbeat and
     * throws `RunSupersededError` when the run was taken over, so a read that
     * paginates for minutes neither looks dead nor keeps writing for a successor.
     */
    heartbeat: () => Promise<void>
  }): Promise<InventoryRead>
}

/** What the report layer calls a failure, as a sync failure. */
export function toReadFailure(
  failure: AdPerformanceReportFailure,
): ReadFailure {
  switch (failure.state) {
    case "notConnected":
      return { category: "notConnected" }
    case "reconnectRequired":
      return { category: "reconnectRequired" }
    case "adAccountNotFound":
      return { category: "permission" }
    case "tooLarge":
      return { category: "tooLarge" }
    case "unavailable":
      return failure.reason === "appThrottled" ||
        failure.reason === "accountThrottled"
        ? {
            category: "throttled",
            waitReason: "providerThrottled",
            ...(failure.retryAfterSeconds === undefined
              ? {}
              : { retryAfterSeconds: failure.retryAfterSeconds }),
          }
        : { category: "transient" }
    default:
      return failure satisfies never
  }
}

/** A run (or discovery) that was taken over by a newer one: it stops without writing. */
export class RunSupersededError extends Error {
  constructor() {
    super("Ads sync run superseded")
    this.name = "RunSupersededError"
  }
}

export const NOT_CONNECTED_READ: AccountsRead = {
  accounts: [],
  isComplete: false,
  verifiedAuthorizations: [],
  lostAuthorizations: [],
  failure: { category: "notConnected" },
}

/** Whose gate a refusal is; the kill switch is shown per network (the sync is switched off), not per account. */
const WAIT_REASON_BY_REFUSAL: Readonly<
  Record<AdmissionRefusal, ReadFailure["waitReason"]>
> = {
  killSwitch: undefined,
  budget: "budget",
  providerThrottled: "providerThrottled",
  storeUnavailable: "storeUnavailable",
}

/** A refused admission as a read failure: postponed (`throttled`), never failed, with why. */
export const toRefusedReadFailure = (refusal: {
  reason: AdmissionRefusal
  retryAfterSeconds: number
}): ReadFailure => ({
  category: "throttled",
  retryAfterSeconds: refusal.retryAfterSeconds,
  waitReason: WAIT_REASON_BY_REFUSAL[refusal.reason],
})
