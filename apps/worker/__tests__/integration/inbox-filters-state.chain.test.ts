import "@chatbotx.io/business/audit"
import {
  conversationService,
  listInboxPage,
  responseSlaService,
} from "@chatbotx.io/business"
import type { ResponseSlaPolicyInput } from "@chatbotx.io/database/repositories"
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import {
  armSend,
  buildMessengerWorld,
  type Customer,
  conversationOf,
  customerSays,
  type InboxFiltersWorld,
  inboxActions,
  type ListFilters,
  listIds,
  memberReplies,
  membershipIds,
  newCustomer,
  runFlowWithStep,
  tagIdsByName,
} from "./support/inbox-filters-world"
import { outboundHttp } from "./support/outbound-http"
import {
  assertThrowawayDatabase,
  closeDatabase,
  databaseNow,
  hasThrowawayDatabase,
} from "./support/real-database"
import { seedAgent } from "./support/seed"

/**
 * A support queue, end to end: customers write through signed Messenger
 * webhooks and the real `receiveMessage`; a response-SLA policy is saved first
 * through `responseSlaService.upsertPolicy` so the real ingestion opens SLA
 * windows; bot pauses come from the services the routes call and from
 * `handoffExecutorService`, the single code every automatic hand-off calls.
 *
 * Story (workspace A; policy: first response in 3600 s, breaching at 50 %):
 *  who  events                                                          state
 *  q1   DM "Order is late"; bot disabled by a member (manual)           waiting, turnedOff
 *  q2   DM "Wrong item"; tag urgent; hand-off source automated_response waiting, handedOver (aiHandoff), tagged
 *  q3   DM "Refund please"; assigned to Grace; hand-off thread control  waiting, handedOver (threadControl), assigned
 *  q4   DM "Thanks!"; Grace replies from the inbox (+ pause memberReply) answered, turnedOff
 *  q5   DM "Cancel"; archived                                           closed
 *  q6   DM "Hello", archived, DM "Hello again"                          reopened by the message, waiting
 *
 * Time: SLA times are computed from the server clock when a message arrives
 * (window start), and `slaBreaching` / `slaBreached` compare them with the JS
 * clock the list query reads, so the test moves ONLY `Date` forward with
 * fake timers (no sleeping). The database clock is untouched.
 *
 * Reachable hand-off producers: `handoffExecutorService.execute` with source
 * `automated_response` and `thread_control_handback`. Not reachable here (see the
 * `test.todo`s): the upstream triggers of those, and the AI global router.
 * A flow `disableBot` step IS driven, through the real `runFlowNode`.
 */

type Story = {
  C: InboxFiltersWorld
  A: InboxFiltersWorld
  B: InboxFiltersWorld
  conv: Record<string, string>
  grace: string
  tag: Record<string, string>
}
let story: Story

