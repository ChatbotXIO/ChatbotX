// @vitest-environment jsdom

import type { WorkspaceMemberPermissions } from "@chatbotx.io/database/partials"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { buildAutomationMenu } from "@/features/automation/lib/automation-menu"
import { TOOLS_CONFIG, ToolsList } from "@/features/tools/tools-list"

const navigation = vi.hoisted(() => ({
  push: vi.fn(),
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navigation.push }),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

vi.mock("@/hooks/routing", () => ({
  useWorkspaceId: () => "ws1",
}))

/**
 * The `permissions` jsonb column defaults to `{}` at runtime even though
 * `WorkspaceMemberPermissions` declares every flag required — mirrors the
 * cast used in `tools-list-config.test.ts` so these render tests exercise
 * the same partial-object runtime shape without weakening type safety.
 */
const permissions = (
  value: Partial<WorkspaceMemberPermissions>,
): WorkspaceMemberPermissions => value as WorkspaceMemberPermissions

const fullPermissions: WorkspaceMemberPermissions = {
  superAdmin: true,
  analytics: true,
  flows: true,
  contacts: true,
  onlyAssignedContacts: true,
  emailAndPhone: true,
  broadcast: true,
  ecommerce: true,
  triggers: true,
  webhooks: true,
  conversions: true,
  ads: true,
}

describe("ToolsList — permission gating for the click-to-message-ads card", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    navigation.push.mockClear()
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

  test("renders the click-to-message-ads card when the member holds ads", () => {
    act(() => {
      root.render(<ToolsList permissions={fullPermissions} />)
    })

    expect(container.textContent).toContain("clickToMessageAds.title")
  })

  test("hides the click-to-message-ads card without ads or superAdmin, while an ungated card still renders", () => {
    act(() => {
      root.render(
        <ToolsList
          permissions={{ ...fullPermissions, superAdmin: false, ads: false }}
        />,
      )
    })

    expect(container.textContent).not.toContain("clickToMessageAds.title")
    expect(container.textContent).toContain("instagramStoryAutomation.title")
  })

  test("shows the click-to-message-ads card to an ads member who is not a super admin", () => {
    act(() => {
      root.render(
        <ToolsList
          permissions={{ ...fullPermissions, superAdmin: false, ads: true }}
        />,
      )
    })

    expect(container.textContent).toContain("clickToMessageAds.title")
  })

  test("shows the lead ads card to every member, as before the Ads section", () => {
    const render = (value: Partial<WorkspaceMemberPermissions>) => {
      act(() => {
        root.render(<ToolsList permissions={permissions(value)} />)
      })
      return container.textContent
    }

    expect(render({ broadcast: true })).toContain(
      "facebookLeadAdsAutomation.title",
    )
    expect(render({})).toContain("facebookLeadAdsAutomation.title")
  })

  test("hides the click-to-message-ads card (fail-closed) when permissions is an empty partial object", () => {
    act(() => {
      root.render(<ToolsList permissions={permissions({})} />)
    })

    expect(container.textContent).not.toContain("clickToMessageAds.title")
    expect(container.textContent).toContain("instagramStoryAutomation.title")
  })

  test.each([
    ["ads.meta", ["ads.meta"]],
    ["ads", ["ads"]],
  ] as const)("hides the Meta ads cards, whose pages 404, when the tenant hides %s", (_label, hidden) => {
    act(() => {
      root.render(
        <ToolsList
          hiddenFeatures={new Set(hidden)}
          permissions={fullPermissions}
        />,
      )
    })

    expect(container.textContent).not.toContain("clickToMessageAds.title")
    expect(container.textContent).not.toContain(
      "facebookLeadAdsAutomation.title",
    )
    expect(container.textContent).toContain("instagramStoryAutomation.title")
  })

  test("keeps the Meta ads cards when the tenant hides only ads.google or nothing", () => {
    for (const hidden of [
      new Set<"ads.google">(["ads.google"]),
      new Set<never>(),
    ]) {
      act(() => {
        root.render(
          <ToolsList hiddenFeatures={hidden} permissions={fullPermissions} />,
        )
      })

      expect(container.textContent).toContain("clickToMessageAds.title")
      expect(container.textContent).toContain("facebookLeadAdsAutomation.title")
    }
  })

  test("clicking the click-to-message-ads card pushes the tool's workspace path", () => {
    act(() => {
      root.render(<ToolsList permissions={fullPermissions} />)
    })

    const card = container.querySelector<HTMLElement>(
      '[aria-label="clickToMessageAds.title"]',
    )
    if (!card) {
      throw new Error("click-to-message-ads card not rendered")
    }

    act(() => {
      card.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(navigation.push).toHaveBeenCalledWith(
      "/space/ws1/ads/click-to-message",
    )
  })
})

describe("ToolsList — Beta badge", () => {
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

  const cardFor = (label: string) => {
    const card = container.querySelector<HTMLElement>(`[aria-label="${label}"]`)
    if (!card) {
      throw new Error(`${label} card not rendered`)
    }
    return card
  }

  // The badge is opt-in per card, so a card without the flag must not inherit
  // it — otherwise every tool would silently read as Beta.
  test("leaves cards without the flag unbadged", () => {
    act(() => {
      root.render(<ToolsList permissions={fullPermissions} />)
    })

    expect(cardFor("instagramStoryAutomation.title").textContent).not.toContain(
      "tools.beta",
    )
  })
})

describe("ToolsList — comment automation selection", () => {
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

  test("leaves the comment automation cards to the Comments tabs", () => {
    act(() => {
      root.render(<ToolsList permissions={fullPermissions} />)
    })

    const titles = Array.from(
      container.querySelectorAll("h3"),
      (title) => title.textContent,
    )
    expect(titles).toContain("instagramStoryAutomation.title")
    for (const channel of ["facebook", "instagram", "threads", "tiktok"]) {
      expect(titles).not.toContain(`${channel}CommentAutomation.title`)
    }
  })

  test("marks exactly the entries that lead to the Comments channel tabs", () => {
    const comments = buildAutomationMenu({
      workspaceId: "ws1",
      permissions: fullPermissions,
      pathname: "/space/ws1/fb-comments",
    }).activeItem
    const destinations = TOOLS_CONFIG.filter(
      (config) => "channelLabelKey" in config,
    ).map((config) => config.getLink("ws1").split("/")[3])

    expect(destinations).toEqual(comments?.routes)
  })
})
