import "@chatbotx.io/business/audit"
import { automatedResponseService as keywordRules } from "@chatbotx.io/business"
import { db, eq } from "@chatbotx.io/database/client"
import type { KeywordCondition } from "@chatbotx.io/database/partials"
import { automatedResponseModel } from "@chatbotx.io/database/schema"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import {
  armSend,
  buildMessengerWorld,
  type InboxFiltersWorld,
  seedFlowWithStep,
} from "./support/inbox-filters-world"
import { say } from "./support/messenger-reply"
import { outboundHttp } from "./support/outbound-http"
import {
  assertThrowawayDatabase,
  closeDatabase,
  hasThrowawayDatabase,
} from "./support/real-database"

/**
 * Which keyword rule answers a message that several rules match, from the
 * signed Messenger webhook to the text Graph is asked to send. Everything is
 * real but the HTTP to Meta and the queues' transport: jobs are captured and
 * handed to the handler their worker calls.
 */

type RuleInput = {
  conditions: KeywordCondition[]
  /** The flow's (or the text reply's) message: names the rule that answered. */
  reply: string
  published?: boolean
  withText?: boolean
}

const contains = (...values: string[]): KeywordCondition[] => [
  { operator: "contains", values },
]

const createTextFlow = async (
  world: InboxFiltersWorld,
  { published = true, reply }: RuleInput,
): Promise<string> => {
  const { flowId } = await seedFlowWithStep(
    world.workspaceId,
    { buttons: [], stepType: "sendText", text: reply },
    { published },
  )
  return flowId
}

/** Creates the rules through the service the UI and the API call, oldest first. */
const createRules = async (
  world: InboxFiltersWorld,
  rules: RuleInput[],
): Promise<void> => {
  for (const [index, rule] of rules.entries()) {
    const reply = rule.withText
      ? { text: rule.reply }
      : { flowId: await createTextFlow(world, rule) }
    const { id } = await keywordRules.create(world.workspaceId, {
      type: "inbound",
      conditions: rule.conditions,
      ...reply,
    })
    await db
      .update(automatedResponseModel)
      .set({ createdAt: new Date(Date.UTC(2026, 10, index + 1)) })
      .where(eq(automatedResponseModel.id, id))
  }
}

const PHONE: RuleInput = {
  conditions: [{ operator: "containsPhone", values: [] }],
  reply: "PHONE",
}
const OVERVIEW: RuleInput = {
  conditions: contains("tư vấn", "muốn học", "tiếng trung", "học"),
  reply: "OVERVIEW",
}
const PRICE: RuleInput = {
  conditions: contains("báo giá", "bao nhiêu", "học phí"),
  reply: "PRICE",
}
const SCHEDULE: RuleInput = {
  conditions: contains("khai giảng", "ghi danh", "lịch học"),
  reply: "SCHEDULE",
}
const RULES = [PHONE, OVERVIEW, PRICE, SCHEDULE]

describe.skipIf(!hasThrowawayDatabase())(
  "keyword rules: signed Messenger webhook to the reply sent",
  () => {
    beforeAll(async () => {
      await assertThrowawayDatabase()
      outboundHttp.start()
    })
    beforeEach(() => {
      outboundHttp.reset()
      armSend()
    })
    afterEach(() => {
      vi.restoreAllMocks()
      expect(outboundHttp.unexpected()).toEqual([])
    })
    afterAll(async () => {
      outboundHttp.stop()
      await closeDatabase()
    })

    test.each([
      ["lịch học", "SCHEDULE"],
      ["cho mình xin lịch học", "SCHEDULE"],
      ["lịch học tiếng trung", "SCHEDULE"],
      ["tiếng trung lịch học", "OVERVIEW"],
      ["học phí", "PRICE"],
      ["báo giá tiếng trung", "PRICE"],
      ["lịch học, sđt mình 0901234567", "PHONE"],
    ])("%s is answered once, by %s", async (text, reply) => {
      const world = await buildMessengerWorld()
      await createRules(world, RULES)

      expect(await say(world, text)).toEqual([reply])
    })

    test("a message no rule matches gets no keyword reply", async () => {
      const world = await buildMessengerWorld()
      await createRules(world, RULES)

      expect(await say(world, "alo")).toEqual([])
    })

    test("the next rule answers when the best one's flow is not published", async () => {
      const world = await buildMessengerWorld()
      await createRules(world, [OVERVIEW, { ...SCHEDULE, published: false }])

      expect(await say(world, "lịch học")).toEqual(["OVERVIEW"])
    })

    test("a text reply is chosen the same way as a flow", async () => {
      const world = await buildMessengerWorld()
      await createRules(world, [OVERVIEW, { ...SCHEDULE, withText: true }])

      expect(await say(world, "lịch học")).toEqual(["SCHEDULE"])
    })
  },
)
