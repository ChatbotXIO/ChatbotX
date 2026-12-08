// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("nuqs", () => ({
  parseAsStringEnum: () => ({ withDefault: () => ({}) }),
  useQueryState: () => ["autoSend", vi.fn()],
}))
vi.mock("@/features/conversions/components/auto-send-section", () => ({
  AutoSendSection: () => null,
}))
vi.mock(
  "@/features/conversions/components/conversion-settings-section",
  () => ({
    ConversionSettingsSection: () => null,
  }),
)
vi.mock("@/features/conversions/components/imports-section", () => ({
  ImportsSection: () => null,
}))
vi.mock("@/features/conversions/components/other-sources-section", () => ({
  OtherSourcesSection: () => null,
}))

const { SourcesView } = await import(
  "@/features/conversions/components/sources-view"
)

describe("the Sources section switcher", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("keeps its sections on one line and scrolls sideways on a narrow screen", () => {
    act(() => root.render(<SourcesView />))

    const group = container.querySelector(
      '[aria-label="conversions.tabs.sources"]',
    )
    expect(group?.className).toContain("flex-nowrap")
    expect(group?.className).not.toContain("flex-wrap")
    expect(group?.parentElement?.className).toContain("overflow-x-auto")
  })
})
