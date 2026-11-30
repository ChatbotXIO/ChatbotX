// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

type CapturedTab = { label: string; href: string; isActive: boolean }

const mocks = vi.hoisted(() => ({ tabs: [] as CapturedTab[] }))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("next/navigation", () => ({
  usePathname: () => "/space/1/whatsapps/9/meta-business-agent",
}))
vi.mock("@/components/app-tab", () => ({
  AppTab: ({ tabs }: { tabs: CapturedTab[] }) => {
    mocks.tabs = tabs
    return null
  },
}))

const { WhatsappSettingTabs } = await import(
  "@/features/integration-whatsapp/components/whatsapp-setting-tabs"
)

describe("WhatsappSettingTabs", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    mocks.tabs = []
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("a member only sees the Meta Business Agent tab", () => {
    act(() => root.render(<WhatsappSettingTabs canManage={false} />))

    expect(mocks.tabs).toEqual([
      {
        label: "whatsapp.tabs.metaBusinessAgent",
        href: "/space/1/whatsapps/9/meta-business-agent",
        isActive: true,
      },
    ])
  })

  test("an admin sees every tab, the Meta Business Agent tab included", () => {
    act(() => root.render(<WhatsappSettingTabs canManage />))

    expect(mocks.tabs.map((tab) => tab.label)).toEqual([
      "whatsapp.tabs.usefulLinks",
      "whatsapp.tabs.settings",
      "whatsapp.tabs.calls",
      "whatsapp.tabs.messageTemplates",
      "whatsapp.tabs.flows",
      "whatsapp.tabs.ecommerce",
      "whatsapp.tabs.metaBusinessAgent",
      "whatsapp.tabs.conversionsApi",
      "whatsapp.tabs.accountHealths",
    ])
    expect(mocks.tabs.filter((tab) => tab.isActive)).toHaveLength(1)
  })
})
