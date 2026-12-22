import { createHmac } from "node:crypto"
import type { Context, HandleRequestProps } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { receiveMessage } from "../src/handlers/message/incoming-message"
import { roundDownToSecond } from "../src/handlers/message/referral"
import { webhookHandler } from "../src/handlers/webhook"
import { logger } from "../src/lib/logger"
import type { TiktokAuthValue, TiktokConfig } from "../src/schema"

vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const CLIENT_SECRET = "test-client-secret"
const BUSINESS_OPEN_ID = "-000m4JH_b1JiHPxoOSKii9FmQCeIA2fZ7Jw"
const CUSTOMER_ID = "+ZMM6I2kBFMYfuEhZjEEt6o0FEebXi68VHcHvO0WgQlZMkbqHafwNm7D4"
const AD_ID = "1784597710532626"
const ADVERTISER_ID = "7293416730083393537"
const EMBED_URL =
  "https://www.tiktok.com/player/v1/1234567891234567891?utm_campaign=tt4d_open_api&utm_source=dm"
const CLICKED_AT_MS = 1_701_090_879_815

const config = {
  clientId: "test-client-id",
  clientSecret: CLIENT_SECRET,
  openId: BUSINESS_OPEN_ID,
  redirectUrl: "https://example.com/callback",
} as TiktokConfig

/** `im_referral_msg` content, shaped like TikTok's documented sample. */
const adReferralContent = (overrides: Record<string, unknown> = {}) => ({
  from: "vappe256",
  to: "userxyz",
  unique_identifier: CUSTOMER_ID,
  from_user: { id: CUSTOMER_ID, role: "personal_account" },
  to_user: { id: BUSINESS_OPEN_ID, role: "business_account" },
  conversation_id: "u5JhpselBAhoPOlnH0tZ9y07kg==",
  timestamp: CLICKED_AT_MS + 2000,
  is_follower: true,
  referral: {
    source: "ad",
    ad: {
      advertiser_id: ADVERTISER_ID,
      ad_id: AD_ID,
      timestamp: CLICKED_AT_MS,
      ad_name: "Winter sale",
      embed_url: EMBED_URL,
    },
  },
  ...overrides,
})

const envelope = (content: string) => ({
  client_key: "client-key",
  event: "im_referral_msg",
  create_time: 1_701_090_880,
  user_openid: BUSINESS_OPEN_ID,
  content,
})

const webhookProps = (
  payload: Record<string, unknown>,
  queue: { add: ReturnType<typeof vi.fn> },
): HandleRequestProps<TiktokConfig> => {
  const body = JSON.stringify(payload)
  const timestamp = Math.floor(Date.now() / 1000)
  const signature = createHmac("sha256", CLIENT_SECRET)
    .update(`${timestamp}.${body}`)
    .digest("hex")
  return {
    config,
    req: new Request("https://example.com/webhook", {
      body,
      headers: { "TikTok-Signature": `t=${timestamp},s=${signature}` },
      method: "POST",
    }),
    queue: queue as never,
  }
}

const receive = (content: string) =>
  receiveMessage({
    ctx: {} as Context<TiktokAuthValue>,
    data: {
      integrationType: "tiktok",
      integrationIdentifier: BUSINESS_OPEN_ID,
      payload: envelope(content),
    },
  })

describe("im_referral_msg webhook", () => {
  let queue: { add: ReturnType<typeof vi.fn> }

  beforeEach(() => {
    queue = { add: vi.fn().mockResolvedValue(undefined) }
    vi.mocked(logger.warn).mockClear()
  })

  test("queues an ad referral on the inbound message path", async () => {
    const payload = envelope(JSON.stringify(adReferralContent()))

    await expect(webhookHandler(webhookProps(payload, queue))).resolves.toBe(
      "ok",
    )

    expect(queue.add).toHaveBeenCalledTimes(1)
    expect(queue.add).toHaveBeenCalledWith("incomingMessage", {
      type: "incomingMessage",
      data: {
        integrationType: "tiktok",
        integrationIdentifier: BUSINESS_OPEN_ID,
        payload,
      },
    })
  })

  test("queues a TikTok.me link referral", async () => {
    const payload = envelope(
      JSON.stringify(
        adReferralContent({
          referral: {
            source: "short_link",
            short_link: { ref: "promo-1", prefilled_message: "Hi" },
          },
        }),
      ),
    )

    await webhookHandler(webhookProps(payload, queue))

    expect(queue.add).toHaveBeenCalledTimes(1)
  })

  test.each([
    [
      "an ad without an id",
      adReferralContent({
        referral: { source: "ad", ad: { ad_name: "No id" } },
      }),
    ],
    [
      "an unknown referral source",
      adReferralContent({ referral: { source: "qr_code" } }),
    ],
    ["content without a customer", { referral: { source: "ad" } }],
  ])("drops %s instead of opening an empty conversation", async (_label, content) => {
    const payload = envelope(JSON.stringify(content))

    await expect(webhookHandler(webhookProps(payload, queue))).resolves.toBe(
      "ok",
    )

    expect(queue.add).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalled()
  })

  test("drops content that is not JSON", async () => {
    await webhookHandler(webhookProps(envelope("{not json"), queue))

    expect(queue.add).not.toHaveBeenCalled()
  })
})

