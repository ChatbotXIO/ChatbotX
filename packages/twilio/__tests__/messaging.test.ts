import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, it } from "vitest"
import {
  addNumberToMessagingService,
  createMessagingService,
  deleteMessagingService,
  fetchMessagingService,
  removeNumberFromMessagingService,
  sendTwilioMessage,
  TwilioNumberInOtherServiceError,
} from "../src"

const c = { accountSid: "AC1", authToken: "t" }
const svc = "https://messaging.twilio.com/v1/Services"
const notFound = () => new HttpResponse(null, { status: 404 })

describe("twilio messaging", () => {
  it("create posts UseInboundWebhookOnNumber=false and InboundMethod=POST", async () => {
    let form: URLSearchParams | undefined
    server.use(
      http.post(svc, async ({ request }) => {
        form = new URLSearchParams(await request.text())
        return HttpResponse.json({ sid: "MG1" })
      }),
    )
    const out = await createMessagingService(c, {
      friendlyName: "ChatbotX W",
      inboundRequestUrl: "https://x/inbound",
      statusCallback: "https://x/status",
    })
    expect(out).toEqual({ sid: "MG1" })
    expect(Object.fromEntries(form ?? [])).toEqual({
      FriendlyName: "ChatbotX W",
      InboundRequestUrl: "https://x/inbound",
      InboundMethod: "POST",
      StatusCallback: "https://x/status",
      UseInboundWebhookOnNumber: "false",
    })
  })

  it("add returns added on success and alreadyInService on 21710", async () => {
    server.use(
      http.post(`${svc}/MG1/PhoneNumbers`, async ({ request }) => {
        const f = new URLSearchParams(await request.text())
        if (f.get("PhoneNumberSid") === "PN1") {
          return HttpResponse.json({ sid: "PN1" })
        }
        return HttpResponse.json({ code: 21_710 }, { status: 409 })
      }),
    )
    expect(await addNumberToMessagingService(c, "MG1", "PN1")).toBe("added")
    expect(await addNumberToMessagingService(c, "MG1", "PN2")).toBe(
      "alreadyInService",
    )
  })

  it("add throws TwilioNumberInOtherServiceError on 21712", async () => {
    server.use(
      http.post(`${svc}/MG1/PhoneNumbers`, () =>
        HttpResponse.json({ code: 21_712 }, { status: 409 }),
      ),
    )
    await expect(
      addNumberToMessagingService(c, "MG1", "PN1"),
    ).rejects.toBeInstanceOf(TwilioNumberInOtherServiceError)
  })

  it("remove and delete resolve on 404", async () => {
    server.use(
      http.delete(`${svc}/MG1/PhoneNumbers/PN1`, notFound),
      http.delete(`${svc}/MG1`, notFound),
    )
    await expect(
      removeNumberFromMessagingService(c, "MG1", "PN1"),
    ).resolves.toBeUndefined()
    await expect(deleteMessagingService(c, "MG1")).resolves.toBeUndefined()
  })

  it("fetch returns null on 404", async () => {
    server.use(http.get(`${svc}/MG1`, notFound))
    expect(await fetchMessagingService(c, "MG1")).toBeNull()
  })

  it("send sets MessagingServiceSid and From, one MediaUrl per url", async () => {
    let form: URLSearchParams | undefined
    server.use(
      http.post(
        "https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json",
        async ({ request }) => {
          form = new URLSearchParams(await request.text())
          return HttpResponse.json({ sid: "SM1" })
        },
      ),
    )
    const out = await sendTwilioMessage(c, {
      messagingServiceSid: "MG1",
      from: "+15550001",
      to: "+15550002",
      body: "hi",
      mediaUrls: ["https://a/1.png", "https://a/2.png"],
    })
    expect(out).toEqual({ sid: "SM1" })
    expect(form?.get("MessagingServiceSid")).toBe("MG1")
    expect(form?.get("From")).toBe("+15550001")
    expect(form?.get("To")).toBe("+15550002")
    expect(form?.get("Body")).toBe("hi")
    expect(form?.getAll("MediaUrl")).toEqual([
      "https://a/1.png",
      "https://a/2.png",
    ])
  })
})
