import { AuthType } from "@chatbotx.io/sdk"
import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { facebookOauthCredential } from "@chatbotx.io/vitest-config/test-utils"
import { beforeEach, describe, expect, test } from "vitest"
import {
  generateAdsAuthUrl,
  getAppScopedUserId,
  revokePermission,
} from "../src/apis/auth"
import { integration } from "../src/integration"
import type { FacebookAdsAuthValue } from "../src/schemas"

/**
 * The Ads Marketing API version is owned by the code: an old `auth.version`
 * stored on a connection, or the Messenger credential's `version`, never
 * reaches a request path or the OAuth dialog.
 */
const EXPECTED_VERSION = "v27.0"
const STALE_VERSION = "v23.0"

// `auth.version` is still parsed for backward compatibility; the stale value
// is the one old rows carry.
const auth: FacebookAdsAuthValue = {
  authType: AuthType.custom,
  accessToken: "ADS_TOKEN",
  version: STALE_VERSION,
}
const ctx = { auth } as never

let requests: { method: string; pathname: string; search: string }[] = []

const GRAPH_HOST = "https://graph.facebook.com"

beforeEach(() => {
  requests = []
  server.use(
    http.all(`${GRAPH_HOST}/*`, ({ request }) => {
      const url = new URL(request.url)
      requests.push({
        method: request.method,
        pathname: url.pathname,
        search: url.search,
      })
      return HttpResponse.json({
        id: "obj_1",
        data: [],
        access_token: "token",
        images: { "photo.jpg": { hash: "h" } },
        success: true,
      })
    }),
  )
})

const lastPath = (): string => requests.at(-1)?.pathname ?? ""

describe("Ads Marketing API version is code-owned", () => {
  test("OAuth dialog uses v27.0 even when the credential config says v23.0", () => {
    const url = integration.connection?.authorizeUrl?.({
      credential: facebookOauthCredential,
      callbackUrl: "https://app.example.test/callback",
      state: "s.n",
    })
    expect(new URL(url as string).pathname).toBe(
      `/${EXPECTED_VERSION}/dialog/oauth`,
    )
  })

  test("token exchange (code and long-lived) uses v27.0 and stores no version", async () => {
    const stored = await integration.connection?.exchangeCode?.({
      code: "code",
      callbackUrl: "https://app.example.test/callback",
      credential: facebookOauthCredential,
    })
    const paths = requests.map((r) => r.pathname)
    expect(paths).toEqual([
      `/${EXPECTED_VERSION}/oauth/access_token`,
      `/${EXPECTED_VERSION}/oauth/access_token`,
    ])
    expect(stored).not.toHaveProperty("version")
  })

  test("a read ignores the stored auth.version", async () => {
    await integration.actions?.getAdAccounts?.({ ctx } as never)
    expect(lastPath()).toBe(`/${EXPECTED_VERSION}/me/adaccounts`)
  })

  test("verify ignores the stored auth.version", async () => {
    await integration.connection?.verify?.({ auth } as never)
    expect(lastPath()).toBe(`/${EXPECTED_VERSION}/me/adaccounts`)
  })

  test("a write ignores the stored auth.version", async () => {
    await integration.actions?.createMessagingCampaign?.({
      ctx,
      props: {
        adAccountId: "act_9",
        name: "Campaign",
        specialAdCategories: [],
      },
    } as never)
    expect(lastPath()).toBe(`/${EXPECTED_VERSION}/act_9/campaigns`)
  })

  test("image and video uploads ignore the stored auth.version", async () => {
    const file = {
      adAccountId: "act_9",
      fileName: "photo.jpg",
      bytes: new Uint8Array([1]),
      mimeType: "image/jpeg",
    }
    await integration.actions?.uploadMessagingAdImage?.({
      ctx,
      props: file,
    } as never)
    expect(lastPath()).toBe(`/${EXPECTED_VERSION}/act_9/adimages`)

    await integration.actions?.uploadMessagingAdVideo?.({
      ctx,
      props: { ...file, fileName: "clip.mp4", mimeType: "video/mp4" },
    } as never)
    expect(lastPath()).toBe(`/${EXPECTED_VERSION}/act_9/advideos`)
  })

  test("permission revocation and the identity lookup use the pinned version", async () => {
    await revokePermission("ADS_TOKEN", "ads_management")
    expect(requests.at(-1)).toMatchObject({
      method: "DELETE",
      pathname: `/${EXPECTED_VERSION}/me/permissions/ads_management`,
    })
    expect(await getAppScopedUserId("ADS_TOKEN")).toBe("obj_1")
    expect(requests.at(-1)).toMatchObject({
      method: "GET",
      pathname: `/${EXPECTED_VERSION}/me`,
    })
    expect(new URLSearchParams(requests.at(-1)?.search).get("fields")).toBe(
      "id",
    )
  })

  test("the engine disconnect hook never calls Graph", async () => {
    await integration.disconnect?.(auth)
    expect(requests).toEqual([])
  })

  test("the OAuth dialog only re-asks missing permissions", () => {
    const url = generateAdsAuthUrl({
      clientId: "c",
      redirectUrl: "https://cb",
      state: "s",
    })
    expect(new URL(url).searchParams.get("auth_type")).toBe("rerequest")
  })

  test("id-list reads are scoped to the ad account, never the removed root ?ids= read", async () => {
    await integration.actions?.listMessagingAdsByIds?.({
      ctx,
      props: { adAccountId: "act_9", adIds: ["ad_1", "ad_2"] },
    } as never)

    expect(requests.map((r) => r.pathname)).toEqual([
      `/${EXPECTED_VERSION}/act_9/ads`,
    ])
    const adsSearch = new URLSearchParams(requests[0]?.search)
    expect(adsSearch.get("ids")).toBeNull()
    expect(JSON.parse(adsSearch.get("filtering") ?? "[]")).toEqual([
      { field: "id", operator: "IN", value: ["ad_1", "ad_2"] },
    ])
  })
})