const buildStory = async (): Promise<Story> => {
  armSend()
  const A = await buildMessengerWorld()
  const B = await buildMessengerWorld()
  const C = await buildMessengerWorld()
  const grace = await seedAgent(A.workspaceId, "Grace")
  const policy: ResponseSlaPolicyInput = {
    breachingThresholdPercent: 50,
    enabled: true,
    firstResponseTargetSeconds: 3600,
    nextResponseTargetSeconds: 3600,
  }
  await responseSlaService.upsertPolicy({
    data: policy,
    workspaceId: A.workspaceId,
  })
  const act = inboxActions(A)
  const customers: Record<string, Customer> = {}
  for (const n of ["q1", "q2", "q3", "q4", "q5", "q6"]) {
    customers[n] = newCustomer(`Queue ${n}`)
  }
  const c = (n: string) => customers[n] as Customer

  await customerSays(A, c("q1"), new Date(), "Order is late")
  await act.disableBot(c("q1"))
  await customerSays(A, c("q2"), new Date(), "Wrong item")
  await act.tag(c("q2"), ["urgent"])
  await customerSays(A, c("q3"), new Date(), "Refund please")
  await act.assign(c("q3"), `u_${grace.id}`)
  await customerSays(A, c("q4"), new Date(), "Thanks!")
  await memberReplies(A, c("q4"), grace.id, "You are welcome")
  await act.disableBotAfterMemberReply(c("q4"))
  await customerSays(A, c("q5"), new Date(), "Cancel")
  await act.archive(c("q5"))
  await customerSays(A, c("q6"), new Date(), "Hello")
  await act.archive(c("q6"))
  await customerSays(A, c("q6"), new Date(), "Hello again")

  const { handoffExecutorService } = await import(
    "../../src/trigger/services/handoff-executor.service"
  )
  for (const [name, source] of [
    ["q2", "automated_response"],
    ["q3", "thread_control_handback"],
  ] as const) {
    const row = await conversationOf(A, c(name))
    const result = await handoffExecutorService.execute({
      contactId: row.contactId,
      conversationId: row.id,
      reason: "e2e",
      source,
      workspaceId: A.workspaceId,
    })
    expect(result.status).toBe("handedOff")
  }

  await customerSays(B, newCustomer("Queue q1"), new Date(), "Order is late")

  const conv: Record<string, string> = {}
  for (const n of Object.keys(customers)) {
    conv[n] = (await conversationOf(A, c(n))).id
  }
  return {
    A,
    B,
    C,
    conv,
    grace: grace.id,
    tag: await tagIdsByName(A, ["urgent"]),
  }
}

const nameOf = (id: string): string => {
  const found = Object.entries(story.conv).find(([, v]) => v === id)
  if (!found) {
    throw new Error(`unknown conversation ${id}`)
  }
  return found[0]
}
const read = async (filters: ListFilters = {}) =>
  (await listIds(story.A, filters)).map(nameOf)
const readSet = async (filters: ListFilters = {}) =>
  (await read(filters)).sort()
const set = (...n: string[]) => n.sort()
const WAITING = set("q1", "q2", "q3", "q6")

/** Reads the list with the JS clock `minutes` ahead (only `Date` is faked). */
const at = async <T>(minutes: number, fn: () => Promise<T>): Promise<T> => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + minutes * 60_000 })
  try {
    return await fn()
  } finally {
    vi.useRealTimers()
  }
}

