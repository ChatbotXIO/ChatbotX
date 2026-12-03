// @vitest-environment jsdom

import { act } from "react"
import { describe, expect, test, vi } from "vitest"
import { harness, IDS } from "./meta-business-agent-connections.helpers"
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

const { ToolEditorDialog } = await import(
  "@/features/meta-business-agent/components/tool-editor-dialog"
)

const IN_AGENT = { source: "agent" }
const savedTool = (overrides: object = {}) => ({
  id: "t1",
  name: "check_order",
  description: "Where is the order",
  requiresUserAuth: false,
  transformationSpec: null,
  userAuthAction: null,
  request: {
    method: "GET",
    path: "/orders/{orderNumber}",
    pathParameters: {
      orderNumber: {
        type: "string",
        description: null,
        required: true,
        source: IN_AGENT,
      },
    },
    queryParameters: {
      lang: {
        type: "string",
        description: null,
        required: false,
        source: { source: "fixed", value: "pt" },
      },
    },
    headers: {
      phone: {
        type: "string",
        description: null,
        required: false,
        source: { source: "conversation", field: "customerPhone" },
      },
    },
    body: null,
  },
  ...overrides,
})
const CONNECTOR = { connectorId: "c1", connectorName: "order_status" }
const RESULT = {
  outcome: "succeeded",
  upstreamHttpStatus: 200,
  failureMessage: null,
  failureCode: null,
  body: '{"status":"shipped"}',
  truncated: false,
}

