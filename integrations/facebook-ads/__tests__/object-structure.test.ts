import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, test } from "vitest"
import {
  copyObject,
  deleteObject,
  META_COPY_NAME_SUFFIX,
} from "../src/apis/object-structure"
import { DEFAULT_API_VERSION } from "../src/constants"
import { FacebookAdsException } from "../src/exception"

const BASE = "https://graph.facebook.com"
const ACCESS_TOKEN = "ADS_TOKEN"

describe("deleteObject", () => {
  test("sends one DELETE of the object and reads Meta's success", async () => {
    const calls: string[] = []
    server.use(
      http.delete(`${BASE}/${DEFAULT_API_VERSION}/120001`, ({ request }) => {
        calls.push(new URL(request.url).searchParams.get("access_token") ?? "")
        return HttpResponse.json({ success: true })
      }),
    )

    const answer = await deleteObject({
      accessToken: ACCESS_TOKEN,
      objectId: "120001",
    })

    expect(answer).toEqual({ isSuccess: true })
    expect(calls).toEqual([ACCESS_TOKEN])
  })

  test("an answer without success true is not a success", async () => {
    server.use(
      http.delete(`${BASE}/${DEFAULT_API_VERSION}/120001`, () =>
        HttpResponse.json({ success: false }),
      ),
    )

    await expect(
      deleteObject({ accessToken: ACCESS_TOKEN, objectId: "120001" }),
    ).resolves.toEqual({ isSuccess: false })
  })

  test("a server error is sent once and surfaces as a Meta exception (never retried)", async () => {
    let attempts = 0
    server.use(
      http.delete(`${BASE}/${DEFAULT_API_VERSION}/120001`, () => {
        attempts += 1
        return HttpResponse.json(
          { error: { message: "boom" } },
          { status: 500 },
        )
      }),
    )

    await expect(
      deleteObject({ accessToken: ACCESS_TOKEN, objectId: "120001" }),
    ).rejects.toBeInstanceOf(FacebookAdsException)
    expect(attempts).toBe(1)
  })
})

describe("an answer that cannot be read", () => {
  test("a delete whose success body is not JSON is not a refusal and not a success", async () => {
    server.use(
      http.delete(`${BASE}/${DEFAULT_API_VERSION}/120001`, () =>
        HttpResponse.text("{not json", { status: 200 }),
      ),
    )

    await expect(
      deleteObject({ accessToken: ACCESS_TOKEN, objectId: "120001" }),
    ).resolves.toEqual({ isSuccess: false })
  })

  test("a copy whose success body is not JSON has no id and is not a refusal", async () => {
    server.use(
      http.post(`${BASE}/${DEFAULT_API_VERSION}/120001/copies`, () =>
        HttpResponse.text("", { status: 200 }),
      ),
    )

    await expect(
      copyObject({
        accessToken: ACCESS_TOKEN,
        objectId: "120001",
        level: "adSet",
        deepCopy: false,
      }),
    ).resolves.toEqual({ copiedId: null })
  })
})

describe("copyObject", () => {
  test.each([
    ["campaign", "copied_campaign_id", true],
    ["adSet", "copied_adset_id", true],
    ["ad", "copied_ad_id", false],
  ] as const)("a %s copy is PAUSED, suffixed and returns the copy's id", async (level, field, hasDeepCopy) => {
    let body: Record<string, unknown> = {}
    server.use(
      http.post(
        `${BASE}/${DEFAULT_API_VERSION}/120001/copies`,
        async ({ request }) => {
          body = (await request.json()) as Record<string, unknown>
          return HttpResponse.json({ [field]: "999" })
        },
      ),
    )

    const answer = await copyObject({
      accessToken: ACCESS_TOKEN,
      objectId: "120001",
      level,
      deepCopy: true,
    })

    expect(answer).toEqual({ copiedId: "999" })
    // Never ACTIVE or inherited: a copy cannot start spending on its own.
    expect(body.status_option).toBe("PAUSED")
    expect(body.rename_options).toEqual({
      rename_strategy: "ONLY_TOP_LEVEL_RENAME",
      rename_suffix: META_COPY_NAME_SUFFIX,
    })
    expect("deep_copy" in body).toBe(hasDeepCopy)
  })

  test("an answer without an id is a null id, not an error", async () => {
    server.use(
      http.post(`${BASE}/${DEFAULT_API_VERSION}/120001/copies`, () =>
        HttpResponse.json({}),
      ),
    )

    await expect(
      copyObject({
        accessToken: ACCESS_TOKEN,
        objectId: "120001",
        level: "campaign",
        deepCopy: false,
      }),
    ).resolves.toEqual({ copiedId: null })
  })
})
