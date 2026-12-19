import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, it } from "vitest"
import {
  fetchTwilioAccount,
  listTwilioIncomingNumbers,
  TwilioApiError,
  TwilioAuthError,
  toTwilioError,
  twilioRequest,
} from "../src"

const c = { accountSid: "AC1", authToken: "t" }
const base = "https://api.twilio.com/2010-04-01"
const listUrl = `${base}/Accounts/AC1/IncomingPhoneNumbers.json`

describe("twilio client", () => {
  it("401 maps to TwilioAuthError", async () => {
    server.use(
      http.get(
        `${base}/Accounts/AC1.json`,
        () => new HttpResponse(null, { status: 401 }),
      ),
    )
    await expect(fetchTwilioAccount(c)).rejects.toBeInstanceOf(TwilioAuthError)
  })

  it("error body code is kept on TwilioApiError", async () => {
    server.use(
      http.post(`${base}/Accounts/AC1/Messages.json`, () =>
        HttpResponse.json(
          { code: 21_610, message: "opted out" },
          { status: 400 },
        ),
      ),
    )
    const res = await twilioRequest(c, `${base}/Accounts/AC1/Messages.json`, {
      method: "POST",
      form: { Body: "x" },
    })
    const err = await toTwilioError(res)
    expect(err).toBeInstanceOf(TwilioApiError)
    expect((err as TwilioApiError).code).toBe(21_610)
    expect((err as TwilioApiError).status).toBe(400)
  })

  it("listTwilioIncomingNumbers maps capabilities.sms/mms and sms_url/sms_application_sid", async () => {
    server.use(
      http.get(listUrl, () =>
        HttpResponse.json({
          incoming_phone_numbers: [
            {
              sid: "PN1",
              phone_number: "+1555",
              friendly_name: "n",
              capabilities: { voice: false, sms: true, mms: true },
              sms_url: "https://x/sms",
              sms_application_sid: "AP9",
            },
            {
              sid: "PN2",
              phone_number: "+1666",
              friendly_name: "m",
              capabilities: { voice: true },
              sms_url: "",
            },
          ],
          next_page_uri: null,
        }),
      ),
    )
    const [a, b] = await listTwilioIncomingNumbers(c)
    expect(a).toMatchObject({
      voiceCapable: false,
      smsCapable: true,
      mmsCapable: true,
      smsUrl: "https://x/sms",
      smsApplicationSid: "AP9",
    })
    expect(b).toMatchObject({
      voiceCapable: true,
      smsCapable: false,
      mmsCapable: false,
      smsUrl: null,
      smsApplicationSid: null,
    })
  })

  it("follows next_page_uri", async () => {
    const n = (sid: string) => ({
      sid,
      phone_number: "+1",
      friendly_name: sid,
      capabilities: { voice: true },
    })
    server.use(
      http.get(listUrl, ({ request }) =>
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
})
