// @vitest-environment jsdom

import { toast } from "sonner"
import { describe, expect, test, vi } from "vitest"
import {
  connector,
  harness,
  IDS,
} from "./meta-business-agent-connections.helpers"
import { state } from "./meta-business-agent-panel.mocks"

vi.mock("next-intl", async () =>
  (await import("./meta-business-agent-panel.mocks")).nextIntlMock(),
)
vi.mock("sonner", async () =>
  (await import("./meta-business-agent-panel.mocks")).sonnerMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/dialog", async () =>
  (await import("./meta-business-agent-panel.mocks")).dialogMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/select", async () =>
  (await import("./meta-business-agent-connections.helpers")).selectMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/sheet", async () =>
  (await import("./meta-business-agent-connections.helpers")).sheetMock(),
)
vi.mock("@tanstack/react-query", async () =>
  (await import("./meta-business-agent-panel.mocks")).reactQueryMock(),
)
vi.mock("@/lib/orpc/query", async () =>
  (await import("./meta-business-agent-panel.mocks")).orpcQueryMock(),
)

const { ConnectionsDialog } = await import(
  "@/features/meta-business-agent/components/connections-dialog"
)

describe("Connect your own API dialog", () => {
  const h = harness()
  const show = (canManage = true) =>
    h.render(
      <ConnectionsDialog
        canManage={canManage}
        onOpenChange={vi.fn()}
        open
        {...IDS}
      />,
    )
  const list = (...connectors: object[]) => {
    state.queries["mba.listConnectors"] = { data: { connectors } }
  }

  test("renders skeletons only while loading", async () => {
    state.queries["mba.listConnectors"] = { isPending: true }
    await show()
    expect(h.container.querySelector('[data-slot="skeleton"]')).not.toBeNull()
    expect(h.container.querySelector("li")).toBeNull()
  })

  test("shows a managed store connection read-only with its badge", async () => {
    list(connector({ id: "m", name: "store_catalog", managedByChatbotx: true }))
    await show()
    expect(h.text()).toContain("metaBusinessAgent.connections.managed")
    expect(h.buttonByText("actions.edit")).toBeUndefined()
  })

  test("shows status, address and sign-in of an HTTP connection", async () => {
    list(connector())
    await show()
    expect(h.text()).toContain("metaBusinessAgent.connections.status.active")
    expect(h.text()).toContain("https://api.example.com")
    expect(h.text()).toContain("metaBusinessAgent.connections.auth.apiKey")
  })

  test("says OAuth credentials are set only when the API reports it", async () => {
    list(
      connector({
        auth: {
          type: "oauthClientCredentials",
          apiKeyFields: [],
          oauthCredentials: "set",
        },
      }),
    )
    await show()
    expect(h.text()).toContain("metaBusinessAgent.connections.oauthSet")
  })

  test("offers Replace key on an expired connection and opens the editor on it", async () => {
    list(connector({ status: "expired" }))
    await show()
    await h.click(h.buttonByText("metaBusinessAgent.connections.replaceKey"))
    expect(h.text()).toContain("metaBusinessAgent.connectionEditor.titleEdit")
    expect(h.text()).toContain(
      "metaBusinessAgent.connectionEditor.signIn.saveCredentials",
    )
  })

  test("opens the editor in create mode from New connection", async () => {
    list()
    await show()
    await h.click(h.buttonByText("metaBusinessAgent.connections.new"))
    expect(h.text()).toContain("metaBusinessAgent.connectionEditor.titleNew")
  })

  test("opens the logs sheet for a connection", async () => {
    list(connector())
    await show()
    await h.click(h.buttonByText("metaBusinessAgent.connections.errors"))
    expect(h.text()).toContain(
      'metaBusinessAgent.logs.title:{"name":"order_status"}',
    )
  })

  test("refreshes an MCP connection's actions and refreshes the list", async () => {
    list(
      connector({
        protocol: "mcp",
        mcpSync: { sync: "ready", toolCount: 3, lastSuccessAt: null },
      }),
    )
    await show()
    await h.click(h.buttonByText("metaBusinessAgent.connections.refresh"))
    expect(
      state.mutations["mba.refreshConnectorTools"].mutate,
    ).toHaveBeenCalledWith({
      ...IDS,
      connectorId: "c1",
    })
    await state.mutations["mba.refreshConnectorTools"].options.onSuccess({
      sync: "ready",
      toolCount: 3,
      lastSuccessAt: null,
    })
    expect(h.invalidatedKeys()).toContain("listConnectors")
    expect(toast.error).not.toHaveBeenCalled()
  })

  test("keeps the earlier actions in view when a refresh failed", async () => {
    list(
      connector({
        protocol: "mcp",
        mcpSync: { sync: "error", toolCount: 3, lastSuccessAt: null },
      }),
    )
    await show()
    expect(h.text()).toContain(
      'metaBusinessAgent.connections.mcpRefreshFailedKept:{"count":3}',
    )
    await state.mutations["mba.refreshConnectorTools"].options.onSuccess({
      sync: "error",
      toolCount: 3,
      lastSuccessAt: null,
    })
    expect(toast.error).toHaveBeenCalledWith(
      "metaBusinessAgent.connections.mcpRefreshFailed",
    )
  })

  test("polls only while an MCP sync is pending", async () => {
    list(
      connector({
        protocol: "mcp",
        mcpSync: { sync: "pending", toolCount: null, lastSuccessAt: null },
      }),
    )
    await show()
    const { refetchInterval } = state.queryOptions["mba.listConnectors"]
    const query = (sync: string) => ({
      state: { data: { connectors: [connector({ mcpSync: { sync } })] } },
    })
    expect(refetchInterval?.(query("pending") as never)).toBe(5000)
    expect(refetchInterval?.(query("ready") as never)).toBe(false)
    expect(h.text()).toContain("metaBusinessAgent.connections.mcpReading")
  })

  test("gives a member the list only, with the admin-only note", async () => {
    list(connector({ status: "expired" }))
    await show(false)
    expect(h.text()).toContain("metaBusinessAgent.adminOnly")
    expect(h.buttonByText("metaBusinessAgent.connections.new")).toBeUndefined()
    expect(h.buttonByText("actions.edit")).toBeUndefined()
    expect(
      h.buttonByText("metaBusinessAgent.connections.errors"),
    ).toBeUndefined()
    expect(
      h.buttonByText("metaBusinessAgent.connections.replaceKey"),
    ).toBeUndefined()
  })
})
