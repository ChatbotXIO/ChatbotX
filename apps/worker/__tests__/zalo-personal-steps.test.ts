import { beforeEach, describe, expect, it, vi } from "vitest"

const findByInboxIdForWorkspace = vi.hoisted(() => vi.fn())
const findOrCreateContact = vi.hoisted(() => vi.fn())
const setValues = vi.hoisted(() => vi.fn())
const runAction = vi.hoisted(() => vi.fn())
const resolveContactInboxForSend = vi.hoisted(() => vi.fn())
const createOutgoing = vi.hoisted(() => vi.fn())

vi.mock("@chatbotx.io/business", () => ({
  integrationZaloPersonalService: {
    findByInboxIdForWorkspace,
    findOrCreateContact,
  },
  contactCustomFieldService: { setValues },
  conversationService: { resolveContactInboxForSend },
  messageService: { createOutgoing },
}))

vi.mock("@chatbotx.io/integration-zalo-personal", async () => {
  const actual = await vi.importActual<
    typeof import("../../../integrations/zalo-personal/src/actions")
  >("../../../integrations/zalo-personal/src/actions")
  return {
    integration: { runAction, actions: {} },
    normalizeZaloPhoneNumber: actual.normalizeZaloPhoneNumber,
  }
})

vi.mock("@chatbotx.io/variables", () => ({
  contactVariableService: {
    getAll: vi.fn().mockResolvedValue({ phone: "0912 345 678" }),
    replaceAll: vi.fn(({ text }: { text: string }) =>
      Promise.resolve(
        text
          .replace("{{phone}}", "0912 345 678")
          .replace("{{first_name}}", "Lan"),
      ),
    ),
  },
}))

const { zaloPersonalFindUser, zaloPersonalFriendRequest } = await import(
  "../src/integration/handlers/zalo-personal-steps"
)

const conversation = { id: "c1", workspaceId: "w1", contactId: "contact-1" }
const zaloContactInbox = {
  channel: "zaloPersonal",
  inboxId: "inbox-zalo",
  sourceId: "contact-uid",
}

const findStep = (overrides: Record<string, unknown> = {}) => ({
  id: "s1",
  stepType: "zaloPersonalFindUser",
  inboxId: null,
  phoneNumber: "{{phone}}",
  addFriend: false,
  friendRequestMessage: "",
  createContact: false,
  sendMessage: false,
  message: "",
  zaloUserIdFieldId: null,
  zaloNameFieldId: null,
  zaloAvatarFieldId: null,
  states: [],
  ...overrides,
})

const props = (step: unknown, contactInbox: unknown = zaloContactInbox) =>
  ({ step, conversation, contactInbox }) as never

beforeEach(() => {
  vi.clearAllMocks()
  findByInboxIdForWorkspace.mockResolvedValue({
    inboxId: "inbox-zalo",
    auth: { authType: "custom" },
  })
})