describe("Action editor dialog", () => {
  const h = harness()
  const onOpenChange = vi.fn()
  const show = (toolId: string | null) =>
    h.render(
      <ToolEditorDialog
        onOpenChange={onOpenChange}
        open
        toolId={toolId}
        {...IDS}
        {...CONNECTOR}
      />,
    )
  const showSaved = (tool: object = savedTool()) => {
    state.queries["mba.getTool"] = { data: tool }
    return show("t1")
  }
  const runResult = (result: object) =>
    act(async () =>
      state.mutations["mba.runToolTest"].options.onSuccess(result),
    )

  test("renders skeletons only while the action loads", async () => {
    state.queries["mba.getTool"] = { isPending: true }
    await show("t1")
    expect(h.container.querySelector('[data-slot="skeleton"]')).not.toBeNull()
    expect(h.buttonByText("metaBusinessAgent.toolEditor.save")).toBeUndefined()
  })

  test("blocks a save whose path placeholder has no matching input", async () => {
    await show(null)
    await h.type(h.container.querySelector("#mba-tool-name"), "check_order")
    await h.type(h.container.querySelector("#mba-tool-description"), "Use it")
    await h.type(
      h.byLabel("metaBusinessAgent.toolEditor.path"),
      "/orders/{orderNumber}",
    )
    await h.click(h.buttonByText("metaBusinessAgent.toolEditor.save"))
    expect(state.mutations["mba.createTool"].mutate).not.toHaveBeenCalled()
    expect(h.container.querySelector('[role="alert"]')?.textContent).toContain(
      'metaBusinessAgent.toolEditor.issues.placeholderWithoutInput:{"name":"orderNumber"}',
    )
  })

  test("creates an action after adding the placeholder as an input", async () => {
    await show(null)
    await h.type(h.container.querySelector("#mba-tool-name"), "check_order")
    await h.type(h.container.querySelector("#mba-tool-description"), "Use it")
    await h.type(
      h.byLabel("metaBusinessAgent.toolEditor.path"),
      "/orders/{orderNumber}",
    )
    await h.click(h.buttonByText("metaBusinessAgent.toolEditor.addPlaceholder"))
    await h.click(h.buttonByText("metaBusinessAgent.toolEditor.save"))
    expect(state.mutations["mba.createTool"].mutate).toHaveBeenCalledWith({
      ...IDS,
      connectorId: "c1",
      name: "check_order",
      description: "Use it",
      requiresUserAuth: false,
      request: {
        method: "GET",
        path: "/orders/{orderNumber}",
        pathParameters: {
          orderNumber: {
            type: "string",
            description: null,
            required: true,
            source: IN_AGENT,
          },
        },
        queryParameters: {},
        headers: {},
        body: null,
      },
    })
    await act(async () => state.mutations["mba.createTool"].options.onSuccess())
    expect(h.invalidatedKeys()).toContain("listTools")
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test("rejects a fixed value that does not match its type", async () => {
    await show(null)
    await h.type(h.container.querySelector("#mba-tool-name"), "a")
    await h.type(h.container.querySelector("#mba-tool-description"), "Use it")
    await h.click(h.buttonByText("metaBusinessAgent.toolEditor.addInput"))
    await h.type(h.byLabel("metaBusinessAgent.toolEditor.inputName"), "limit")
    await h.choose(
      'metaBusinessAgent.toolEditor.inputType:{"name":"limit"}',
      "integer",
    )
    await h.choose(
      'metaBusinessAgent.toolEditor.source.label:{"name":"limit"}',
      "fixed",
    )
    await h.type(
      h.byLabel(
        'metaBusinessAgent.toolEditor.source.fixedValue:{"name":"limit"}',
      ),
      "abc",
    )
    await h.click(h.buttonByText("metaBusinessAgent.toolEditor.save"))
    expect(state.mutations["mba.createTool"].mutate).not.toHaveBeenCalled()
    expect(h.container.querySelector('[role="alert"]')?.textContent).toContain(
      "fixedValueInvalid",
    )
  })

  test("builds a nested body with a required flag and no source on a group", async () => {
    await show(null)
    await h.type(h.container.querySelector("#mba-tool-name"), "book")
    await h.type(h.container.querySelector("#mba-tool-description"), "Books")
    await h.type(h.byLabel("metaBusinessAgent.toolEditor.path"), "/book")
    await h.choose("metaBusinessAgent.toolEditor.method", "POST")
    await h.click(h.buttonByText("metaBusinessAgent.toolEditor.body.addField"))
    await h.type(
      h.byLabel("metaBusinessAgent.toolEditor.body.fieldName"),
      "guest",
    )
    await h.choose(
      'metaBusinessAgent.toolEditor.body.typeOf:{"name":"guest"}',
      "object",
    )
    expect(
      h.container.querySelectorAll('[data-testid="body-field"]'),
    ).toHaveLength(1)
    expect(
      h.container.querySelector(
        '[aria-label^="metaBusinessAgent.toolEditor.source.label"]',
      ),
    ).toBeNull()
    const addButtons = Array.from(
      h.container.querySelectorAll("button"),
    ).filter((b) =>
      b.textContent?.includes("metaBusinessAgent.toolEditor.body.addField"),
    )
    await h.click(addButtons[0])
    const names = h.container.querySelectorAll(
      'input[aria-label="metaBusinessAgent.toolEditor.body.fieldName"]',
    )
    await h.type(names[1], "name")
    await h.click(
      h.container.querySelectorAll(
        '[aria-label^="metaBusinessAgent.toolEditor.body.requiredOf"]',
      )[1],
    )
    await h.click(h.buttonByText("metaBusinessAgent.toolEditor.save"))
    expect(
      state.mutations["mba.createTool"].mutate.mock.calls[0][0].request.body,
    ).toEqual({
      params: {
        guest: {
          type: "object",
          description: null,
          properties: {
            name: { type: "string", description: null, source: IN_AGENT },
          },
          required: ["name"],
        },
      },
      required: [],
    })
  })

  test("shows read-only advanced fields and never sends them on save", async () => {
    await showSaved(
      savedTool({
        transformationSpec: { version: 1, steps: [{ kind: "pick" }] },
        userAuthAction: {
          user_action_tool_type: "auth",
          user_auth_token_path: "$.t",
        },
      }),
    )
    await h.click(h.buttonByText("metaBusinessAgent.toolEditor.advanced"))
    expect(h.text()).toContain(
      'metaBusinessAgent.toolEditor.responseShaping:{"count":1}',
    )
    await h.click(h.buttonByText("metaBusinessAgent.toolEditor.save"))
    const input = state.mutations["mba.updateTool"].mutate.mock.calls[0][0]
    expect(input).toMatchObject({
      toolId: "t1",
      description: "Where is the order",
    })
    expect(input).not.toHaveProperty("transformationSpec")
    expect(input).not.toHaveProperty("userAuthAction")
    expect(input).not.toHaveProperty("name")
  })

  test("asks for a sample on conversation fields and pre-fills fixed ones", async () => {
    await showSaved()
    expect(h.text()).toContain("metaBusinessAgent.toolEditor.test.sample")
    expect(
      (h.container.querySelector("#mba-test-lang") as HTMLInputElement).value,
    ).toBe("pt")
    expect(
      (h.container.querySelector("#mba-test-lang") as HTMLInputElement)
        .disabled,
    ).toBe(true)
  })

  test("validates required inputs before running the test", async () => {
    await showSaved()
    await h.click(h.buttonByText("metaBusinessAgent.toolEditor.test.run"))
    expect(state.mutations["mba.runToolTest"].mutate).not.toHaveBeenCalled()
    expect(h.container.querySelector('p[role="alert"]')?.textContent).toBe(
      'metaBusinessAgent.toolEditor.test.missing:{"name":"orderNumber"}',
    )
  })

  test("runs the saved action with the typed sample values and shows the answer", async () => {
    await showSaved()
    await h.type(h.container.querySelector("#mba-test-orderNumber"), "A1024")
    await h.type(h.container.querySelector("#mba-test-phone"), "+5585999990000")
    await h.click(h.buttonByText("metaBusinessAgent.toolEditor.test.run"))
    expect(state.mutations["mba.runToolTest"].mutate).toHaveBeenCalledWith({
      ...IDS,
      connectorId: "c1",
      toolId: "t1",
      input: { orderNumber: "A1024", phone: "+5585999990000" },
    })
    await runResult(RESULT)
    expect(h.text()).toContain(
      'metaBusinessAgent.toolEditor.test.answered:{"status":200}',
    )
    expect(h.container.querySelector("pre")?.textContent).toBe(
      '{\n  "status": "shipped"\n}',
    )
    expect(state.invalidate).not.toHaveBeenCalled()
  })

  test("shows a failed run with the API's message", async () => {
    await showSaved()
    await runResult({
      ...RESULT,
      outcome: "failed",
      upstreamHttpStatus: null,
      failureMessage: "External service error",
      body: null,
    })
    expect(h.text()).toContain(
      'metaBusinessAgent.toolEditor.test.failed:{"message":"External service error"}',
    )
  })

  test("shows an unknown outcome as not retried and never runs again by itself", async () => {
    await showSaved()
    await h.type(h.container.querySelector("#mba-test-orderNumber"), "A1")
    await h.click(h.buttonByText("metaBusinessAgent.toolEditor.test.run"))
    await runResult({
      ...RESULT,
      outcome: "unknown",
      upstreamHttpStatus: null,
      body: null,
    })
    expect(h.text()).toContain("metaBusinessAgent.toolEditor.test.unknown")
    expect(h.container.querySelector("pre")).toBeNull()
    expect(state.mutations["mba.runToolTest"].mutate).toHaveBeenCalledTimes(1)
  })

  test("always shows the sensitive-data note and warns the test runs the saved action", async () => {
    await showSaved()
    await h.type(h.container.querySelector("#mba-tool-description"), "Changed")
    expect(h.text()).toContain("metaBusinessAgent.toolEditor.test.sensitive")
    expect(h.text()).toContain("metaBusinessAgent.toolEditor.test.unsaved")
  })

  test("disables the controls while saving", async () => {
    state.pending["mba.updateTool"] = true
    await showSaved()
    expect(h.buttonByText("metaBusinessAgent.toolEditor.save").disabled).toBe(
      true,
    )
  })
})
