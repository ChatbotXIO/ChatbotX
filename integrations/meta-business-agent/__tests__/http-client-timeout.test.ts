import { delay, HttpResponse, http } from "msw"
import { describe, expect, test, vi } from "vitest"
import { z } from "zod"
import {
  ACCESS_TOKEN,
  ENTITY_ID,
  entityUrl,
  fixture,
  useMswServer,
} from "./support/server"

const SHORT_DEFAULT_MS = 200
const SLOW_RESPONSE_MS = 700
const LONG_DEADLINE_MS = 5000

// A reduced instance default makes it observable whether a per-call timeout wins.
vi.doMock("../src/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/constants")>()),
  REQUEST_TIMEOUT_MS: SHORT_DEFAULT_MS,
}))

const server = useMswServer()
const base = { entityId: ENTITY_ID, accessToken: ACCESS_TOKEN } as const
const okSchema = z.object({ ok: z.boolean() })

describe("per-call timeout", () => {
  test("a longer per-call deadline overrides the shorter instance default", async () => {
    server.use(
      http.get(entityUrl("slow"), async () => {
        await delay(SLOW_RESPONSE_MS)
        return HttpResponse.json({ ok: true })
      }),
    )
    const { metaBusinessAgentClient } = await import("../src/lib/http-client")

    await expect(
      metaBusinessAgentClient.request(okSchema, {
        ...base,
        method: "get",
        path: "slow",
        timeoutMs: LONG_DEADLINE_MS,
      }),
    ).resolves.toEqual({ ok: true })
  })

  test("without an override the instance default applies", async () => {
    server.use(
      http.get(entityUrl("slow"), async () => {
        await delay(SLOW_RESPONSE_MS)
        return HttpResponse.json({ ok: true })
      }),
    )
    const { metaBusinessAgentClient } = await import("../src/lib/http-client")

    await expect(
      metaBusinessAgentClient.request(okSchema, {
        ...base,
        method: "get",
        path: "slow",
      }),
    ).rejects.toMatchObject({ outcomeUnknown: true })
  })

  test("sendTestMessage waits past the instance default for a turn that calls tools", async () => {
    server.use(
      http.post(entityUrl("agent_test"), async () => {
        await delay(SLOW_RESPONSE_MS)
        return HttpResponse.json(fixture("test-reply-handoff"))
      }),
    )
    const { sendTestMessage } = await import("../src/apis/agent")

    await expect(
      sendTestMessage(base, { message: "Do you have jeans?" }),
    ).resolves.toMatchObject({ conversation_id: expect.any(String) })
  })

  test("runConnectorTool waits past the instance default for a slow upstream", async () => {
    server.use(
      http.post(entityUrl("agent_connectors/c1/tools/t1/run"), async () => {
        await delay(SLOW_RESPONSE_MS)
        return HttpResponse.json(fixture("tool-run"))
      }),
    )
    const { runConnectorTool } = await import("../src/apis/connectors")

    await expect(runConnectorTool(base, "c1", "t1")).resolves.toMatchObject({
      status: "success",
    })
  })
})
