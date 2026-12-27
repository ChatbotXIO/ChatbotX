// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import type React from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from "vitest"
import messages from "../../../../../messages/en.json"

const translations: Record<string, string> = {
  "fields.language.label": "Language",
  "fields.theme.label": "Theme",
  "actions.admin": "Admin",
  "actions.manage": "Manage",
  "actions.billing": "Billing",
  "actions.redeem": "Redeem",
  "actions.upgradePlan": "Upgrade plan",
  "actions.updatePayment": "Update payment",
  "billing.plan.free": "Free",
  "billing.plan.currentLabel": "Current plan",
}

function translate(key: string, values?: { plan?: string }): string {
  if (key === "billing.plan.label") {
    return `Plan: ${values?.plan ?? ""}`
  }
  return translations[key] ?? key
}

// A next/link would carry a marker, so a portal link must be a plain anchor.
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string
    children?: React.ReactNode
  }) => (
    <a data-next-link="" href={href} {...props}>
      {children}
    </a>
  ),
}))

vi.mock("next-intl/server", () => ({
  getTranslations: async () => translate,
}))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    aiCreditUsageAPI: {
      getBalance: {
        queryOptions: () => ({
          queryKey: ["ai-credit-balance"],
          queryFn: async () => ({ limit: "100", used: "25", remaining: "75" }),
          initialData: { limit: "100", used: "25", remaining: "75" },
        }),
      },
    },
  },
}))

vi.mock("@/features/tenant/utils", () => ({
  getTenantSettings: async () => ({ storageUrl: "https://cdn.example.test" }),
}))

const isCloud: Mock<() => boolean> = vi.fn(() => false)
vi.mock("@chatbotx.io/business", () => ({
  isBillingEnabled: async () => isCloud(),
}))
vi.mock("@/env", () => ({
  isCloud: () => isCloud(),
}))

vi.mock("@/features/auth/sign-out", () => ({
  SignOut: () => <button type="button">Sign out</button>,
}))

// Severs the server-action import chain (refresh action → @/lib/safe-action →
// @chatbotx.io/business → database/client), which otherwise touches a
// server-only env var at import time and crashes the whole file before any
// test body runs.
vi.mock("../refresh-all-channel-tokens-button", () => ({
  RefreshAllChannelTokensButton: () => null,
}))

vi.mock("@/components/lang-selector", () => ({
  LangSelector: () => <div data-testid="lang-selector" />,
}))

vi.mock("@/components/theme-switcher", () => ({
  ThemeSwitcher: () => <div data-testid="theme-switcher" />,
}))

vi.mock("@/enterprise/features/billing/upgrade-plan-dialog", () => ({
  UpgradePlanButton: ({ children }: { children?: React.ReactNode }) => (
    <button type="button">{children}</button>
  ),
}))

// Hoisted so the heavy first import of the component graph happens during
// collection, not inside the first test's timeout budget under parallel load.
const { AccountRail } = await import("../account-rail")

const BASE_USER = { name: "Jane Doe", email: "jane@example.test", image: null }

