import { describe, expect, it } from "vitest"
import {
  probeTiktokQrBrowser,
  snapshotTiktokQrPage,
  summarizeTiktokPassportResponse,
} from "../src/runtime/qr-diagnostics"

describe("summarizeTiktokPassportResponse", () => {
  it("keeps the path, code, description and field names, never the values", () => {
    expect(
      summarizeTiktokPassportResponse(
        "https://www.tiktok.com/passport/aaas/authenticate/?aid=1459&device_id=123",
        {
          message: "error",
          data: {
            error_code: 7,
            description: "Maximum number of attempts reached. Try again later.",
            verify_ticket: "secret-ticket",
          },
        },
      ),
    ).toEqual({
      path: "/passport/aaas/authenticate/",
      message: "error",
      errorCode: 7,
      description: "Maximum number of attempts reached. Try again later.",
      dataKeys: ["error_code", "description", "verify_ticket"],
    })
  })

  it("reads a top-level error code and says what an empty answer was", () => {
    expect(
      summarizeTiktokPassportResponse("/passport/x?ticket=secret#y", {
        error_code: 1105,
      }),
    ).toEqual({
      path: "/passport/x",
      message: undefined,
      errorCode: 1105,
      description: undefined,
      dataKeys: undefined,
    })
    expect(
      summarizeTiktokPassportResponse(
        "https://www.tiktok.com/passport/x",
        null,
      ),
    ).toEqual({ path: "/passport/x", body: "empty" })
  })
})

describe("probeTiktokQrBrowser", () => {
  it("returns what the page reports", async () => {
    await expect(
      probeTiktokQrBrowser({
        evaluate: () =>
          Promise.resolve({ userAgent: "Chrome", webdriver: false }),
      }),
    ).resolves.toEqual({ userAgent: "Chrome", webdriver: false })
  })

  it("gives null when the page fails or answers nothing", async () => {
    await expect(
      probeTiktokQrBrowser({
        evaluate: () => Promise.reject(new Error("gone")),
      }),
    ).resolves.toBeNull()
    await expect(
      probeTiktokQrBrowser({ evaluate: () => Promise.resolve(undefined) }),
    ).resolves.toBeNull()
  })
})

describe("snapshotTiktokQrPage", () => {
  it("returns what the page shows, or null when it does not answer", async () => {
    await expect(
      snapshotTiktokQrPage({
        evaluate: () => Promise.resolve({ title: "Log in | TikTok" }),
      }),
    ).resolves.toEqual({ title: "Log in | TikTok" })
    await expect(
      snapshotTiktokQrPage({
        evaluate: () => Promise.reject(new Error("gone")),
      }),
    ).resolves.toBeNull()
  })
})
