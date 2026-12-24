import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import { distributedStore } from "@chatbotx.io/redis"

/** Meta accepts one change per object every 30 seconds (`ads-api-map.md` §4, 613 / 4841018). */
export const OBJECT_CHANGE_INTERVAL_SECONDS = 30

const reservationKey = (
  network: ContactActivityAdProvider,
  objectId: string,
): string => `ads:entity-write:${network}:${objectId}`

export type Reservation =
  | { kind: "held"; release: () => Promise<void> }
  | { kind: "busy"; retryAfterSeconds: number }

/**
 * Takes the object's change slot for 30 seconds, atomically (`SET NX EX`) and
 * for every caller of every workspace (the key holds no workspace: two
 * workspaces may reach the same object). The value is when the slot frees, so
 * a refused caller is told how long to wait. Throws when Redis cannot answer:
 * the caller must then not write (fail closed). The slot is kept after a
 * write was sent, whatever came back; `release` is only for a refusal that
 * proves nothing changed.
 */
export async function reserveObjectChange(
  network: ContactActivityAdProvider,
  objectId: string,
): Promise<Reservation> {
  const key = reservationKey(network, objectId)
  const freesAt = String(Date.now() + OBJECT_CHANGE_INTERVAL_SECONDS * 1000)
  if (
    await distributedStore.claimKey(
      key,
      freesAt,
      OBJECT_CHANGE_INTERVAL_SECONDS,
    )
  ) {
    return {
      kind: "held",
      release: async () => {
        await distributedStore.releaseKeyIfOwner(key, freesAt)
      },
    }
  }
  const owner = await distributedStore.getKeyOwner(key)
  const remainingMs = Number(owner) - Date.now()
  return {
    kind: "busy",
    retryAfterSeconds: Number.isFinite(remainingMs)
      ? Math.min(
          OBJECT_CHANGE_INTERVAL_SECONDS,
          Math.max(1, Math.ceil(remainingMs / 1000)),
        )
      : OBJECT_CHANGE_INTERVAL_SECONDS,
  }
}
