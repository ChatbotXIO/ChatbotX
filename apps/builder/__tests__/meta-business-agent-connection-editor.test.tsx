// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { act } from "react"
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
vi.mock("@tanstack/react-query", async () =>
  (await import("./meta-business-agent-panel.mocks")).reactQueryMock(),
)
vi.mock("@/lib/orpc/query", async () =>
  (await import("./meta-business-agent-panel.mocks")).orpcQueryMock(),
)

const { ConnectionEditorDialog } = await import(
  "@/features/meta-business-agent/components/connection-editor-dialog"
)

describe("Connection editor dialog", () => {
  const h = harness()
  const onOpenChange = vi.fn()
  const show = (
    saved: object | null,
    { canManage = true, startWithCredentials = false } = {},
  ) =>
    h.render(
      <ConnectionEditorDialog
        canManage={canManage}
        connector={saved as never}
        onOpenChange={onOpenChange}
        open
        startWithCredentials={startWithCredentials}
        {...IDS}
      />,
    )
  const fillCreateForm = async () => {
    await h.type(
      h.container.querySelector("#mba-connection-name"),
      "crm_lookup",
    )
    await h.type(
      h.container.querySelector("#mba-connection-description"),
      "Finds customers",
    )
    await h.type(
      h.container.querySelector("#mba-connection-url"),
      "https://crm.example.com",
    )
    await h.type(
      h.byLabel("metaBusinessAgent.connectionEditor.credentials.keyName"),
      "X-Api-Key",
    )
    await h.type(
      h.byLabel("metaBusinessAgent.connectionEditor.credentials.keyValue"),
      "secret-1",
    )
  }
  const save = () => h.click(h.buttonByText("actions.save"))

  test("renders nothing for a member", async () => {
    await show(null, { canManage: false })
    expect(h.container.querySelector('[data-testid="dialog"]')).toBeNull()
  })

  test("never opens a managed connection for editing", async () => {
    await show(connector({ managedByChatbotx: true }))
    expect(h.text()).toContain("metaBusinessAgent.connectionEditor.managed")
    expect(h.buttonByText("actions.save")).toBeUndefined()
  })

  test("blocks a create with a bad name and shows why", async () => {
    await show(null)
    await fillCreateForm()
    await h.type(h.container.querySelector("#mba-connection-name"), "bad name")
    await save()
    expect(state.mutations["mba.createConnector"].mutate).not.toHaveBeenCalled()
    expect(h.container.querySelector('[role="alert"]')?.textContent).toContain(
      "metaBusinessAgent.connectionEditor.issues.nameInvalid",
    )
  })

  test("creates a connection with its sign-in in one request and refreshes the lists", async () => {
    await show(null)
    await fillCreateForm()
    await save()
    expect(state.mutations["mba.createConnector"].mutate).toHaveBeenCalledWith({
      ...IDS,
      name: "crm_lookup",
      description: "Finds customers",
      baseUrl: "https://crm.example.com",
      protocol: "http",
      userAuthInjection: null,
      auth: {
        type: "apiKey",
        fields: [
          {
            location: "header",
            name: "X-Api-Key",
            prefix: null,
            value: "secret-1",
          },
        ],
      },
    })
    await act(async () =>
      state.mutations["mba.createConnector"].options.onSuccess(),
    )
    expect(h.invalidatedKeys()).toEqual(
      expect.arrayContaining(["listConnectors", "get"]),
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test("shows the name-taken message under the name field", async () => {
    await show(null)
    await act(async () =>
      state.mutations["mba.createConnector"].options.onError(
        new ORPCError("metaBusinessAgentNameTaken"),
      ),
    )
    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      "metaBusinessAgent.errors.nameTaken",
    )
  })

  test("locks the name after creating and saves without any credentials", async () => {
    await show(connector())
    expect(
      (h.container.querySelector("#mba-connection-name") as HTMLInputElement)
        .disabled,
    ).toBe(true)
    await h.type(
      h.container.querySelector("#mba-connection-description"),
      "New text",
    )
    await save()
    const input = state.mutations["mba.updateConnector"].mutate.mock.calls[0][0]
    expect(input).toEqual({
      ...IDS,
      connectorId: "c1",
      description: "New text",
      baseUrl: "https://api.example.com",
      userAuthInjection: null,
    })
    expect(input).not.toHaveProperty("auth")
    expect(input).not.toHaveProperty("credentials")
  })

  test("replaces credentials only through the credentials call, with the whole-set warning", async () => {
    await show(connector())
    await h.click(
      h.buttonByText("metaBusinessAgent.connectionEditor.signIn.replace"),
    )
    expect(h.text()).toContain(
      "metaBusinessAgent.connectionEditor.credentials.replaceWarning",
    )
    const value = h.byLabel(
      "metaBusinessAgent.connectionEditor.credentials.keyValue",
    )
    expect(value.value).toBe("")
    expect(value.type).toBe("password")
    await h.type(value, "new-secret")
    await h.click(
      h.buttonByText(
        "metaBusinessAgent.connectionEditor.signIn.saveCredentials",
      ),
    )
    expect(
      state.mutations["mba.setConnectorCredentials"].mutate,
    ).toHaveBeenCalledWith({
      ...IDS,
      connectorId: "c1",
      credentials: {
        type: "apiKey",
        fields: [
          {
            location: "header",
            name: "X-Api-Key",
            prefix: "Key ",
            value: "new-secret",
          },
        ],
      },
    })
    await act(async () =>
      state.mutations["mba.setConnectorCredentials"].options.onSuccess(),
    )
    expect(h.invalidatedKeys()).toContain("listConnectors")
  })

  test("never sends a hidden value as a key", async () => {
    await show(connector(), { startWithCredentials: true })
    await h.type(
      h.byLabel("metaBusinessAgent.connectionEditor.credentials.keyValue"),
      "********",
    )
    await h.click(
      h.buttonByText(
        "metaBusinessAgent.connectionEditor.signIn.saveCredentials",
      ),
    )
    expect(
      state.mutations["mba.setConnectorCredentials"].mutate,
    ).not.toHaveBeenCalled()
    expect(h.text()).toContain(
      "metaBusinessAgent.connectionEditor.credentials.issues.keyHidden",
    )
  })

  test("asks before deleting a connection, then removes it", async () => {
    await show(connector())
    await h.click(h.buttonByText("metaBusinessAgent.connectionEditor.delete"))
    expect(state.mutations["mba.removeConnector"].mutate).not.toHaveBeenCalled()
    const confirm = Array.from(h.container.querySelectorAll("button")).filter(
      (b) => b.textContent?.includes("actions.delete"),
    )[0]
    await h.click(confirm)
    expect(state.mutations["mba.removeConnector"].mutate).toHaveBeenCalledWith({
      ...IDS,
      connectorId: "c1",
    })
  })

  test("disables the save button while a save is pending", async () => {
    state.pending["mba.updateConnector"] = true
    await show(connector())
    expect(h.buttonByText("actions.save").disabled).toBe(true)
  })

  test("lists an HTTP connection's actions with add and edit", async () => {
    state.queries["mba.listTools"] = {
      data: {
        tools: [{ id: "t1", name: "check_order", description: "Where is it" }],
      },
    }
    await show(connector())
    expect(h.text()).toContain("check_order")
    expect(
      h.buttonByText("metaBusinessAgent.connectionEditor.tools.add"),
    ).toBeDefined()
    await h.click(
      h.buttonByText("metaBusinessAgent.connectionEditor.tools.add"),
    )
    expect(h.text()).toContain("metaBusinessAgent.toolEditor.titleNew")
  })

  test("lists an MCP connection's actions read-only", async () => {
    state.queries["mba.listTools"] = {
      data: {
        tools: [{ id: "t1", name: "search_docs", description: "Search" }],
      },
    }
    await show(connector({ protocol: "mcp" }))
    expect(h.text()).toContain("search_docs")
    expect(
      h.buttonByText("metaBusinessAgent.connectionEditor.tools.add"),
    ).toBeUndefined()
    expect(
      h.container.querySelector(
        '[aria-label^="metaBusinessAgent.connectionEditor.tools.edit"]',
      ),
    ).toBeNull()
  })

  test("rejects a certificate that is not PEM text and sends a valid one", async () => {
    await show(connector())
    await h.click(
      h.buttonByText("metaBusinessAgent.connectionEditor.advanced.title"),
    )
    await h.click(
      h.buttonByText(
        "metaBusinessAgent.connectionEditor.advanced.addCertificate",
      ),
    )
    const label = "metaBusinessAgent.connectionEditor.advanced"
    await h.type(
      h.container.querySelector(
        `textarea[aria-label="${label}.clientCertificate"]`,
      ),
      "nope",
    )
    await h.click(h.buttonByText(`${label}.saveCertificate`))
    expect(
      state.mutations["mba.setConnectorCertificate"].mutate,
    ).not.toHaveBeenCalled()
    await h.type(
      h.container.querySelector(
        `textarea[aria-label="${label}.clientCertificate"]`,
      ),
      "-----BEGIN CERTIFICATE-----x",
    )
    await h.type(
      h.container.querySelector(`textarea[aria-label="${label}.clientKey"]`),
      "-----BEGIN PRIVATE KEY-----y",
    )
    await h.click(h.buttonByText(`${label}.saveCertificate`))
    expect(
      state.mutations["mba.setConnectorCertificate"].mutate,
    ).toHaveBeenCalledWith({
      ...IDS,
      connectorId: "c1",
      clientCertificate: "-----BEGIN CERTIFICATE-----x",
      clientKey: "-----BEGIN PRIVATE KEY-----y",
    })
  })
})