describe.skipIf(!hasThrowawayDatabase())(
  "inbox filters over a support queue (SLA, bot pauses, reopen, paging)",
  () => {
    beforeAll(async () => {
      await assertThrowawayDatabase()
      outboundHttp.start()
      outboundHttp.reset()
      story = await buildStory()
    }, 180_000)
    afterEach(() => {
      vi.useRealTimers()
    })
    afterAll(async () => {
      expect(outboundHttp.unexpected()).toEqual([])
      outboundHttp.stop()
      await closeDatabase()
    })

    test("open list: everyone but q5 (archived); q6 came back by its new message", async () => {
      expect(await readSet()).toEqual(set("q1", "q2", "q3", "q4", "q6"))
      expect(await readSet({ resolution: "closed" })).toEqual(["q5"])
      expect(await readSet({ resolution: "all" })).toEqual(
        set("q1", "q2", "q3", "q4", "q5", "q6"),
      )
    })

    test("aiState: turnedOff = manual and member reply; handedOver = automated hand-off and thread control; handling = nobody", async () => {
      expect(await readSet({ aiState: "turnedOff" })).toEqual(set("q1", "q4"))
      expect(await readSet({ aiState: "handedOver" })).toEqual(set("q2", "q3"))
      expect(await readSet({ aiState: "handling" })).toEqual(["q6"])
      expect(await readSet({ botCategory: "human" })).toEqual(
        set("q1", "q2", "q3", "q4"),
      )
    })

    // Own workspace and customers: these tests change bot state, so none of them
    // touches the support-queue story above.
    test("bot pause paths: manual -> turnedOff, enableBot -> handling, a flow's disableBot step -> handedOver", async () => {
      const act = inboxActions(story.C)
      const listed = async (filters: ListFilters) =>
        await listIds(story.C, filters)
      const toggled = newCustomer("Toggle Tina")
      const toggledId = (await customerSays(story.C, toggled, new Date(), "hi"))
        .id
      await act.disableBot(toggled)
      expect(await listed({ aiState: "turnedOff" })).toContain(toggledId)
      expect(await listed({ aiState: "handling" })).not.toContain(toggledId)
      await act.enableBot(toggled)
      expect(await listed({ aiState: "handling" })).toContain(toggledId)
      expect(await listed({ aiState: "turnedOff" })).not.toContain(toggledId)

      const flowed = newCustomer("Flow Fred")
      const flowedId = (await customerSays(story.C, flowed, new Date(), "hi"))
        .id
      await runFlowWithStep(story.C, flowed, { stepType: "disableBot" })
      expect(await listed({ aiState: "handedOver" })).toContain(flowedId)
      expect(await listed({ aiState: "turnedOff" })).not.toContain(flowedId)
      expect(await listed({ aiState: "handling" })).not.toContain(flowedId)
    })

    test("a pause whose botResumeAt has passed counts as handling (SQL NOW() decides)", async () => {
      const lapsed = newCustomer("Lapse Lena")
      const { id } = await customerSays(story.C, lapsed, new Date(), "hi")
      // On the DATABASE clock, with room for the two reads before it passes.
      const resumeAt = new Date((await databaseNow()).getTime() + 5000)
      await conversationService.updateBotEnabled({
        botEnabled: false,
        botPauseReason: "manual",
        botResumeAt: resumeAt,
        ids: [id],
        workspaceId: story.C.workspaceId,
      })
      expect(await listIds(story.C, { aiState: "turnedOff" })).toContain(id)
      expect(await listIds(story.C, { aiState: "handling" })).not.toContain(id)
      const deadline = Date.now() + 20_000
      while ((await databaseNow()).getTime() <= resumeAt.getTime()) {
        if (Date.now() > deadline) {
          throw new Error("the database clock did not pass botResumeAt in 20 s")
        }
      }
      expect(await listIds(story.C, { aiState: "handling" })).toContain(id)
      expect(await listIds(story.C, { aiState: "turnedOff" })).not.toContain(id)
    })

    test("handedOver from trigger actions: disableBot and transferConversationToHuman (reason trigger)", async () => {
      const { ActionExecutor } = await import(
        "../../src/trigger/services/action-executor"
      )
      const executor = new ActionExecutor()
      const act = inboxActions(story.C)
      for (const type of ["disableBot", "transferConversationToHuman"]) {
        const customer = newCustomer(`Trigger ${type}`)
        const row = await customerSays(story.C, customer, new Date(), "hi")
        const outcome = await executor.execute({
          action: { type },
          contactId: row.contactId,
          conversationId: row.id,
          source: { kind: "trigger", triggerId: "e2e-trigger" },
          workspaceId: story.C.workspaceId,
        })
        expect(outcome).toEqual({ status: "succeeded" })
        expect(await listIds(story.C, { aiState: "handedOver" })).toContain(
          row.id,
        )
        expect(await listIds(story.C, { aiState: "turnedOff" })).not.toContain(
          row.id,
        )
        await act.enableBot(customer)
      }
    })

    test("SLA: nothing is breaching or breached right after the messages", async () => {
      expect(await readSet({ tags: ["slaBreaching"] })).toEqual([])
      expect(await readSet({ tags: ["slaBreached"] })).toEqual([])
    })

    test("SLA: 40 minutes later the waiting customers are breaching (30 min of 60), not breached", async () => {
      await at(40, async () => {
        expect(await readSet({ tags: ["slaBreaching"] })).toEqual(WAITING)
        expect(await readSet({ tags: ["slaBreached"] })).toEqual([])
      })
    })

    test("SLA: 90 minutes later they are breached, no longer breaching; the answered q4 never is", async () => {
      await at(90, async () => {
        expect(await readSet({ tags: ["slaBreached"] })).toEqual(WAITING)
        expect(await readSet({ tags: ["slaBreaching"] })).toEqual([])
      })
    })

    test("SLA combined with other filters: breached + assigned to Grace, breached + tag urgent, breached + not handed over", async () => {
      await at(90, async () => {
        expect(
          await readSet({
            assignedIds: [`u_${story.grace}`],
            tags: ["slaBreached"],
          }),
        ).toEqual(["q3"])
        expect(
          await readSet({
            tagIds: [story.tag.urgent as string],
            tags: ["slaBreached"],
          }),
        ).toEqual(["q2"])
        expect(
          await readSet({ aiState: "turnedOff", tags: ["slaBreached"] }),
        ).toEqual(["q1"])
      })
    })

    test("waitingLongest: the order of waiting, then paging with limit 2 across the page boundary", async () => {
      const order = await read({
        order: "waitingLongest",
        replyState: "unreplied",
      })
      expect(order).toEqual(["q1", "q2", "q3", "q6"])
      const seen: string[] = []
      let cursor = null as Awaited<
        ReturnType<typeof listInboxPage>
      >["nextCursor"]
      const sizes: number[] = []
      for (let page = 0; page < 5; page += 1) {
        const result = await listInboxPage({
          access: { includeEmailAndPhone: true },
          cursor,
          filters: { order: "waitingLongest", replyState: "unreplied" },
          limit: 2,
          with: {},
          workspaceId: story.A.workspaceId,
        })
        sizes.push(result.rows.length)
        seen.push(...result.rows.map((row) => nameOf(row.id)))
        cursor = result.nextCursor
        if (!cursor) {
          break
        }
      }
      expect(sizes).toEqual([2, 2])
      expect(seen).toEqual(["q1", "q2", "q3", "q6"])
    })

    test("recent activity order: newest message first (q6's second DM, then q4's reply...)", async () => {
      const names = await read()
      expect(names[0]).toBe("q6")
      expect(names.at(-1)).toBe("q1")
    })

    test("combined: unreplied + unassigned + breaching later, and unreplied + tag + handed over", async () => {
      await at(40, async () => {
        expect(
          await readSet({
            assignedIds: ["unassigned"],
            replyState: "unreplied",
            tags: ["slaBreaching"],
          }),
        ).toEqual(set("q1", "q2", "q6"))
      })
      expect(
        await readSet({
          aiState: "handedOver",
          replyState: "unreplied",
          tagIds: [story.tag.urgent as string],
        }),
      ).toEqual(["q2"])
      expect(
        await readSet({
          replyState: "unreplied",
          tags: ["unread"],
          untagged: true,
        }),
      ).toEqual(set("q1", "q3", "q6"))
    })

    test("wiring: listInboxMembership and listInboxPage use the same predicate under the same filters", async () => {
      const all = Object.values(story.conv)
      for (const filters of [
        {},
        { aiState: "handedOver" },
        { replyState: "unreplied" },
        { resolution: "all" },
        { assignedIds: ["unassigned"] },
      ] as ListFilters[]) {
        expect((await membershipIds(story.A, filters, all)).sort()).toEqual(
          (await listIds(story.A, filters)).sort(),
        )
      }
    })

    test("workspace B's look-alike has no SLA policy: nothing breaching there, and nothing of A leaks", async () => {
      await at(90, async () => {
        expect(await listIds(story.B, { tags: ["slaBreached"] })).toEqual([])
      })
      expect(
        (await listIds(story.B, { resolution: "all" })).some((id) =>
          Object.values(story.conv).includes(id),
        ),
      ).toBe(false)
    })
    test.todo(
      "aiState=handedOver (reason aiHandoff) from the AI global router / ai_system_tool: needs a fake LLM tool call; the same reason is pinned through handoffExecutorService(automated_response)",
    )
    test.todo(
      "aiState=handedOver from a Meta pass_thread_control hand-back webhook: ends in handoffExecutorService(thread_control_handback), the same threadControl reason pinned above",
    )
  },
)