describe("account rail", () => {
  let container: HTMLDivElement
  let root: Root
  let queryClient: QueryClient

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    isCloud.mockReset()
    isCloud.mockReturnValue(false)
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    queryClient.clear()
    container.remove()
  })

  async function render(
    props: Partial<{
      isSuperAdmin: boolean
      canAccessManage: boolean
      isPlatformContext: boolean
      cloud: boolean
      showAiCredit: boolean
      planName: string | null
      planStatus: string | null
    }> = {},
  ) {
    isCloud.mockReturnValue(props.cloud ?? false)
    const element = await AccountRail({
      billing: props.cloud ?? false,
      showAiCredit: props.showAiCredit,
      user: BASE_USER,
      isSuperAdmin: props.isSuperAdmin,
      canAccessManage: props.canAccessManage,
      isPlatformContext: props.isPlatformContext,
      planName: props.planName,
      planStatus: props.planStatus,
    })
    await act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NextIntlClientProvider
            locale="en"
            messages={messages}
            timeZone="UTC"
          >
            {element}
          </NextIntlClientProvider>
        </QueryClientProvider>,
      )
    })
  }

  function findLink(href: string) {
    return Array.from(container.querySelectorAll("a")).find(
      (a) => a.getAttribute("href") === href,
    )
  }

  function planNameText() {
    return container.textContent ?? ""
  }

  it("hides the billing link on community edition", async () => {
    await render({ cloud: false })
    expect(findLink("/portal/billing")).toBeUndefined()
  })

  it("renders the billing link on cloud edition", async () => {
    await render({ cloud: true })
    expect(findLink("/portal/billing")?.textContent).toContain("Billing")
  })

  it("links the compact credit balance when billing and the tenant provider are enabled", async () => {
    await render({ cloud: true, showAiCredit: true })
    const link = findLink("/?tab=ai-credit")
    expect(link?.textContent).toContain("AI Credit")
    expect(link?.textContent).toContain("25 / 100")
  })

  it("hides the credit report shortcut when billing is disabled", async () => {
    await render({ cloud: false, showAiCredit: true })
    expect(findLink("/?tab=ai-credit")).toBeUndefined()
  })

  it("hides credit usage without mounting its query when the provider is inactive", async () => {
    await render({ cloud: true, showAiCredit: false })
    expect(findLink("/?tab=ai-credit")).toBeUndefined()
    expect(queryClient.getQueryCache().findAll()).toHaveLength(0)
    expect(findLink("/portal/billing")).toBeDefined()
  })

  it("puts a payment link next to the past-due message", async () => {
    await render({ cloud: true, planStatus: "past_due" })

    const message = Array.from(container.querySelectorAll("p")).find((p) =>
      p.textContent?.includes("billing.pastDue.message"),
    )
    const link = message?.querySelector('a[href="/portal/billing"]')
    expect(link?.textContent).toBe("Update payment")
    expect(link?.hasAttribute("data-next-link")).toBe(false)
  })

  it("shows no payment link while the plan is active", async () => {
    await render({ cloud: true, planStatus: "active" })

    expect(container.textContent).not.toContain("Update payment")
  })

  it("renders the redeem link in platform context on cloud edition", async () => {
    await render({ cloud: true, isPlatformContext: true })
    expect(findLink("/portal/redeem")?.textContent).toContain("Redeem")
  })

  it("hides the redeem link outside platform context", async () => {
    await render({ cloud: true, isPlatformContext: false })
    expect(findLink("/portal/redeem")).toBeUndefined()
  })

  it("hides the redeem link on community edition even in platform context", async () => {
    await render({ cloud: false, isPlatformContext: true })
    expect(findLink("/portal/redeem")).toBeUndefined()
  })

  it("renders admin but hides manage on community edition", async () => {
    await render({ canAccessManage: true, cloud: false, isSuperAdmin: true })
    expect(findLink("/admin")?.textContent).toContain("Admin")
    expect(findLink("/manage")).toBeUndefined()
  })

  it("renders manage for a credentials-only user on cloud edition", async () => {
    await render({ canAccessManage: true, cloud: true })
    expect(findLink("/manage")?.textContent).toContain("Manage")
  })

  it("renders admin for a credentials-only super admin on cloud edition", async () => {
    await render({
      canAccessManage: true,
      cloud: true,
      isSuperAdmin: true,
    })

    expect(findLink("/admin")?.textContent).toContain("Admin")
  })

  it("hides manage on cloud edition without credential access", async () => {
    await render({ cloud: true })
    expect(findLink("/manage")).toBeUndefined()
  })

  it("still renders the menu block on community edition", async () => {
    await render({ isSuperAdmin: true, cloud: false })

    expect(findLink("/admin")?.textContent).toContain("Admin")
    expect(findLink("/portal/billing")).toBeUndefined()
  })

  it("omits the menu block on community edition without admin", async () => {
    await render({ cloud: false })
    expect(container.querySelector("#account-rail-menu")).toBeNull()
  })

  it("renders the admin/manage block with a divider when admin renders", async () => {
    await render({ isSuperAdmin: true, cloud: false })

    const menu = container.querySelector("#account-rail-menu")
    expect(menu?.classList.contains("border-t")).toBe(true)
  })

  it.each([
    false,
    true,
  ])("renders language and theme controls (cloud=%s)", async (cloud) => {
    await render({ cloud })

    expect(container.textContent).toContain("Language")
    expect(container.textContent).toContain("Theme")
    expect(
      container.querySelector('[data-testid="lang-selector"]'),
    ).not.toBeNull()
    expect(
      container.querySelector('[data-testid="theme-switcher"]'),
    ).not.toBeNull()
  })

  it("groups admin, manage, billing and redeem in one menu block on cloud", async () => {
    await render({
      canAccessManage: true,
      cloud: true,
      isPlatformContext: true,
      isSuperAdmin: true,
    })

    const menu = container.querySelector("#account-rail-menu")
    for (const href of [
      "/admin",
      "/manage",
      "/portal/billing",
      "/portal/redeem",
    ]) {
      expect(menu?.querySelector(`a[href="${href}"]`)).not.toBeNull()
    }
  })

  it("renders exactly one mt-auto element", async () => {
    await render()

    const mtAutoCount = Array.from(container.querySelectorAll("*")).filter(
      (el) => el.classList.contains("mt-auto"),
    ).length
    expect(mtAutoCount).toBe(1)
  })

  it("renders the current plan label and name on cloud edition", async () => {
    await render({ cloud: true, planName: "Pro" })

    const text = planNameText()
    expect(text).toContain("Current plan")
    expect(text).toContain("Pro")
  })

  it("falls back to the free plan label when no plan name is set", async () => {
    await render({ cloud: true, planName: null })

    const text = planNameText()
    expect(text).toContain("Current plan")
    expect(text).toContain("Free")
  })

  it("links the profile summary to account settings without an edit button", async () => {
    await render()

    expect(findLink("/account")?.textContent).toContain("Jane Doe")
    expect(
      container.querySelector('button[aria-label="actions.edit"]'),
    ).toBeNull()
  })
})
