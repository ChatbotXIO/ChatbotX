import { describe, expect, test, vi } from "vitest"
import { receiveMessage } from "../src/handlers/message/incoming-message"
import {
  classifyTelegramBusinessMessage,
  webhookHandler,
} from "../src/handlers/webhook"
import {
  resolveBusinessConnectionId,
  toTelegramChannelConversationId,
  withBusinessRoute,
} from "../src/lib/business-route"

vi.mock("../src/apis/bot", () => ({ getTelegramFileUrl: vi.fn() }))

const customer = { id: 200, is_bot: false, first_name: "Bea", last_name: "Lu" }
const owner = { id: 900, is_bot: false, first_name: "Owner" }
const bot = { id: 1, is_bot: true, first_name: "Shop bot" }
const customerChat = {
  id: 200,
  type: "private",
  first_name: "Bea",
  last_name: "Lu",
}

const businessMessage = (extra: Record<string, unknown> = {}) => ({
  message_id: 7,
  from: customer,
  chat: customerChat,
  date: 1_765_440_000,
  text: "Is it in stock?",
  business_connection_id: "conn-1",
  ...extra,
})

const ctx = { auth: { secretText: "tok" } } as never

const receive = (update: Record<string, unknown>) =>
  receiveMessage({
    ctx,
    data: {
      integrationType: "telegram",
      integrationIdentifier: "bot-1",
      payload: { update_id: 1, ...update },
    },
  })

describe("business route", () => {
  test("round-trips a connection id and treats anything else as the bot", () => {
    expect(toTelegramChannelConversationId("conn-1")).toBe("business:conn-1")
    expect(toTelegramChannelConversationId(undefined)).toBe("bot")
    expect(
      resolveBusinessConnectionId({ sourceConversationId: "business:conn-1" }),
    ).toBe("conn-1")
    expect(resolveBusinessConnectionId({ sourceConversationId: "bot" })).toBe(
      undefined,
    )
    expect(resolveBusinessConnectionId({ sourceConversationId: null })).toBe(
      undefined,
    )
    expect(resolveBusinessConnectionId({})).toBe(undefined)
  })

  test("adds the connection only for a business conversation", () => {
    expect(
      withBusinessRoute({ sourceConversationId: "business:conn-1" })({
        chat_id: "200",
        text: "hi",
      }),
    ).toEqual({ chat_id: "200", text: "hi", business_connection_id: "conn-1" })
    expect(
      withBusinessRoute({ sourceConversationId: "bot" })({
        chat_id: "200",
        text: "hi",
      }),
    ).toEqual({ chat_id: "200", text: "hi" })
  })
})

describe("classifyTelegramBusinessMessage", () => {
  test("a customer's message is an incoming message", () => {
    expect(classifyTelegramBusinessMessage(businessMessage() as never)).toBe(
      "incomingMessage",
    )
  })

  test("the owner's own message is an echo", () => {
    expect(
      classifyTelegramBusinessMessage(
        businessMessage({ from: owner }) as never,
      ),
    ).toBe("incomingMessageEcho")
  })

  test("a message a bot sent for the account is dropped", () => {
    expect(
      classifyTelegramBusinessMessage(
        businessMessage({ from: owner, sender_business_bot: bot }) as never,
      ),
    ).toBeNull()
  })

  test("a message without a connection or outside a private chat is dropped", () => {
    expect(
      classifyTelegramBusinessMessage(
        businessMessage({ business_connection_id: undefined }) as never,
      ),
    ).toBeNull()
    expect(
      classifyTelegramBusinessMessage(
        businessMessage({ chat: { id: -5, type: "group" } }) as never,
      ),
    ).toBeNull()
  })
})

describe("webhook routing of business messages", () => {
  const run = async (update: Record<string, unknown>) => {
    const queue = { add: vi.fn().mockResolvedValue(undefined) }
    await webhookHandler({
      config: { botId: "bot-1" },
      req: new Request("https://example.test/telegram", {
        method: "POST",
        body: JSON.stringify({ update_id: 1, ...update }),
      }),
      queue,
    } as never)
    return queue.add
  }

  test("queues a customer message as incomingMessage", async () => {
    const add = await run({ business_message: businessMessage() })
    expect(add).toHaveBeenCalledTimes(1)
    expect(add.mock.calls[0]?.[0]).toBe("incomingMessage")
    expect(add.mock.calls[0]?.[1]).toMatchObject({
      type: "incomingMessage",
      data: { integrationType: "telegram", integrationIdentifier: "bot-1" },
    })
  })

  test("queues the owner's message as an echo", async () => {
    const add = await run({
      business_message: businessMessage({ from: owner }),
    })
    expect(add.mock.calls[0]?.[0]).toBe("incomingMessageEcho")
  })

  test("drops the owner's tap on a button in a business chat", async () => {
    const add = await run({
      callback_query: {
        id: "cb-2",
        from: owner,
        data: "yes",
        message: businessMessage({ from: owner }),
      },
    })
    expect(add).not.toHaveBeenCalled()
  })

  test("queues the customer's tap on a button in a business chat", async () => {
    const add = await run({
      callback_query: {
        id: "cb-3",
        from: customer,
        data: "yes",
        message: businessMessage({ from: owner }),
      },
    })
    expect(add.mock.calls[0]?.[0]).toBe("incomingMessage")
  })

  test("queues nothing for our own business send", async () => {
    const add = await run({
      business_message: businessMessage({
        from: owner,
        sender_business_bot: bot,
      }),
    })
    expect(add).not.toHaveBeenCalled()
  })
})

describe("receiveMessage for business messages", () => {
  test("a customer's message is incoming and remembers the connection", async () => {
    const result = await receive({ business_message: businessMessage() })
    expect(result.message.messageType).toBe("incoming")
    expect(result.message.text).toBe("Is it in stock?")
    // Scoped to the connection: the business chat numbers its messages apart
    // from the bot's chat with the same person.
    expect(result.message.sourceId).toBe("conn-1:7")
    expect(result.contact).toMatchObject({
      sourceId: "200",
      firstName: "Bea",
      lastName: "Lu",
      channelConversationId: "business:conn-1",
    })
  })

  test("the owner's message is outgoing to the customer, with no ref", async () => {
    const result = await receive({
      business_message: businessMessage({
        from: owner,
        text: "/start promo",
      }),
    })
    expect(result.message.messageType).toBe("outgoing")
    expect(result.contact).toEqual({
      sourceId: "200",
      firstName: "Bea",
      lastName: "Lu",
      channelConversationId: "business:conn-1",
    })
    expect(result.ref).toBeNull()
  })

  test("a direct message to the bot moves replies back to the bot", async () => {
    const result = await receive({
      message: {
        message_id: 8,
        from: customer,
        chat: customerChat,
        date: 1_765_440_000,
        text: "hello bot",
      },
    })
    expect(result.message.messageType).toBe("incoming")
    expect(result.message.sourceId).toBe("8")
    expect(result.contact.channelConversationId).toBe("bot")
  })

  test("a button tap on a business message keeps the business route", async () => {
    const result = await receive({
      callback_query: {
        id: "cb-1",
        from: customer,
        data: "yes",
        message: businessMessage({ from: owner }),
      },
    })
    expect(result.contact.channelConversationId).toBe("business:conn-1")
  })
})