describe("zaloPersonalFindUser", () => {
  it("routes to success and saves the found user's fields", async () => {
    runAction.mockResolvedValue({
      uid: "found-uid",
      displayName: "Lan",
      zaloName: "Lan",
      avatar: "https://a.zdn.vn/x.jpg",
    })
    const result = await zaloPersonalFindUser(
      props(
        findStep({
          zaloUserIdFieldId: "f1",
          zaloNameFieldId: "f2",
          zaloAvatarFieldId: "f3",
        }),
      ),
    )
    expect(result.status).toBe("success")
    expect(runAction).toHaveBeenCalledWith("findUserByPhone", {
      auth: { authType: "custom" },
      phoneNumber: "84912345678",
    })
    expect(setValues).toHaveBeenCalledTimes(3)
    expect(setValues).toHaveBeenCalledWith(
      expect.objectContaining({
        contactId: "contact-1",
        fields: [{ customFieldId: "f1", value: "found-uid" }],
      }),
    )
  })

  it("routes to error when nobody uses the number", async () => {
    runAction.mockResolvedValue(null)
    const result = await zaloPersonalFindUser(props(findStep()))
    expect(result.status).toBe("error")
    expect(setValues).not.toHaveBeenCalled()
  })

  it("routes to error for a number that is not valid, without calling Zalo", async () => {
    const result = await zaloPersonalFindUser(
      props(findStep({ phoneNumber: "abc" })),
    )
    expect(result.status).toBe("error")
    expect(runAction).not.toHaveBeenCalled()
  })

  it("routes to error when there is no Zalo personal account to search with", async () => {
    const result = await zaloPersonalFindUser(
      props(findStep(), {
        channel: "messenger",
        inboxId: "inbox-fb",
        sourceId: "x",
      }),
    )
    expect(result.status).toBe("error")
    expect(findByInboxIdForWorkspace).not.toHaveBeenCalled()
  })

  it("uses the inbox the step names", async () => {
    runAction.mockResolvedValue(null)
    await zaloPersonalFindUser(props(findStep({ inboxId: "inbox-other" })))
    expect(findByInboxIdForWorkspace).toHaveBeenCalledWith({
      inboxId: "inbox-other",
      workspaceId: "w1",
    })
  })

  it("keeps success when the optional friend request or contact creation fails", async () => {
    runAction.mockImplementation((name: string) =>
      name === "findUserByPhone"
        ? Promise.resolve({
            uid: "found-uid",
            displayName: "Lan",
            zaloName: null,
            avatar: null,
          })
        : Promise.reject(new Error("already friends")),
    )
    findOrCreateContact.mockRejectedValue(new Error("db down"))
    const result = await zaloPersonalFindUser(
      props(
        findStep({
          addFriend: true,
          friendRequestMessage: "Chào bạn",
          createContact: true,
        }),
      ),
    )
    expect(result.status).toBe("success")
    expect(findOrCreateContact).toHaveBeenCalledWith(
      expect.objectContaining({
        inboxId: "inbox-zalo",
        zaloUserId: "found-uid",
        phoneE164: "+84912345678",
      }),
    )
    expect(runAction).toHaveBeenCalledWith("sendFriendRequest", {
      auth: { authType: "custom" },
      userId: "found-uid",
      message: "Chào bạn",
    })
  })

  it("routes to error when Zalo refuses the lookup", async () => {
    runAction.mockRejectedValue(new Error("rate limited"))
    const result = await zaloPersonalFindUser(props(findStep()))
    expect(result.status).toBe("error")
  })

  describe("send a message", () => {
    const foundUser = {
      uid: "found-uid",
      displayName: "Lan",
      zaloName: null,
      avatar: null,
    }
    const zaloConversation = { id: "zalo-conversation" }
    const zaloContactInboxRow = { id: "ci-zalo", channel: "zaloPersonal" }
    // A Messenger contact who left a phone number: the step names the account.
    const messengerInbox = {
      channel: "messenger",
      inboxId: "inbox-fb",
      sourceId: "psid",
    }

    beforeEach(() => {
      runAction.mockResolvedValue(foundUser)
      findOrCreateContact.mockResolvedValue({
        contactId: "zalo-contact",
        contactInboxId: "ci-zalo",
        isNew: true,
      })
      resolveContactInboxForSend.mockResolvedValue({
        conversation: zaloConversation,
        contactInbox: zaloContactInboxRow,
      })
      createOutgoing.mockResolvedValue({ id: "m1" })
    })

    it("creates the found contact and sends the message into its conversation", async () => {
      const result = await zaloPersonalFindUser(
        props(
          findStep({
            inboxId: "inbox-zalo",
            sendMessage: true,
            message: "Chào {{first_name}}",
          }),
          messengerInbox,
        ),
      )
      expect(result.status).toBe("success")
      expect(result.result).toMatchObject({ messageSent: true })
      expect(findOrCreateContact).toHaveBeenCalledWith(
        expect.objectContaining({
          inboxId: "inbox-zalo",
          zaloUserId: "found-uid",
          firstName: "Lan",
          displayName: "Lan",
        }),
      )
      expect(resolveContactInboxForSend).toHaveBeenCalledWith({
        workspaceId: "w1",
        contactId: "zalo-contact",
        inboxId: "inbox-zalo",
      })
      expect(createOutgoing).toHaveBeenCalledWith({
        conversation: zaloConversation,
        contactInbox: zaloContactInboxRow,
        input: { text: "Chào Lan" },
        sendFrom: "api",
      })
    })

    it("sends nothing when the option is off", async () => {
      const result = await zaloPersonalFindUser(
        props(findStep({ inboxId: "inbox-zalo", message: "Hi" })),
      )
      expect(result.status).toBe("success")
      expect(result.result).not.toHaveProperty("messageSent")
      expect(findOrCreateContact).not.toHaveBeenCalled()
      expect(createOutgoing).not.toHaveBeenCalled()
    })

    it("keeps success when the contact cannot be created, without sending", async () => {
      findOrCreateContact.mockRejectedValue(new Error("db down"))
      const result = await zaloPersonalFindUser(
        props(findStep({ sendMessage: true, message: "Hi" })),
      )
      expect(result.status).toBe("success")
      expect(result.result).toMatchObject({ messageSent: false })
      expect(createOutgoing).not.toHaveBeenCalled()
    })

    it("keeps success when the send is refused", async () => {
      createOutgoing.mockRejectedValue(new Error("refused"))
      const result = await zaloPersonalFindUser(
        props(findStep({ sendMessage: true, message: "Hi" })),
      )
      expect(result.status).toBe("success")
      expect(result.result).toMatchObject({ messageSent: false })
    })

    it("does not send when the user is not found", async () => {
      runAction.mockResolvedValue(null)
      const result = await zaloPersonalFindUser(
        props(findStep({ sendMessage: true, message: "Hi" })),
      )
      expect(result.status).toBe("error")
      expect(createOutgoing).not.toHaveBeenCalled()
    })
  })
})

describe("zaloPersonalFriendRequest", () => {
  const friendStep = (overrides: Record<string, unknown> = {}) => ({
    id: "s2",
    stepType: "zaloPersonalFriendRequest",
    target: "currentContact",
    zaloUserId: "",
    message: "Kết bạn nhé",
    states: [],
    ...overrides,
  })

  it("befriends the contact running the flow", async () => {
    runAction.mockResolvedValue(undefined)
    const result = await zaloPersonalFriendRequest(props(friendStep()))
    expect(result.status).toBe("success")
    expect(runAction).toHaveBeenCalledWith("sendFriendRequest", {
      auth: { authType: "custom" },
      userId: "contact-uid",
      message: "Kết bạn nhé",
    })
  })

  it("befriends another Zalo user id", async () => {
    runAction.mockResolvedValue(undefined)
    await zaloPersonalFriendRequest(
      props(friendStep({ target: "otherUser", zaloUserId: "other-uid" })),
    )
    expect(runAction).toHaveBeenCalledWith(
      "sendFriendRequest",
      expect.objectContaining({ userId: "other-uid" }),
    )
  })

  it("routes to error outside a Zalo personal conversation", async () => {
    const result = await zaloPersonalFriendRequest(
      props(friendStep(), { channel: "telegram", inboxId: "i", sourceId: "x" }),
    )
    expect(result.status).toBe("error")
    expect(runAction).not.toHaveBeenCalled()
  })

  it("routes to error when Zalo refuses", async () => {
    runAction.mockRejectedValue(new Error("blocked"))
    const result = await zaloPersonalFriendRequest(props(friendStep()))
    expect(result.status).toBe("error")
  })
})
