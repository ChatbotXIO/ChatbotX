// @vitest-environment jsdom

import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const { ConnectExplanation } = await import(
  "@/features/conversions/components/connect-explanation"
)

describe("ConnectExplanation", () => {
  const container = document.createElement("div")
  const root = createRoot(container)
  afterEach(() => act(() => root.render(null)))

  const render = (channel?: "messenger" | "instagram" | "whatsapp" | null) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    act(() => root.render(<ConnectExplanation channel={channel} />))
    return container.textContent
  }

  test("says what connecting does, then the Facebook confirmation for Messenger and Instagram", () => {
    for (const channel of ["messenger", "instagram"] as const) {
      expect(render(channel)).toBe(
        "conversions.connect.what conversions.connect.confirmationFacebook",
      )
    }
  })

  test("names the WhatsApp popup for WhatsApp", () => {
    expect(render("whatsapp")).toContain(
      "conversions.connect.confirmationWhatsapp",
    )
  })

  test("a list that mixes channels names both confirmations", () => {
    expect(render()).toContain("conversions.connect.confirmationAny")
  })
})
