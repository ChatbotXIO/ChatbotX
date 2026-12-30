// @vitest-environment jsdom

/** The leadConnector step in the menus, its node viewer and its editor card. */

import { readFileSync } from "node:fs"
import { channelTypes } from "@chatbotx.io/database/partials"
import {
  type LeadConnectorStepSchema,
  leadConnectorStepDefaultFn,
  stepTypes,
} from "@chatbotx.io/flow-config"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ContactIcon } from "lucide-react"
import { act, type ReactNode } from "react"
import { FormProvider, useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { type Mounted, mount } from "./helpers/google-ads-ui"

const mocks = vi.hoisted(() => ({ getStatus: vi.fn() }))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) =>
    key === "leadConnector.title" ? "LeadConnector" : key,
}))
vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceId: "1" }),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    leadConnectorAPI: {
      getStatus: {
        queryOptions: ({ input }: { input: { workspaceId: string } }) => ({
          queryKey: ["leadConnector", input],
          queryFn: () => mocks.getStatus(input),
        }),
      },
    },
  },
}))
// The editor's dialog, covered by its own test, loads a server action.
vi.mock("@/features/flows/react-flow/steps/lead-connector/dialog", () => ({
  LeadConnectorDialog: () => <button type="button">edit</button>,
}))
vi.mock("@xyflow/react", () => ({ Position: { Right: "right" } }))
vi.mock("@/components/base-handle", () => ({
  BaseHandle: ({ id }: { id: string }) => <span data-handle={id} />,
}))

const { performActionMenus } = await import(
  "@/features/flows/react-flow/nodes/perform-action/menu"
)
const { sendMessageEditorMenus, sendMessageEditorMenusWithButton } =
  await import("@/features/flows/react-flow/nodes/send-message/menu")
// The whole step registry loads every editor's server actions, so the step's
// own definition is rendered here and the registry is checked by its source.
const { leadConnectorStep } = await import(
  "@/features/flows/react-flow/steps/lead-connector"
)

type MenuArgs = Parameters<typeof performActionMenus>
const t = ((key: string) => key) as MenuArgs[0]

const STATUS = {
  name: "Acme CRM",
  available: true,
  connection: "connected",
} as const
const HIDDEN = {
  name: "Acme CRM",
  available: false,
  connection: "none",
} as const

const entry = (menus: ReturnType<typeof performActionMenus>) =>
  menus.filter((item) => item.stepType === stepTypes.enum.leadConnector)

describe("menu entry", () => {
  test("shows the custom name next to Google Sheets, with the neutral icon", () => {
    const menus = performActionMenus(t, null, null, STATUS)
    const sheets = menus.findIndex(
      (item) => item.label === "fields.googleSheets.label",
    )

    expect(menus[sheets + 1]).toEqual({
      label: "Acme CRM",
      icon: ContactIcon,
      stepType: stepTypes.enum.leadConnector,
    })
    expect(entry(menus)).toHaveLength(1)
  })

  test("is hidden with no keys and no connection, and before the status loads", () => {
    expect(entry(performActionMenus(t, null, null, HIDDEN))).toEqual([])
    expect(entry(performActionMenus(t))).toEqual([])
  })

  test("is offered in Voice flows", () => {
    const menus = performActionMenus(t, channelTypes.enum.voice, null, STATUS)

    expect(entry(menus).map((item) => item.label)).toEqual(["Acme CRM"])
  })

  test("stays in Voice flows when the custom name is a group's label", () => {
    const name = "flows.actions.messenger"
    const menus = performActionMenus(t, channelTypes.enum.voice, null, {
      ...STATUS,
      name,
    })

    expect(menus.filter((item) => item.label === name)).toHaveLength(1)
    expect(entry(menus)).toHaveLength(1)
  })

  test("is offered in button actions", () => {
    expect(
      entry(sendMessageEditorMenusWithButton(t, null, null, STATUS)),
    ).toHaveLength(1)
    expect(entry(sendMessageEditorMenusWithButton(t, null, null))).toEqual([])
  })

  test("is offered under a message node's actions", () => {
    const actions = sendMessageEditorMenus(t, {
      inboxes: [],
      inboxesStatus: "success",
      templates: {},
      flows: {},
      beforeStep: { channel: "omnichannel" } as never,
      leadConnector: STATUS,
    }).find((item) => item.label === "flows.actions.actions")

    expect(entry(actions?.children ?? [])).toHaveLength(1)
  })
})

