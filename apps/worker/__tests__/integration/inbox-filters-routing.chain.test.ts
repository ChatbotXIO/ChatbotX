import { createHmac } from "node:crypto"
import { listInboxMembership, listInboxPage } from "@chatbotx.io/business"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import {
  assertThrowawayDatabase,
  closeDatabase,
  hasThrowawayDatabase,
} from "./support/real-database"
import {
  buildRoutingWorld,
  CLIENT_SECRET,
  deliver,
  handover,
  installClock,
  installGraphMock,
  ownerDelivery,
  postWebhook,
  type RoutingWorld,
  resetGraph,
  runJobs,
  standbyMessages,
  stateOf,
  textMessage,
} from "./support/whatsapp-routing"

/**
 * The provider-AI filter (`providerAiState`) on conversations whose thread
 * control state was written by signed WhatsApp routing webhooks and the worker
 * handlers (only the Graph calls faked): what the list and the membership read
 * return after each real event, a redelivery, an out-of-order event, an event
 * nobody signed, the expiry of the 24-hour window and the same events in
 * another workspace.
 */

type ProviderAiState = "handling" | "turnedOff" | "handedOver"
const HOUR = 60 * 60 * 1000

const listedIds = async (
  world: RoutingWorld,
  providerAiState: ProviderAiState,
  extra: { channel?: "whatsapp" | "messenger" } = {},
): Promise<string[]> => {
  const filters = { providerAiState, resolution: "all" as const, ...extra }
  const page = await listInboxPage({
    access: { includeEmailAndPhone: true },
    cursor: null,
    filters,
    limit: 50,
    with: {},
    workspaceId: world.workspaceId,
  })
  const asked = [world.contact.conversationId]
  const members = await listInboxMembership({
    access: { includeEmailAndPhone: true },
    conversationIds: asked,
    filters,
    workspaceId: world.workspaceId,
  })
  // The list and the membership read always agree on the one conversation.
  expect(members.map((row) => row.id)).toEqual(
    page.rows
      .map((row) => row.id)
      .filter((id) => id === world.contact.conversationId),
  )
  return page.rows.map((row) => row.id)
}

const providerStates = async (world: RoutingWorld) => {
  const mine = world.contact.conversationId
  const states: ProviderAiState[] = ["handling", "turnedOff", "handedOver"]
  const found: ProviderAiState[] = []
  for (const state of states) {
    if ((await listedIds(world, state)).includes(mine)) {
      found.push(state)
    }
  }
  return found
}

const standbyInbound = (world: RoutingWorld, text: string) =>
  deliver(standbyMessages(world, textMessage(world, text)))

const inbound = (world: RoutingWorld, text: string) =>
  deliver(ownerDelivery(world, textMessage(world, text)))

const aiHandBack = (world: RoutingWorld) =>
  handover(world, "control_passed", {
    previous_owner_role: "ai_agent",
    new_owner_role: "customer_service",
  })

