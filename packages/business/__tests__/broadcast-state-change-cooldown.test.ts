// @vitest-environment node

import { BROADCAST_STATE_CHANGE_COOLDOWN_MS } from "@chatbotx.io/database/partials"
import { cacheConnections, casStore } from "@chatbotx.io/redis"
import { afterAll, afterEach, describe, expect, test, vi } from "vitest"
import { withBroadcastStateChangeCooldown } from "../src/broadcast/state-change-cooldown"
import { ChatbotXException } from "../src/errors"

// Real Redis, REDIS_URL pointing at a scratch database (db 5); skipped on the preset's sentinel URL.
const redisUrl = process.env.REDIS_URL
const hasRedis = redisUrl !== undefined && new URL(redisUrl).port !== "1"

const broadcastIds = new Set<string>()
const newBroadcastId = (): string => {
  const broadcastId = `test-${crypto.randomUUID()}`
  broadcastIds.add(broadcastId)
  return broadcastId
}
const keyOf = (broadcastId: string) => `broadcast-state-change:${broadcastId}`

describe("broadcast state change cooldown", () => {
  afterEach(async () => {
    vi.restoreAllMocks()
    if (!hasRedis) {
      return
    }
    for (const broadcastId of broadcastIds) {
      await casStore.del(keyOf(broadcastId))
    }
    broadcastIds.clear()
  })

  afterAll(async () => {
    if (hasRedis) {
      await cacheConnections.destroy()
    }
  })

  describe.skipIf(!hasRedis)("against Redis", () => {
    test("a second change within the cooldown is refused, and the first one ran", async () => {
      const broadcastId = newBroadcastId()
      const change = vi.fn().mockResolvedValue("done")

      expect(await withBroadcastStateChangeCooldown(broadcastId, change)).toBe(
        "done",
      )
      await expect(
        withBroadcastStateChangeCooldown(broadcastId, change),
      ).rejects.toBeInstanceOf(ChatbotXException)

      expect(change).toHaveBeenCalledTimes(1)
    })

    test("the mark lives for the cooldown, then a change is allowed again", async () => {
      const broadcastId = newBroadcastId()
      const client = await cacheConnections.useExisting()

      await withBroadcastStateChangeCooldown(broadcastId, async () => "first")
      const ttl = await client.pttl(keyOf(broadcastId))
      expect(ttl).toBeGreaterThan(0)
      expect(ttl).toBeLessThanOrEqual(BROADCAST_STATE_CHANGE_COOLDOWN_MS)

      // The cooldown elapses: the mark expires.
      await client.pexpire(keyOf(broadcastId), 1)
      await new Promise((resolveWait) => setTimeout(resolveWait, 20))

      expect(
        await withBroadcastStateChangeCooldown(broadcastId, async () => "next"),
      ).toBe("next")
    })

    test("another broadcast is not held back", async () => {
      await withBroadcastStateChangeCooldown(newBroadcastId(), async () => 1)

      expect(
        await withBroadcastStateChangeCooldown(newBroadcastId(), async () => 2),
      ).toBe(2)
    })

    test("a change that fails gives the mark back, so the next try is allowed", async () => {
      const broadcastId = newBroadcastId()

      await expect(
        withBroadcastStateChangeCooldown(broadcastId, () =>
          Promise.reject(new ChatbotXException("Broadcast is not stopped")),
        ),
      ).rejects.toThrow("Broadcast is not stopped")

      expect(
        await withBroadcastStateChangeCooldown(broadcastId, async () => "ok"),
      ).toBe("ok")
    })

    test("a slow failing change does not release a newer request's mark", async () => {
      const broadcastId = newBroadcastId()
      let releaseSlowChange: () => void = () => undefined
      const slowChange = withBroadcastStateChangeCooldown(
        broadcastId,
        () =>
          new Promise<string>((_resolve, reject) => {
            releaseSlowChange = () => reject(new Error("slow failure"))
          }),
      )
      const slowOutcome = expect(slowChange).rejects.toThrow("slow failure")

      // The first mark expires and a second request takes a new one.
      await casStore.del(keyOf(broadcastId))
      await withBroadcastStateChangeCooldown(broadcastId, async () => "second")

      releaseSlowChange()
      await slowOutcome

      await expect(
        withBroadcastStateChangeCooldown(broadcastId, async () => "third"),
      ).rejects.toBeInstanceOf(ChatbotXException)
    })
  })

  test("Redis down: the change is allowed", async () => {
    vi.spyOn(casStore, "setIfAbsent").mockRejectedValue(new Error("down"))
    const change = vi.fn().mockResolvedValue("done")

    expect(
      await withBroadcastStateChangeCooldown(newBroadcastId(), change),
    ).toBe("done")
    expect(change).toHaveBeenCalledTimes(1)
  })
})
