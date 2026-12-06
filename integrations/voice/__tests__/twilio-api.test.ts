import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, it } from "vitest"
import {
  configureTwilioNumber,
  fetchTwilioAccount,
  listTwilioIncomingNumbers,
  restoreTwilioNumber,
  TwilioAuthError,
  updateTwilioCall,
} from "../src/twilio/api"

const c = { accountSid: "AC1", authToken: "t" }
const base = "https://api.twilio.com"

describe("twilio api", () => {
  it("maps 401 to TwilioAuthError", async () => {
    server.use(
      http.get(
        `${base}/2010-04-01/Accounts/AC1.json`,
        () => new HttpResponse(null, { status: 401 }),
      ),
    )
    await expect(fetchTwilioAccount(c)).rejects.toBeInstanceOf(TwilioAuthError)
  })
  it("follows next_page_uri", async () => {
    const n = (sid: string) => ({
      sid,
      phone_number: "+1",
      friendly_name: sid,
      capabilities: { voice: true },
    })
    server.use(
      http.get(
        `${base}/2010-04-01/Accounts/AC1/IncomingPhoneNumbers.json`,
        ({ request }) =>
          new URL(request.url).searchParams.get("Page") === "1"
            ? HttpResponse.json({
                incoming_phone_numbers: [n("PN2")],
                next_page_uri: null,
              })
            : HttpResponse.json({
                incoming_phone_numbers: [n("PN1")],
                next_page_uri:
                  "/2010-04-01/Accounts/AC1/IncomingPhoneNumbers.json?Page=1&PageSize=100",
              }),
      ),
    )
    const r = await listTwilioIncomingNumbers(c)
    expect(r.map((x) => x.sid)).toEqual(["PN1", "PN2"])
    expect(r[0]?.voiceCapable).toBe(true)
  })
  it("21220 maps to callEnded, ok otherwise", async () => {
    server.use(
      http.post(`${base}/2010-04-01/Accounts/AC1/Calls/CAdead.json`, () =>
        HttpResponse.json(
          { code: 21_220, message: "not in-progress" },
          { status: 400 },
        ),
      ),
      http.post(`${base}/2010-04-01/Accounts/AC1/Calls/CAok.json`, () =>
        HttpResponse.json({}),
      ),
    )
    expect(await updateTwilioCall(c, "CAdead", { status: "completed" })).toBe(
      "callEnded",
    )
    expect(await updateTwilioCall(c, "CAok", { twiml: "<Response/>" })).toBe(
      "ok",
    )
  })
})

describe("twilio number configure / restore form bodies", () => {
  const NUMBER_URL = `${base}/2010-04-01/Accounts/AC1/IncomingPhoneNumbers/PN1.json`
  const capture = () => {
    const bodies: Record<string, string>[] = []
    server.use(
      http.post(NUMBER_URL, async ({ request }) => {
        bodies.push(
          Object.fromEntries(new URLSearchParams(await request.text())),
        )
        return HttpResponse.json({})
      }),
    )
    return bodies
  }

  it("configure points the number at our webhooks and detaches any app", async () => {
    const bodies = capture()
    await configureTwilioNumber(c, "PN1", {
      voiceUrl: "https://hooks.test/voice",
      statusCallback: "https://hooks.test/status",
    })
    expect(bodies).toEqual([
      {
        VoiceUrl: "https://hooks.test/voice",
        VoiceMethod: "POST",
        StatusCallback: "https://hooks.test/status",
        StatusCallbackMethod: "POST",
        VoiceApplicationSid: "",
      },
    ])
  })

  it("restore with no previous config clears the URLs and sends no method enums", async () => {
    const bodies = capture()
    await restoreTwilioNumber(c, "PN1", null)
    expect(bodies).toEqual([
      { VoiceUrl: "", StatusCallback: "", VoiceApplicationSid: "" },
    ])
  })

  it("restore with null methods omits them but keeps the stored URLs", async () => {
    const bodies = capture()
    await restoreTwilioNumber(c, "PN1", {
      voiceUrl: "https://old.example/voice",
      voiceMethod: null,
      statusCallback: null,
      statusCallbackMethod: null,
      voiceApplicationSid: null,
    })
    expect(bodies).toEqual([
      {
        VoiceUrl: "https://old.example/voice",
        StatusCallback: "",
        VoiceApplicationSid: "",
      },
    ])
  })

  it("restore with a full previous config sends every field", async () => {
    const bodies = capture()
    await restoreTwilioNumber(c, "PN1", {
      voiceUrl: "https://old.example/voice",
      voiceMethod: "GET",
      statusCallback: "https://old.example/status",
      statusCallbackMethod: "GET",
      voiceApplicationSid: "AP1",
    })
    expect(bodies).toEqual([
      {
        VoiceUrl: "https://old.example/voice",
        VoiceMethod: "GET",
        StatusCallback: "https://old.example/status",
        StatusCallbackMethod: "GET",
        VoiceApplicationSid: "AP1",
      },
    ])
  })
})