describe.skipIf(!hasThrowawayDatabase())(
  "providerAiState after real WhatsApp routing events",
  () => {
    beforeAll(async () => {
      await assertThrowawayDatabase()
      installGraphMock()
      installClock()
    })
    afterAll(async () => {
      vi.useRealTimers()
      await closeDatabase()
    })
    beforeEach(resetGraph)

    test("an AI hand-back lists the conversation as handedOver only, on WhatsApp only", async () => {
      const world = await buildRoutingWorld()
      await standbyInbound(world, "Need a person")
      expect(await providerStates(world)).toEqual([])

      await deliver(aiHandBack(world))

      expect(await providerStates(world)).toEqual(["handedOver"])
      expect(
        await listedIds(world, "handedOver", { channel: "whatsapp" }),
      ).toEqual([world.contact.conversationId])
      expect(
        await listedIds(world, "handedOver", { channel: "messenger" }),
      ).toEqual([])
    })

    test("a redelivered hand-back, later customer messages and activity keep it handedOver", async () => {
      const world = await buildRoutingWorld()
      await standbyInbound(world, "Need a person")
      const passed = aiHandBack(world)
      const first = await postWebhook(passed)
      const second = await postWebhook(passed)
      await runJobs([...first.jobs, ...second.jobs])
      expect(await providerStates(world)).toEqual(["handedOver"])

      await inbound(world, "thanks")

      expect(await providerStates(world)).toEqual(["handedOver"])
    })

    test("our own take of the thread leaves handedOver", async () => {
      const world = await buildRoutingWorld()
      await standbyInbound(world, "Need a person")
      await deliver(aiHandBack(world))
      expect(await providerStates(world)).toEqual(["handedOver"])

      await deliver(
        handover(world, "control_taken", {
          previous_owner_role: "customer_service",
          new_owner_role: "escalation",
        }),
      )

      expect((await stateOf(world)).state).toBe("standby")
      expect(await providerStates(world)).toEqual([])
    })

    test("a hand-back from another partner, or from nobody named, is in no provider state", async () => {
      const partner = await buildRoutingWorld()
      await standbyInbound(partner, "Need a person")
      await deliver(
        handover(partner, "control_passed", {
          previous_owner_role: "escalation",
          new_owner_role: "customer_service",
        }),
      )
      const unnamed = await buildRoutingWorld()
      await standbyInbound(unnamed, "Need a person")
      await deliver(
        handover(unnamed, "control_passed", {
          new_owner_role: "customer_service",
        }),
      )

      expect((await stateOf(partner)).state).toBe("owned")
      expect(await providerStates(partner)).toEqual([])
      expect((await stateOf(unnamed)).state).toBe("owned")
      expect(await providerStates(unnamed)).toEqual([])
    })

    test("an older hand-back processed after a newer owner delivery loses and lists nothing", async () => {
      const world = await buildRoutingWorld()
      await standbyInbound(world, "Need a person")
      const passed = aiHandBack(world)
      await inbound(world, "newer than the hand-back")

      await deliver(passed)

      expect(await providerStates(world)).toEqual([])
    })

    describe("hand-backs nobody signed", () => {
      const sign = (raw: string) =>
        `sha256=${createHmac("sha256", CLIENT_SECRET).update(raw).digest("hex")}`
      const refusals: [
        string,
        (raw: string) => { body: string; signature: string | null },
      ][] = [
        ["without a signature", (raw) => ({ body: raw, signature: null })],
        [
          "with a signature that is not a digest",
          (raw) => ({ body: raw, signature: "sha256=deadbeef" }),
        ],
        [
          "with one byte of the body changed after signing",
          (raw) => ({
            body: raw.replace("ai_agent", "ai_agenx"),
            signature: sign(raw),
          }),
        ],
      ]

      test.each(refusals)("%s lists nothing", async (_label, tamper) => {
        const world = await buildRoutingWorld()
        await standbyInbound(world, "Need a person")
        const { body, signature } = tamper(JSON.stringify(aiHandBack(world)))

        await expect(
          postWebhook(JSON.parse(body), { signature }),
        ).rejects.toThrow("signature verification failed")

        expect((await stateOf(world)).state).toBe("standby")
        expect(await providerStates(world)).toEqual([])
      })
    })

    describe("the 24-hour window ends without a new event", () => {
      const listedAfter = async (hoursAgo: number) => {
        const realNow = Date.now()
        vi.setSystemTime(realNow - hoursAgo * HOUR)
        try {
          const world = await buildRoutingWorld()
          await standbyInbound(world, "Need a person")
          await deliver(aiHandBack(world))
          return await providerStates(world)
        } finally {
          vi.setSystemTime(realNow)
        }
      }

      test("a hand-back 23 hours old is listed, one 25 hours old is not", async () => {
        expect(await listedAfter(23)).toEqual(["handedOver"])
        expect(await listedAfter(25)).toEqual([])
      })
    })

    test("the AI agent taking the thread is handling until it hands the thread back", async () => {
      const world = await buildRoutingWorld()
      await standbyInbound(world, "Hello")
      await deliver(
        handover(world, "control_taken", {
          previous_owner_role: "customer_service",
          new_owner_role: "ai_agent",
        }),
      )
      expect(await stateOf(world)).toMatchObject({
        ownerRole: "ai_agent",
        state: "standby",
      })
      expect(await providerStates(world)).toEqual(["handling"])
      expect(
        await listedIds(world, "handling", { channel: "messenger" }),
      ).toEqual([])

      await deliver(aiHandBack(world))

      expect(await providerStates(world)).toEqual(["handedOver"])
    })

    test("another workspace's hand-back never lists in this one", async () => {
      const mine = await buildRoutingWorld()
      const theirs = await buildRoutingWorld()
      await standbyInbound(theirs, "Need a person")
      await deliver(aiHandBack(theirs))

      expect(await providerStates(theirs)).toEqual(["handedOver"])
      expect(await providerStates(mine)).toEqual([])
      expect(await listedIds(mine, "handedOver")).not.toContain(
        theirs.contact.conversationId,
      )
    })
  },
)