describe("receiveMessage — im_referral_msg", () => {
  test("returns a referral-only delivery for the customer who clicked the ad", async () => {
    const result = await receive(JSON.stringify(adReferralContent()))

    expect(result.message).toBeNull()
    expect(result.contact).toEqual({
      sourceId: CUSTOMER_ID,
      channelConversationId: "u5JhpselBAhoPOlnH0tZ9y07kg==",
      firstName: "vappe256",
      lastName: "",
      profileSnapshot: {
        followsBusiness: true,
        businessFollowsContact: null,
        accountVerified: null,
        followerCount: null,
        observedAt: new Date(CLICKED_AT_MS + 2000).toISOString(),
      },
    })
    expect(result.referral).toEqual({
      source: "TIKTOK_ADS",
      adId: AD_ID,
      adTitle: "Winter sale",
      adBody: null,
      sourceUrl: EMBED_URL,
      sourcePlatform: "tiktok",
      advertiserId: ADVERTISER_ID,
    })
    expect(result.referralSource).toBe("ADS")
    expect(result.ref).toBeNull()
    expect(result.postbackAction).toBeNull()
  })

  test("carries no follow fact when TikTok does not say", async () => {
    const result = await receive(
      JSON.stringify(adReferralContent({ is_follower: undefined })),
    )

    expect(result.contact.profileSnapshot).toBeUndefined()
  })

  // The conversation list reports the same click in seconds; keying on the
  // second makes a webhook and a later backfill of one click a single touch.
  test("dates the touch at the click time, rounded down to the second", async () => {
    const result = await receive(JSON.stringify(adReferralContent()))

    expect(result.occurredAt).toEqual(new Date(1_701_090_879_000))
    expect(roundDownToSecond(1_701_090_879_000)).toEqual(
      roundDownToSecond(CLICKED_AT_MS),
    )
  })

  test("falls back to the entry time, then the envelope time, when the click time is missing", async () => {
    const withoutClickTime = adReferralContent({
      referral: { source: "ad", ad: { ad_id: AD_ID } },
    })
    expect(
      (await receive(JSON.stringify(withoutClickTime))).occurredAt,
    ).toEqual(new Date(1_701_090_881_000))

    const withoutAnyTime = { ...withoutClickTime, timestamp: undefined }
    expect((await receive(JSON.stringify(withoutAnyTime))).occurredAt).toEqual(
      new Date(1_701_090_880_000),
    )
  })

  // A 19-digit id sent as a JSON number would come back rounded from
  // `JSON.parse`, naming an ad that does not exist.
  test("keeps ad ids TikTok sends as JSON numbers intact", async () => {
    const content = JSON.stringify(adReferralContent()).replace(
      `"advertiser_id":"${ADVERTISER_ID}","ad_id":"${AD_ID}"`,
      `"advertiser_id":${ADVERTISER_ID},"ad_id":${AD_ID}`,
    )
    expect(content).toContain(`"ad_id":${AD_ID}`)

    const result = await receive(content)

    expect(result.referral?.adId).toBe(AD_ID)
    expect(result.referral?.advertiserId).toBe(ADVERTISER_ID)
  })

  test("writes an absent ad name as null so a new ad does not inherit the previous headline", async () => {
    const result = await receive(
      JSON.stringify(
        adReferralContent({
          referral: { source: "ad", ad: { ad_id: AD_ID, ad_name: "  " } },
        }),
      ),
    )

    expect(result.referral).toMatchObject({
      adId: AD_ID,
      adTitle: null,
      sourceUrl: null,
      advertiserId: null,
    })
  })

  test("stores a TikTok.me link as a link referral, not an ad", async () => {
    const result = await receive(
      JSON.stringify(
        adReferralContent({
          referral: {
            source: "short_link",
            short_link: { ref: "promo-1", prefilled_message: "Hi" },
          },
        }),
      ),
    )

    expect(result.referral).toEqual({
      source: "TIKTOK_SHORTLINK",
      ref: "promo-1",
    })
    expect(result.referralSource).toBe("SHORTLINK")
  })
})
