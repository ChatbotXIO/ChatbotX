import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, test } from "vitest"
import { listGrantedPermissions } from "../src/apis/auth"
import { DEFAULT_API_VERSION } from "../src/constants"
import { FacebookAdsException } from "../src/exception"

const URL_ = `https://graph.facebook.com/${DEFAULT_API_VERSION}/me/permissions`

describe("listGrantedPermissions", () => {
  test("returns only the granted permissions", async () => {
    server.use(
      http.get(URL_, ({ request }) => {
        expect(new URL(request.url).searchParams.get("access_token")).toBe("T")
        return HttpResponse.json({
          data: [
            { permission: "ads_management", status: "granted" },
            { permission: "business_management", status: "declined" },
            { permission: "pages_show_list", status: "expired" },
          ],
        })
      }),
    )

    expect(await listGrantedPermissions("T")).toEqual(["ads_management"])
  })

  test("an empty list means nothing is granted", async () => {
    server.use(http.get(URL_, () => HttpResponse.json({ data: [] })))

    expect(await listGrantedPermissions("T")).toEqual([])
  })

  test("a malformed answer fails instead of reading as no permissions", async () => {
    server.use(http.get(URL_, () => HttpResponse.json({ nope: true })))

    await expect(listGrantedPermissions("T")).rejects.toBeInstanceOf(
      FacebookAdsException,
    )
  })
})
