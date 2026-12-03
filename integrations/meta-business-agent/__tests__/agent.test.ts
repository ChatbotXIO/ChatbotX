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
import type { AgentSettingsPatch } from "../src/schemas"
import { testReplySchema } from "../src/schemas"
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

  test("sendTestMessage reads the message id, the seconds timestamp and the product variants", async () => {
    server.use(
      http.post(entityUrl("agent_test"), () =>
        HttpResponse.json({
          ...(fixture("test-reply-handoff") as object),
          timestamp: 1_796_094_968,
          product_variant_ids: ["v1", "v2"],
        }),
      ),
    )
    const reply = await sendTestMessage(credentials, { message: "Hi" })
    expect(reply).toMatchObject({
      message_id: "<id>",
      timestamp: 1_796_094_968,
      product_variant_ids: ["v1", "v2"],
    })
  })
})

describe("settings behaviour fields", () => {
  const settingsBody = (name: string) =>
    HttpResponse.json(fixture(name) as JsonBodyType)

  test("a disabled follow-up is simply absent", async () => {
    server.use(
      http.put(entityUrl("agent_config/settings"), () =>
        settingsBody("settings-followup-off"),
      ),
    )
    const settings = await updateSettings(credentials, {
      followup: { enabled: false },
    })
    expect(settings.followup).toBeUndefined()
    expect(settings.never_say_phrases).toEqual(["[probe] guaranteed refund"])
  })

  test("a custom handoff message and an enabled follow-up are read back", async () => {
    server.use(
      http.put(entityUrl("agent_config/settings"), () =>
        settingsBody("settings-handoff-custom"),
      ),
    )
    const custom = await updateSettings(credentials, {
      handoff: { enabled: true, message_selection: "CUSTOM", message: "m" },
    })
    expect(custom.handoff).toMatchObject({ message_selection: "CUSTOM" })

    server.use(
      http.put(entityUrl("agent_config/settings"), () =>
        settingsBody("settings-followup-message"),
      ),
    )
    const followup = await updateSettings(credentials, {
      followup: {
        enabled: true,
        followup_interval_in_seconds: 900,
        message: "[probe] Still there?",
      },
    })
    expect(followup.followup).toEqual({
      enabled: true,
      followup_interval_in_seconds: 900,
      message: "[probe] Still there?",
    })
  })

  test("the patch sends whole nested objects and the phrase list as given", async () => {
    let body: unknown
    server.use(
      http.put(entityUrl("agent_config/settings"), async ({ request }) => {
        body = await request.json()
        return settingsBody("settings-followup-message")
      }),
    )
    const patch = {
      handoff: { enabled: false },
      followup: {
        enabled: true as const,
        followup_interval_in_seconds: 300 as const,
      },
      never_say_phrases: [],
      ai_audience: "ALLOWLISTED_ONLY" as const,
    }
    await updateSettings(credentials, patch)
    expect(body).toEqual(patch)
  })

  test("an enable without its interval, or with an interval Meta does not offer, does not type-check", () => {
    // @ts-expect-error an enable must carry the interval
    const missing: AgentSettingsPatch = { followup: { enabled: true } }
    const odd: AgentSettingsPatch = {
      // @ts-expect-error 123 is not one of Meta's intervals
      followup: { enabled: true, followup_interval_in_seconds: 123 },
    }
    expect([missing, odd]).toHaveLength(2)
  })

  test.each([
    "error-settings-handoff-enabled",
    "error-settings-interval",
  ])("%s is a definite invalidRequest", async (name) => {
    server.use(
      http.put(entityUrl("agent_config/settings"), () =>
        HttpResponse.json(fixture(name), { status: 400 }),
      ),
    )
    await expect(
      updateSettings(credentials, { handoff: { enabled: true } }),
    ).rejects.toMatchObject({ code: "invalidRequest", outcomeUnknown: false })
  })
})

describe("agent_test ui components", () => {
  const base = { source: "builtin" as const }
  const reply = (ui_components: unknown[]) =>
    testReplySchema.parse({
      ...(fixture("test-reply-handoff") as object),
      ui_components,
    })

  /** One documented example of each of the 14 component types. */
  const documented = [
    ["catalog_message", { body_text: "b" }],
    [
      "cta_url",
      { body_text: "b", button_label_text: "l", button_url: "https://x" },
    ],
    ["document", { document_url: "https://x/a.pdf", filename: "a.pdf" }],
    [
      "multi_product",
      { header_text: "h", body_text: "b", product_retailer_ids: ["s1"] },
    ],
    ["image", { image_url: "https://x/i.png", body_text: "c" }],
    [
      "interactive_list",
      { body_text: "b", button_text: "o", rows: [{ id: "1", title: "t" }] },
    ],
    [
      "interactive_reply_buttons",
      { body_text: "b", buttons: [{ title: "Yes" }] },
    ],
    ["location", { latitude: 1.5, longitude: -2.5, name: "n" }],
    ["location_request", { body_text: "b" }],
    [
      "carousel_quick_reply",
      {
        body_text: "b",
        cards: [{ image_url: "u", card_text: "t", button_text: "x" }],
      },
    ],
    [
      "carousel_multi_quick_reply",
      {
        body_text: "b",
        cards: [
          { image_url: "u", card_text: "t", buttons: [{ button_text: "x" }] },
        ],
      },
    ],
    [
      "carousel_url",
      {
        body_text: "b",
        cards: [
          {
            image_url: "u",
            card_text: "t",
            button_display_text: "d",
            button_url: "https://x",
          },
        ],
      },
    ],
    ["video", { video_url: "https://x/v.mp4", caption: "c" }],
    ["flow", { flow_id: 42 }],
  ] as const

  test("there are 14 documented types", () => {
    expect(documented).toHaveLength(14)
  })

  test.each(
    documented,
  )("%s keeps its type and its content", (type, content) => {
    const [component] =
      reply([{ ...base, component_type: type, [type]: content }])
        .ui_components ?? []
    expect(component).toMatchObject({ component_type: type, [type]: content })
  })

  test("a type Meta adds later becomes unsupported and the reply still parses", () => {
    const parsed = reply([
      { ...base, component_type: "image", image: { image_url: "u" } },
      {
        source: "new_source",
        component_type: "voice_note",
        voice_note: { x: 1 },
      },
    ])
    expect(parsed.ui_components?.[1]).toEqual({
      component_type: "unsupported",
      original_type: "voice_note",
      source: "new_source",
      id: null,
    })
  })

  test("a known type whose content cannot be read also becomes unsupported", () => {
    const [component] =
      reply([
        { ...base, component_type: "location", location: { latitude: "x" } },
      ]).ui_components ?? []
    expect(component).toMatchObject({
      component_type: "unsupported",
      original_type: "location",
    })
  })

  test("an empty list, a missing list and a null content are all accepted", () => {
    expect(reply([]).ui_components).toEqual([])
    expect(
      testReplySchema.parse(fixture("test-reply-no-response")).ui_components,
    ).toEqual([])
    expect(
      reply([{ ...base, component_type: "image", image: null }])
        .ui_components?.[0],
    ).toMatchObject({ component_type: "image" })
  })
})
