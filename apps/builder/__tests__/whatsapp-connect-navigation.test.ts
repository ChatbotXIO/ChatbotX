import { afterEach, expect, test, vi } from "vitest"
import {
  navigateWhatsappConnect,
  navigateWhatsappIntegration,
} from "@/features/integration-whatsapp/libs/navigate-connect"

afterEach(() => vi.unstubAllGlobals())

test.each([
  false,
  true,
])("navigates the current tab with existing=%s", (existing) => {
  const assign = vi.fn()
  const open = vi.fn()
  vi.stubGlobal("window", { location: { assign }, open })
  navigateWhatsappConnect("123", existing)
  expect(assign).toHaveBeenCalledWith(
    `/channels/create/whatsapp/start?connectExisting=${existing ? "1" : "0"}&workspaceId=123`,
  )
  expect(open).not.toHaveBeenCalled()
})

test("connect carries its page query so a failed start keeps a template flow", () => {
  const assign = vi.fn()
  vi.stubGlobal("window", {
    location: { assign, search: "?channel=whatsapp&fromTemplate=1" },
  })
  navigateWhatsappConnect(undefined, false)
  const url = new URL(assign.mock.lastCall?.[0] ?? "", "https://app.test")
  expect(url.searchParams.get("returnQuery")).toBe(
    "channel=whatsapp&fromTemplate=1",
  )
})

test("CAPI carries its return page query as one parameter, never overriding its own target", () => {
  const assign = vi.fn()
  vi.stubGlobal("window", { location: { assign } })
  navigateWhatsappIntegration(
    "capi",
    "123",
    "456",
    "destination=meta%3Awhatsapp%3A9&integrationId=999",
  )
  const url = new URL(assign.mock.lastCall?.[0] ?? "", "https://app.test")
  expect(Object.fromEntries(url.searchParams)).toEqual({
    workspaceId: "123",
    purpose: "capi",
    integrationId: "456",
    returnQuery: "destination=meta%3Awhatsapp%3A9&integrationId=999",
  })
})

test.each([
  "reconnect",
  "capi",
] as const)("navigates %s in the current tab", (purpose) => {
  const assign = vi.fn()
  const open = vi.fn()
  vi.stubGlobal("window", { location: { assign }, open })
  navigateWhatsappIntegration(purpose, "123", "456")
  expect(assign).toHaveBeenCalledWith(
    `/channels/create/whatsapp/start?workspaceId=123&purpose=${purpose}&integrationId=456`,
  )
  expect(open).not.toHaveBeenCalled()
})
