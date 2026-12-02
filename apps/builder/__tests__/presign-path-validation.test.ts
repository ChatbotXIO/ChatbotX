// @vitest-environment node
import { describe, expect, test } from "vitest"
import { presignImportUploadRequest } from "@/features/import/schema/presign"
import { getUploadHandler } from "@/lib/upload/handlers"

const base = {
  fileName: "logo.png",
  mimeType: "image/png",
  subType: "generic",
  type: "generic",
  workspaceId: "1",
} as const

const rejected = [
  "workspaces/1/../../public/x",
  "workspaces/1/%2e%2e/%2e%2e/other/x",
  "workspaces/1/%2E%2e/%2E%2E/other/x",
  "workspaces/1/%2e./.%2e/other/x",
  "workspaces/1/.%2e/other/x",
  "workspaces/1/a%2fb",
  "workspaces/1/files/100%.png",
  "workspaces/1/a%5Cb",
  "/workspaces/1/x",
]

describe("generic upload path validation", () => {
  test.each(rejected)("schema and handler both reject %s", (path) => {
    expect(
      presignImportUploadRequest.safeParse({ ...base, path }).success,
    ).toBe(false)
    // The handler is the defense in depth that guards a schema bypass.
    expect(getUploadHandler("generic")({ ...base, path })).toMatchObject({
      ok: false,
      status: 400,
    })
  })

  test.each(["workspaces/1/my file.png"])("accepts %s", (path) => {
    expect(
      presignImportUploadRequest.safeParse({ ...base, path }).success,
    ).toBe(true)
    expect(getUploadHandler("generic")({ ...base, path })).toEqual({
      ok: true,
      path,
    })
  })

  test("ads creative handler rejects an encoded traversal", () => {
    const path = "public/space/1/ads-campaign/creatives/%2e%2e/%2e%2e/x"

    expect(
      getUploadHandler("adsCampaignCreative")({
        workspaceId: "1",
        fileName: "a.png",
        mimeType: "image/png",
        subType: "adsCampaignCreative",
        path,
      }),
    ).toMatchObject({ ok: false })
  })
})
