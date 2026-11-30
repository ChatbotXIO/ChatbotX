import type { JsonBodyType } from "msw"
import { HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import {
  getEligibility,
  getSettings,
  onboardAgent,
  sendTestMessage,
  updateSettings,
} from "../src/apis/agent"
import { configVersionSchema } from "../src/schemas"
import { credentials, entityUrl, fixture, useMswServer } from "./support/server"

const server = useMswServer()

describe("agent apis", () => {
  test("getEligibility reads an eligible entity", async () => {
    server.use(
      http.get(entityUrl("agent_eligibility"), () =>
        HttpResponse.json(fixture("eligibility-eligible")),
      ),
    )
    await expect(getEligibility(credentials)).resolves.toEqual({
      is_eligible: true,
    })
  })

  test("getEligibility keeps the reason for an ineligible entity", async () => {
    server.use(
      http.get(entityUrl("agent_eligibility"), () =>
        HttpResponse.json(fixture("eligibility-ineligible")),
      ),
    )
    const result = await getEligibility(credentials)
    expect(result.is_eligible).toBe(false)
    expect(result.ineligibility_reason).toContain("not available")
  })

  test("onboardAgent posts an empty body and returns the agent id", async () => {
    let body: unknown
    server.use(
      http.post(entityUrl("agent_onboarding"), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("onboarding"), { status: 201 })
      }),
    )
    await expect(onboardAgent(credentials)).resolves.toEqual({
      agent_id: "<id>",
    })
    expect(body).toEqual({})
  })

  test("getSettings returns an empty list when no agent exists", async () => {
    server.use(
      http.get(entityUrl("agent_config/settings"), () =>
        HttpResponse.json(fixture("settings-empty")),
      ),
    )
    await expect(getSettings(credentials)).resolves.toEqual([])
  })

  test("getSettings parses a live agent", async () => {
    server.use(
      http.get(entityUrl("agent_config/settings"), () =>
        HttpResponse.json(fixture("settings-live")),
      ),
    )
    const [settings] = await getSettings(credentials)
    expect(settings).toMatchObject({
      channel: "whatsapp",
      rollout: { enabled: true },
      ai_audience: "EVERYONE",
    })
  })

  test("getSettings surfaces the terms-of-service rejection", async () => {
    server.use(
      http.get(entityUrl("agent_config/settings"), () =>
        HttpResponse.json(fixture("error-terms-of-service"), { status: 403 }),
      ),
    )
    await expect(getSettings(credentials)).rejects.toMatchObject({
      code: "termsRequired",
    })
  })

  test("updateSettings sends only the patch", async () => {
    let body: unknown
    server.use(
      http.put(entityUrl("agent_config/settings"), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(
          (fixture("settings-live") as JsonBodyType[])[0],
        )
      }),
    )
    await updateSettings(credentials, {
      rollout: { enabled: true },
      ai_audience: "EVERYONE",
    })
    expect(body).toEqual({
      rollout: { enabled: true },
      ai_audience: "EVERYONE",
    })
  })

  test("sendTestMessage starts a conversation without a conversation id", async () => {
    let body: unknown
    server.use(
      http.post(entityUrl("agent_test"), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("test-reply-handoff"))
      }),
    )
    const reply = await sendTestMessage(credentials, { message: "Hi" })
    expect(body).toEqual({ user_msg: "Hi" })
    expect(reply.handoff_reason).toBe("business_missing_info")
  })

  test("sendTestMessage continues a conversation and reads a no-response turn", async () => {
    let body: unknown
    server.use(
      http.post(entityUrl("agent_test"), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("test-reply-no-response"))
      }),
    )
    const reply = await sendTestMessage(credentials, {
      message: "Human please",
      conversationId: "conv-1",
    })
    expect(body).toEqual({
      user_msg: "Human please",
      conversation_id: "conv-1",
    })
    expect(reply.no_response_reason).toBe("ELIGIBILITY_CHECK_FAILED")
  })

  test("the configuration version schema reads a real list entry", () => {
    const [version] = (fixture("config-versions") as { data: unknown[] }).data
    expect(configVersionSchema.parse(version)).toMatchObject({
      reason: "public_api_write",
      is_active: true,
    })
  })
})
