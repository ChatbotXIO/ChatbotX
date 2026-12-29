import type { AdsCreateResource } from "@chatbotx.io/database/partials"
import type {
  AdsCreateAdapter,
  AdsCreateSendOutcome,
  AdsCreateStepContext,
} from "../../src/ads-create/adapter"
import { carriesMarkerOf } from "../../src/ads-create/markers"

export type VendorObject = {
  id: string
  name: string
  kind: string
  adAccountKey: string
  parentId: string | null
  deleted: boolean
}

/** What the fake vendor does with one send. */
type SendBehavior =
  | "create"
  /** The object is made, then the answer is lost (a timeout after the vendor committed). */
  | "createThenLoseAnswer"
  | "refuseRetryable"
  | "refuseFinal"
  /** Nothing is made and nothing is answered (a timeout before the vendor committed). */
  | "silence"
  | "reuse"

export class FakeVendor {
  objects: VendorObject[] = []
  sends: { kind: string; name: string; attempt: number }[] = []
  behavior: (context: AdsCreateStepContext) => SendBehavior = () => "create"
  lookupComplete = true
  /** Hides objects from the lookup until this many lookups have happened (a lagging list). */
  hideForLookups = 0
  lookups = 0
  removeOutcome: (
    resource: AdsCreateResource,
  ) => "removed" | "gone" | "inUse" | "failed" = () => "removed"
  access: "ok" | "reconnectRequired" = "ok"
  private next = 1

  make(context: AdsCreateStepContext): VendorObject {
    const object: VendorObject = {
      id: `v${this.next++}`,
      name: context.markedName,
      kind: context.step.kind,
      adAccountKey: context.adAccountKey,
      parentId: context.step.parentVendorId,
      deleted: false,
    }
    this.objects.push(object)
    return object
  }

  adapter(): AdsCreateAdapter {
    return {
      checkAccess: async () => this.access,
      // biome-ignore lint/suspicious/useAwait: the fake answers the async contract of the real one
      send: async (context): Promise<AdsCreateSendOutcome> => {
        this.sends.push({
          kind: context.step.kind,
          name: context.step.name,
          attempt: context.step.attempt,
        })
        const behavior = this.behavior(context)
        switch (behavior) {
          case "create": {
            const object = this.make(context)
            return {
              kind: "created",
              vendorObjectId: object.id,
              resources: [
                {
                  kind: context.step.kind,
                  vendorId: object.id,
                  parentVendorId: object.parentId,
                  ownership: "createdHere",
                },
              ],
            }
          }
          case "reuse": {
            const object = this.make(context)
            return {
              kind: "created",
              vendorObjectId: object.id,
              resources: [
                {
                  kind: context.step.kind,
                  vendorId: object.id,
                  parentVendorId: object.parentId,
                  ownership: "reused",
                },
              ],
            }
          }
          case "createThenLoseAnswer":
            this.make(context)
            return { kind: "unknown", code: "timeout" }
          case "refuseRetryable":
            return { kind: "refused", code: "rateLimited", retryable: true }
          case "refuseFinal":
            return { kind: "refused", code: "policy", retryable: false }
          case "silence":
            return { kind: "unknown", code: "timeout" }
          default:
            return behavior satisfies never
        }
      },
      // biome-ignore lint/suspicious/useAwait: the fake answers the async contract of the real one
      findByMarker: async (context) => {
        this.lookups += 1
        if (!this.lookupComplete) {
          return { complete: false }
        }
        if (this.lookups <= this.hideForLookups) {
          return { complete: true, matches: [] }
        }
        return {
          complete: true,
          matches: this.objects
            .filter(
              (object) =>
                !object.deleted &&
                object.adAccountKey === context.adAccountKey &&
                object.parentId === context.step.parentVendorId &&
                carriesMarkerOf({
                  vendorName: object.name,
                  name: context.step.name,
                  requestId: context.requestId,
                  stepIndex: context.step.index,
                }),
            )
            .map((object) => ({
              vendorObjectId: object.id,
              resources: [
                {
                  kind: object.kind,
                  vendorId: object.id,
                  parentVendorId: object.parentId,
                  ownership: "createdHere" as const,
                },
              ],
            })),
        }
      },
      // biome-ignore lint/suspicious/useAwait: the fake answers the async contract of the real one
      remove: async ({ resource }) => {
        const outcome = this.removeOutcome(resource)
        if (outcome === "removed") {
          const object = this.objects.find(
            (found) => found.id === resource.vendorId,
          )
          if (object) {
            object.deleted = true
          }
        }
        return outcome
      },
    }
  }
}
