import type { AdsCreateResource } from "@chatbotx.io/database/partials"

/**
 * One kind of create (a family of vendor objects made in order) as a network
 * implements it. Production code registers NO adapter in this PR: a real
 * adapter is enabled only after its `findByMarker` is proven on a real account
 * (a reader that misses an object would let a lost answer look like "nothing
 * was made"). Tests register a fake through the same `registerAdsCreateAdapter`.
 */

export type AdsCreateActor = { kind: "member" | "token"; id: string }

/** What an adapter call knows about one step. */
export type AdsCreateStepContext = {
  workspaceId: string
  requestId: string
  network: string
  adAccountKey: string
  connection: { kind: string; id: string }
  actor: AdsCreateActor
  step: {
    index: number
    kind: string
    /** The seller's name, no marker. */
    name: string
    attempt: number
    payload: Record<string, unknown>
    /** The parent step's vendor object id (a step runs only after its parent holds one). */
    parentVendorId: string | null
  }
  /** `name` with this attempt's marker: what is sent. */
  markedName: string
}

export type AdsCreateSendOutcome =
  /** The vendor answered with the object(s). `resources` lists every resource made or reused (one-step atomic creates make several). */
  | {
      kind: "created"
      vendorObjectId: string
      resources: AdsCreateResource[]
    }
  /** The vendor DEFINITELY refused before creating anything. `retryable`: the same send may be made again (rate limit); else a person must fix and resume. */
  | { kind: "refused"; code: string; retryable: boolean }
  /** No proof either way (timeout, dropped connection, a 5xx). The object may exist. */
  | { kind: "unknown"; code: string }

export type AdsCreateMarkerLookup =
  /** A COMPLETE read (every page, every status, the exact account and parent): `matches` are the sets of resources found. */
  | {
      complete: true
      matches: { vendorObjectId: string; resources: AdsCreateResource[] }[]
    }
  | { complete: false }

export type AdsCreateRemoveOutcome = "removed" | "gone" | "inUse" | "failed"

export type AdsCreateAccess =
  | "ok"
  | "reconnectRequired"
  | "permissionMissing"
  | "gone"

export type AdsCreateAdapter = {
  /** Whether the connection, the actor and the grants still allow this request: asked on every lease. */
  checkAccess: (
    context: Omit<AdsCreateStepContext, "step" | "markedName">,
  ) => Promise<AdsCreateAccess>
  send: (context: AdsCreateStepContext) => Promise<AdsCreateSendOutcome>
  /** Reads the vendor for the marker prefix of a step (all attempts). A read: allowed while writes are switched off. */
  findByMarker: (
    context: Omit<AdsCreateStepContext, "markedName"> & {
      markerPrefix: string
    },
  ) => Promise<AdsCreateMarkerLookup>
  /** Deletes ONE resource this request made. Never called for a `reused` resource. */
  remove: (
    context: Omit<AdsCreateStepContext, "step" | "markedName"> & {
      resource: AdsCreateResource
    },
  ) => Promise<AdsCreateRemoveOutcome>
}

const adapters = new Map<string, AdsCreateAdapter>()

/** The single entry real adapters use to switch themselves on (after their lookup is proven on a real account). */
export const registerAdsCreateAdapter = (
  kind: string,
  adapter: AdsCreateAdapter,
): void => {
  adapters.set(kind, adapter)
}

export const adsCreateAdapterOf = (
  kind: string,
): AdsCreateAdapter | undefined => adapters.get(kind)
