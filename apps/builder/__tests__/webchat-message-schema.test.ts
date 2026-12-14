import { describe, expect, test } from "vitest"
import { createGuestConversationId } from "@/features/integration-webchat/lib/guest-conversation-id"
import { createWebchatMessageRequest } from "@/features/messages/schema/mutation"
import {
  listGuestMessagesRequest,
  listMessagesRequest,
} from "@/features/messages/schema/query"

const WORKSPACE_ID = "11530439376896"
const WEBCHAT_ID = "11616773281153024"

const baseInput = (guestConversationId: string) => ({
  text: "hello",
  workspaceId: WORKSPACE_ID,
  webchatId: WEBCHAT_ID,
  guestConversationId,
})

describe("createWebchatMessageRequest — guestConversationId", () => {
  test("accepts the `<workspaceId>:<uuid>` id the server actually mints — a digits-only rule here leaves the widget's send button permanently disabled, since the form only enables it on formState.isValid", () => {
    const result = createWebchatMessageRequest.safeParse(
      baseInput(createGuestConversationId(WORKSPACE_ID)),
    )

    expect(result.success).toBe(true)
  })

  test("still accepts a legacy digits-only Snowflake id, which returning visitors carry in localStorage", () => {
    const result = createWebchatMessageRequest.safeParse(
      baseInput("11616773281153025"),
    )

    expect(result.success).toBe(true)
  })

  test("rejects an arbitrary string — the id is the only proof a caller owns the guest session, so the format stays tight", () => {
    const result = createWebchatMessageRequest.safeParse(
      baseInput("../../not-an-id"),
    )

    expect(result.success).toBe(false)
  })

  test("rejects a non-uuid suffix", () => {
    const result = createWebchatMessageRequest.safeParse(
      baseInput(`${WORKSPACE_ID}:guest-1`),
    )

    expect(result.success).toBe(false)
  })
})

describe("listGuestMessagesRequest — guestConversationId", () => {
  test("accepts the minted id so history loads for a new visitor", () => {
    const result = listGuestMessagesRequest.safeParse({
      workspaceId: WORKSPACE_ID,
      webchatId: WEBCHAT_ID,
      guestConversationId: createGuestConversationId(WORKSPACE_ID),
    })

    expect(result.success).toBe(true)
  })
})

describe("message list perPage bound", () => {
  const guest = {
    workspaceId: WORKSPACE_ID,
    webchatId: WEBCHAT_ID,
    guestConversationId: createGuestConversationId(WORKSPACE_ID),
  }
  const inbox = { workspaceId: WORKSPACE_ID, conversationId: "3" }

  test.each([
    [0, false],
    [1, true],
    [50, true],
    [51, false],
    [20.5, false],
  ])("perPage %s is accepted: %s", (perPage, accepted) => {
    expect(
      listGuestMessagesRequest.safeParse({ ...guest, perPage }).success,
    ).toBe(accepted)
    expect(listMessagesRequest.safeParse({ ...inbox, perPage }).success).toBe(
      accepted,
    )
  })
})
