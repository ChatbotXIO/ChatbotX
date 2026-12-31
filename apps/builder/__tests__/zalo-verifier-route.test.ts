// @vitest-environment node
import { NextRequest } from "next/server"
import { describe, expect, test } from "vitest"
import { GET } from "@/app/api/zalo-verifier/[verifier]/route"

const VERIFIER = "Ab3dE_fGh-1jKlMnOpQrStUvWxYz012345-_"

const requestVerifier = (verifier: string) =>
  GET(new NextRequest("https://builder.test/api/zalo-verifier/x"), {
    params: Promise.resolve({ verifier }),
  })

describe("Zalo domain verifier", () => {
  test("serves the verification meta tag for a Zalo code", async () => {
    const response = await requestVerifier(VERIFIER)

    expect(response.status).toBe(200)
    expect(response.headers.get("Content-Type")).toBe("text/html")
    await expect(response.text()).resolves.toContain(
      `<meta property="zalo-platform-site-verification" content="${VERIFIER}" />`,
    )
  })

  test.each([
    ["a quote", 'abc"def'],
    ["angle brackets", "<b>abc</b>"],
    ["an ampersand", "abc&quot;"],
    ["a trailing line break", `${VERIFIER}\n`],
    ["a space", "abc def"],
    ["non-ASCII letters", "mã-xác-thực"],
    ["more than 128 characters", "a".repeat(129)],
    ["no characters", ""],
  ])("returns an empty 404 for a code with %s", async (_case, verifier) => {
    const response = await requestVerifier(verifier)

    expect(response.status).toBe(404)
    await expect(response.text()).resolves.toBe("")
  })
})
