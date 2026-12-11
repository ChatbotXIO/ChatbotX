// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const h = vi.hoisted(() => ({
  execute: vi.fn(),
  refresh: vi.fn(),
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: h.refresh }),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: h.execute, isPending: false }),
}))
vi.mock("../src/features/integration-elevenlabs/actions/update.action", () => ({
  updateElevenLabsSettingsAction: { bind: () => undefined },
}))

const { ElevenLabsSettings } = await import(
  "../src/features/integration-elevenlabs/elevenlabs-settings"
)

let container: HTMLDivElement
let root: Root

const render = async (model: "eleven_flash_v2_5" | "eleven_v3") => {
  await act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ElevenLabsSettings
          integration={{
            connected: true,
            model,
            models: ["eleven_flash_v2_5", "eleven_v3"],
          }}
        />
      </NextIntlClientProvider>,
    )
  })
}
const button = (text: string) =>
  Array.from(document.body.querySelectorAll("button")).find(
    (element) => element.textContent?.trim() === text,
  ) as HTMLButtonElement

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ""
})

describe("ElevenLabsSettings", () => {
  test("offers the two models in plain words, the saved one pressed, and Save waits for a change", async () => {
    await render("eleven_flash_v2_5")

    expect(button("Fast, low cost").getAttribute("aria-pressed")).toBe("true")
    expect(button("More natural").getAttribute("aria-pressed")).toBe("false")
    expect(button("Save").disabled).toBe(true)
    expect(document.body.textContent).not.toContain("eleven_")
  })

  test("choosing the other model and pressing Save sends just that model", async () => {
    await render("eleven_flash_v2_5")

    await act(async () => button("More natural").click())
    expect(button("More natural").getAttribute("aria-pressed")).toBe("true")
    expect(button("Save").disabled).toBe(false)
    await act(async () => button("Save").click())

    expect(h.execute).toHaveBeenCalledWith({ model: "eleven_v3" })
  })
})
