// @vitest-environment node

import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"
import type { WebhooksTabKey } from "@/features/webhooks/webhooks-tabs"

const { mockCanManage, mockAppTab } = vi.hoisted(() => ({
  mockCanManage: vi.fn(),
  mockAppTab: vi.fn(),
}))

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceId: "ws-1" }),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

vi.mock(
  "@/features/workspaces/provider/workspace-settings-access-provider",
  () => ({ useCanManageWorkspaceSettings: mockCanManage }),
)

interface CapturedTab {
  href: string
  isActive: boolean
  label: string
}

vi.mock("@/components/app-tab", () => ({
  AppTab: (props: { tabs: CapturedTab[] }) => {
    mockAppTab(props.tabs)
    return null
  },
}))

const { WebhooksTabs } = await import("@/features/webhooks/webhooks-tabs")

const renderTabs = (
  active: WebhooksTabKey,
  canManage: boolean,
): CapturedTab[] | undefined => {
  mockCanManage.mockReturnValue(canManage)
  renderToStaticMarkup(createElement(WebhooksTabs, { active }))
  return mockAppTab.mock.calls.at(-1)?.[0] as CapturedTab[] | undefined
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("WebhooksTabs", () => {
  test.each([
    ["outbound", "webhooks.tabs.outbound"],
    ["inbound", "inboundWebhooks.title"],
  ] as const)("a manager sees both tabs with %s active", (active, label) => {
    const tabs = renderTabs(active, true)

    expect(tabs?.map((tab) => tab.href)).toEqual([
      "/space/ws-1/webhooks",
      "/space/ws-1/inbound-webhooks",
    ])
    expect(tabs?.filter((tab) => tab.isActive).map((tab) => tab.label)).toEqual(
      [label],
    )
  })

  test("a member who cannot manage the workspace gets no strip", () => {
    expect(renderTabs("outbound", false)).toBeUndefined()
  })
})