describe("viewer and editor card", () => {
  let ui: Mounted
  beforeEach(() => {
    vi.clearAllMocks()
    ui = mount()
  })
  afterEach(() => ui.unmount())

  const render = async (element: ReactNode) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    ui.render(
      <QueryClientProvider client={client}>{element}</QueryClientProvider>,
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  }

  const step: LeadConnectorStepSchema = {
    ...leadConnectorStepDefaultFn(),
    request: { action: "getPipelines", fields: {} },
  }
  const viewer = () => <leadConnectorStep.viewer data={step} />
  const EditorCard = () => {
    const form = useForm({ defaultValues: { steps: [step] } })
    return (
      <FormProvider {...form}>
        <leadConnectorStep.editor parentName="steps.0" />
      </FormProvider>
    )
  }

  test("is registered with the step's schema and default", () => {
    const source = readFileSync(
      "src/features/flows/react-flow/steps/index.tsx",
      "utf8",
    )

    expect(source).toContain(
      "[stepTypes.enum.leadConnector]: leadConnectorStep",
    )
    expect(leadConnectorStep.defaultFn().stepType).toBe("leadConnector")
  })

  test("shows the name, the action and both outputs when the menu entry is hidden", async () => {
    mocks.getStatus.mockResolvedValue(HIDDEN)

    await render(viewer())

    expect(mocks.getStatus).toHaveBeenCalledWith({ workspaceId: "1" })
    expect(ui.container.textContent).toContain("Acme CRM")
    expect(ui.container.textContent).toContain(
      "leadConnector.actions.getPipelines",
    )
    expect(ui.container.textContent).toContain("states.success")
    expect(ui.container.textContent).toContain("states.error")
    expect(
      Array.from(ui.container.querySelectorAll("[data-handle]")).map((handle) =>
        handle.getAttribute("data-handle"),
      ),
    ).toEqual(step.states.map((state) => state.id))
  })

  test("claims no brand when the status fails", async () => {
    mocks.getStatus.mockRejectedValue(new Error("down"))

    await render(viewer())

    expect(ui.container.textContent).toContain("leadConnector.neutralName")
    expect(ui.container.textContent).not.toContain("LeadConnector")
    expect(ui.container.textContent).toContain(
      "leadConnector.actions.getPipelines",
    )
  })

  test("shows a name with markup and braces as plain text", async () => {
    const name = "<b>{name}</b>'s"
    mocks.getStatus.mockResolvedValue({ ...STATUS, name })

    await render(viewer())

    expect(ui.container.textContent).toContain(name)
    expect(ui.container.querySelector("b")).toBeNull()
  })

  test("the editor card shows the name, the action, the outputs and the edit button", async () => {
    mocks.getStatus.mockResolvedValue(STATUS)

    await render(<EditorCard />)

    for (const text of [
      "Acme CRM",
      "leadConnector.actions.getPipelines",
      "states.success",
      "states.error",
    ]) {
      expect(ui.container.textContent).toContain(text)
    }
    expect(ui.container.querySelector("button")?.textContent).toBe("edit")
  })

  test("no name is claimed while the status loads", async () => {
    mocks.getStatus.mockReturnValue(new Promise(() => undefined))

    await render(<EditorCard />)

    expect(ui.container.textContent).toContain("actions.loading")
    expect(ui.container.textContent).not.toContain("LeadConnector")
  })
})
