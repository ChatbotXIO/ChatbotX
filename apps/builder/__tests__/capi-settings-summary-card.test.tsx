// @vitest-environment jsdom

import {
  type DestinationSetup,
  reasonClassification,
} from "@chatbotx.io/business/conversions/setup-vocabulary"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { CapiSettingsSummaryCard } from "@/features/meta-conversions/components/capi-settings-summary-card"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))

const setup = (reasonCode: keyof typeof reasonClassification | null) =>
  ({
    classification: reasonCode ? reasonClassification[reasonCode] : "ready",
    stage: null,
    steps: [
      {
        key: "connect",
        status: reasonCode ? "actionNeeded" : "done",
        required: true,
        reasonCode,
        fixAction: null,
        detail: {},
        checkedAt: null,
      },
    ],
  }) as DestinationSetup

describe("CapiSettingsSummaryCard", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (
    props: Partial<Parameters<typeof CapiSettingsSummaryCard>[0]> = {},
  ) =>
    act(() => {
      root.render(
        <CapiSettingsSummaryCard
          canOpenConversions
          destinationKey="meta:messenger:70"
          fallbackStatus="ready"
          setup={null}
          {...props}
        />,
      )
    })

  test("says one line of state from the server-derived setup and links to that destination in Conversions", () => {
    render({
      setup: setup("testModeOn"),
    })

    expect(container.textContent).toContain("conversions.outcome.testModeOn")
    const link = container.querySelector("a")
    expect(link?.getAttribute("href")).toBe(
      "/space/ws-1/conversions/destinations?destination=meta%3Amessenger%3A70",
    )
    expect(link?.textContent).toBe("metaConversions.summary.manage")
  })

  test("has no actions of its own: nothing to keep in sync with the editor", () => {
    render()

    expect(container.querySelectorAll("button")).toHaveLength(0)
    expect(container.querySelectorAll("a")).toHaveLength(1)
  })

  test("without a setup state it falls back to the stored connection", () => {
    render({ fallbackStatus: "reconnect", setup: null })

    expect(container.textContent).toContain("metaConversions.status.reconnect")
  })

  test("without a destination it opens the plain Destinations list", () => {
    render({ destinationKey: null })

    expect(container.querySelector("a")?.getAttribute("href")).toBe(
      "/space/ws-1/conversions/destinations",
    )
  })

  test("a member without Conversions access gets a disabled button and the reason", () => {
    render({ canOpenConversions: false })

    expect(container.querySelector("a")).toBeNull()
    expect(container.querySelector("button")?.disabled).toBe(true)
    expect(container.textContent).toContain("metaConversions.summary.noAccess")
    // The state line still reads, from the stored connection.
    expect(container.textContent).toContain("metaConversions.status.ready")
  })

  test("shows what the page adds under the line, e.g. why an account has no Conversions API", () => {
    render({
      fallbackStatus: "unsupported",
      children: <p>explanation</p>,
    })

    expect(container.textContent).toContain(
      "metaConversions.status.unsupported",
    )
    expect(container.textContent).toContain("explanation")
  })
})
