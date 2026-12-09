// @vitest-environment jsdom

import type { ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@chatbotx.io/ui/components/ui/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>
  return {
    Dialog: Pass,
    DialogContent: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
    DialogTrigger: () => null,
  }
})

const { AddInstagramDialog } = await import(
  "@/features/integration-instagram/components/add-instagram-dialog"
)
const { InstagramUnifiedLoginProvider } = await import(
  "@/features/integration-instagram/components/instagram-login-mode"
)

describe("AddInstagramDialog login option", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (node: ReactNode) => {
    act(() => root.render(node))
    return container.textContent ?? ""
  }

  test("a Unified Login credential offers Meta's business login", () => {
    const text = render(
      <AddInstagramDialog open unifiedLogin workspaceId="workspace-1" />,
    )

    expect(text).toContain("fields.instagram.metaBusinessLoginTitle")
    expect(text).toContain("fields.instagram.metaBusinessLoginDescription")
    expect(text).toContain("fields.instagram.metaBusinessLoginRequirement")
    expect(text).not.toContain("fields.instagram.loginTitle")
    expect(text).toContain("fields.instagram.facebookLoginTitle")
  })

  test("a direct Instagram Login credential keeps Login with Instagram", () => {
    const text = render(
      <AddInstagramDialog
        open
        unifiedLogin={false}
        workspaceId="workspace-1"
      />,
    )

    expect(text).toContain("fields.instagram.loginTitle")
    expect(text).not.toContain("fields.instagram.metaBusinessLoginTitle")
    expect(text).not.toContain("fields.instagram.metaBusinessLoginRequirement")
  })

  test("without the prop the page's provider decides", () => {
    const text = render(
      <InstagramUnifiedLoginProvider unifiedLogin>
        <AddInstagramDialog open workspaceId="workspace-1" />
      </InstagramUnifiedLoginProvider>,
    )

    expect(text).toContain("fields.instagram.metaBusinessLoginTitle")
  })

  test("without the prop or a provider it keeps Login with Instagram", () => {
    const text = render(<AddInstagramDialog open workspaceId="workspace-1" />)

    expect(text).toContain("fields.instagram.loginTitle")
  })

  test("both options still link to their connect flows", () => {
    render(<AddInstagramDialog open unifiedLogin workspaceId="workspace-1" />)
    const hrefs = Array.from(container.querySelectorAll("a")).map((link) =>
      link.getAttribute("href"),
    )

    expect(hrefs).toEqual([
      "/channels/create?channel=instagram-direct&workspaceId=workspace-1",
      "/channels/create?channel=instagram-facebook&workspaceId=workspace-1",
    ])
  })
})
