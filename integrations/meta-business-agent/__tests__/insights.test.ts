import { HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import { listConversationTurns } from "../src/apis/insights"
import { credentials, entityUrl, fixture, useMswServer } from "./support/server"

const server = useMswServer()

describe("conversation turns", () => {
  test("sends the user and paging as query parameters and omits unset ones", async () => {
    let url: URL | undefined
    server.use(
      http.get(entityUrl("insights/conversations/turns"), ({ request }) => {
        url = new URL(request.url)
        return HttpResponse.json(fixture("conversation-turns"))
      }),
    )
    await listConversationTurns(credentials, {
      user_phone_number: "conv-1",
      limit: 25,
      after: "cursor",
    })
    expect(Object.fromEntries(url?.searchParams ?? [])).toEqual({
      user_phone_number: "conv-1",
      limit: "25",
      after: "cursor",
    })
  })

  test("parses a turn: millisecond timestamp, no message_id, LLM step", async () => {
    server.use(
      http.get(entityUrl("insights/conversations/turns"), () =>
        HttpResponse.json(fixture("conversation-turns")),
      ),
    )
    const { data, paging } = await listConversationTurns(credentials, {
      user_phone_number: "conv-1",
    })
    expect(data[0]).toMatchObject({
      turn_id: "traj_<id>",
      conversation_id: "<id>",
      e2e_latency_ms: 12_841,
      steps: [{ type: "LLM_CALL" }],
    })
    expect(data[0]?.message_id).toBeUndefined()
    expect(paging).toBeUndefined()
  })

  test("an empty page can still carry a next cursor", async () => {
    server.use(
      http.get(entityUrl("insights/conversations/turns"), () =>
        HttpResponse.json({
          data: [],
          paging: { cursors: { after: "next-cursor" }, next: "https://x/next" },
        }),
      ),
    )
    const result = await listConversationTurns(credentials, {
      user_phone_number: "conv-1",
    })
    expect(result.data).toEqual([])
    expect(result.paging?.cursors?.after).toBe("next-cursor")
  })

  test("a conversation Meta does not know is notFound", async () => {
    server.use(
      http.get(entityUrl("insights/conversations/turns"), () =>
        HttpResponse.json(
          { title: "Not found", detail: "Consumer not found", status: 404 },
          { status: 404 },
        ),
      ),
    )
    await expect(
      listConversationTurns(credentials, { user_phone_number: "x" }),
    ).rejects.toMatchObject({ code: "notFound" })
  })
})
