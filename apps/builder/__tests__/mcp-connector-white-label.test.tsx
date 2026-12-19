// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useFormatter: () => ({ dateTime: () => "" }),
  useTranslations: (namespace?: string) => (key: string) =>
    namespace ? `${namespace}.${key}` : key,
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: vi.fn(), isPending: false }),
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock(
  "../src/features/mcp-oauth/actions/revoke-mcp-oauth-grant.action",
  () => ({ revokeMcpOAuthGrantAction: vi.fn() }),
)

vi.mock(
  "../src/features/mcp-oauth/actions/set-mcp-connector-deletes.action",
  () => ({ setMcpConnectorDeletesAction: vi.fn() }),
)

const { ManageMcpConnector } = await import(
  "../src/features/mcp-oauth/manage-mcp-connector"
)

const ANY_URL = /https?:\/\//
const BRAND = /chatbotx/i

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

describe("ManageMcpConnector", () => {
  test("a white-label host shows no connect URLs or platform brand", () => {
    act(() => {
      root.render(
        <ManageMcpConnector
          canChangeDeletes
          connect={null}
          deletesAllowed={false}
          grants={[]}
          workspaceId="w1"
        />,
      )
    })
    const html = container.innerHTML

    expect(html).toContain("chatbotxMcp.unavailableOnDomain.title")
    expect(html.replaceAll("http://www.w3.org/2000/svg", "")).not.toMatch(
      ANY_URL,
    )
    // The i18n namespace is an internal key, not rendered copy.
    expect(html.replaceAll("chatbotxMcp.", "")).not.toMatch(BRAND)
  })

  test("a white-label host with its own origin shows its URL and no platform brand", () => {
    act(() => {
      root.render(
        <ManageMcpConnector
          canChangeDeletes
          connect={{
            builderUrl: "https://chat.acme.com",
            mcpUrl: "https://chat.acme.com/mcp",
          }}
          deletesAllowed={false}
          grants={[]}
          isWhiteLabel
          workspaceId="w1"
        />,
      )
    })
    const html = container.innerHTML

    expect(html).toContain("https://chat.acme.com/mcp/messages")
    expect(html).not.toContain("clawhub")
    expect(html).not.toContain("chatbotx-mcp")
  })

  test("the platform host shows the connect guide", () => {
    act(() => {
      root.render(
        <ManageMcpConnector
          canChangeDeletes
          connect={{
            builderUrl: "https://app.example.com",
            mcpUrl: "https://app.example.com/mcp",
          }}
          deletesAllowed={false}
          grants={[]}
          workspaceId="w1"
        />,
      )
    })

    expect(container.innerHTML).toContain(
      "https://app.example.com/mcp/messages",
    )
    expect(container.innerHTML).not.toContain("unavailableOnDomain")
  })

  test("the delete switch is disabled for a non-admin and enabled for an admin", () => {
    const render = (canChangeDeletes: boolean) => {
      act(() => {
        root.render(
          <ManageMcpConnector
            canChangeDeletes={canChangeDeletes}
            connect={null}
            deletesAllowed
            grants={[]}
            workspaceId="w1"
          />,
        )
      })
      return container.querySelector('[role="switch"]')
    }

    const memberSwitch = render(false)
    expect(memberSwitch?.getAttribute("aria-disabled")).toBe("true")
    expect(memberSwitch?.getAttribute("aria-checked")).toBe("true")
    expect(container.innerHTML).toContain("chatbotxMcp.deletes.adminOnly")

    expect(render(true)?.getAttribute("aria-disabled")).not.toBe("true")
  })
})
