// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  set: vi.fn(),
  get: vi.fn(),
  origin: vi.fn(async () => "https://app.example.com"),
}))

vi.mock("server-only", () => ({}))
vi.mock("next/headers", () => ({
  cookies: async () => ({ set: mocks.set, get: mocks.get }),
}))
vi.mock("@/lib/domain", () => ({ getOriginFromHeader: mocks.origin }))

const {
  connectSessionBindingCookieName,
  readConnectSessionBindingSecret,
  setConnectSessionBindingCookie,
} = await import("../src/lib/connect-session-browser-binding")

describe("setConnectSessionBindingCookie", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.origin.mockResolvedValue("https://app.example.com")
  })

  test("sets one host-only, httpOnly, Lax cookie per session under /integrations for an hour", async () => {
    await setConnectSessionBindingCookie({ id: "42" }, "secret-1")

    expect(mocks.set).toHaveBeenCalledWith("cbx_cs_42", "secret-1", {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/integrations",
      maxAge: 3600,
    })
  })

  test("is not Secure on plain-http local dev, where the browser would drop it", async () => {
    mocks.origin.mockResolvedValue("http://localhost:3123")

    await setConnectSessionBindingCookie({ id: "42" }, "secret-1")

    expect(mocks.set).toHaveBeenCalledWith(
      "cbx_cs_42",
      "secret-1",
      expect.objectContaining({ secure: false }),
    )
  })

  test("sets nothing for an unbound session or a missing session", async () => {
    await setConnectSessionBindingCookie({ id: "42" }, null)
    await setConnectSessionBindingCookie(null, "secret-1")

    expect(mocks.set).not.toHaveBeenCalled()
  })

  test("two sessions use two cookie names", () => {
    expect(connectSessionBindingCookieName("1")).not.toBe(
      connectSessionBindingCookieName("2"),
    )
  })
})

describe("readConnectSessionBindingSecret", () => {
  test("reads only the cookie of the asked session", async () => {
    mocks.get.mockImplementation((name: string) =>
      name === "cbx_cs_42" ? { name, value: "secret-1" } : undefined,
    )

    await expect(readConnectSessionBindingSecret("42")).resolves.toBe(
      "secret-1",
    )
    await expect(readConnectSessionBindingSecret("43")).resolves.toBeUndefined()
  })
})
