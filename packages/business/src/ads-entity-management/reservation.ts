import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"

/** Meta accepts one change per object every 30 seconds (`ads-api-map.md` §4, 613 / 4841018). */
export const OBJECT_CHANGE_INTERVAL_SECONDS = 30

/** While a write is in flight the slot is pushed 30 s ahead this often, well inside its 30 s life. */
const IN_FLIGHT_RENEW_MS = 10_000

const reservationKey = (
  network: ContactActivityAdProvider,
  objectId: string,
): string => `ads:entity-write:${network}:${objectId}`

export type Reservation =
  | {
      kind: "held"
      /** Stops holding the slot open and starts the 30 s cooldown from now: called once the write is done. */
      restart: () => Promise<void>
      /** Stops holding the slot open and frees it: only for a refusal that proves nothing changed. */
      release: () => Promise<void>
    }
  | { kind: "busy"; retryAfterSeconds: number }

/**
 * Takes the object's change slot atomically (`SET NX EX`) for every caller of
 * every workspace (the key holds no workspace: two workspaces may reach the
 * same object). The stored value is `<frees at ms>:<owner token>`: the token
 * is unique to this caller, so only it can extend or free the slot, and the
 * time tells a refused caller how long to wait. Throws when Redis cannot
 * answer: the caller must then not write (fail closed).
 *
 * A write has no fixed upper duration (a failed token fails over to the next
 * candidate), so no single lease length is safe: the slot is instead renewed
 * every 10 s while the write is in flight, by compare-and-set on the owner,
 * and the 30 s cooldown starts only when `restart` is called after the write.
 * A crashed process stops renewing and the slot frees itself 30 s later.
 */
export async function reserveObjectChange(
  network: ContactActivityAdProvider,
  objectId: string,
): Promise<Reservation> {
  const key = reservationKey(network, objectId)
  const token = globalThis.crypto.randomUUID()
  const ownerFreeingIn30s = (): string =>
    `${Date.now() + OBJECT_CHANGE_INTERVAL_SECONDS * 1000}:${token}`
  let owner = ownerFreeingIn30s()
  if (
    !(await distributedStore.claimKey(
      key,
      owner,
      OBJECT_CHANGE_INTERVAL_SECONDS,
    ))
  ) {
    return { kind: "busy", retryAfterSeconds: await retryAfterSeconds(key) }
  }

  /** Pushes the slot 30 s ahead while this caller still owns it. */
  const renew = async (): Promise<boolean> => {
    const next = ownerFreeingIn30s()
    const kept = await distributedStore.replaceKeyIfOwner(
      key,
      owner,
      next,
      OBJECT_CHANGE_INTERVAL_SECONDS,
    )
    if (kept) {
      owner = next
    }
    return kept
  }
  // Renewals run one after another, never alongside `restart`/`release`.
  let renewing: Promise<unknown> = Promise.resolve()
  const timer = setInterval(() => {
    renewing = renewing.then(renew).catch((err: unknown) => {
      logger.warn({ err, network, objectId }, "Ads change slot not renewed")
    })
  }, IN_FLIGHT_RENEW_MS)
  const stopRenewing = async (): Promise<void> => {
    clearInterval(timer)
    await renewing
  }

  return {
    kind: "held",
    restart: async () => {
      await stopRenewing()
      if (await renew()) {
        return
      }
      // Lost while in flight (Redis outage): take it again if free.
      const next = ownerFreeingIn30s()
      if (
        await distributedStore.claimKey(
          key,
          next,
          OBJECT_CHANGE_INTERVAL_SECONDS,
        )
      ) {
        owner = next
      }
    },
    release: async () => {
      await stopRenewing()
      await distributedStore.releaseKeyIfOwner(key, owner)
    },
  }
}

async function retryAfterSeconds(key: string): Promise<number> {
  const holder = await distributedStore.getKeyOwner(key)
  const remainingMs = Number(holder?.split(":")[0]) - Date.now()
  return Number.isFinite(remainingMs)
    ? Math.min(
        OBJECT_CHANGE_INTERVAL_SECONDS,
        Math.max(1, Math.ceil(remainingMs / 1000)),
      )
    : OBJECT_CHANGE_INTERVAL_SECONDS
}
