// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

const mocks = vi.hoisted(() => ({
  getDestination: vi.fn(),
  listRules: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ dateTime: () => "when", number: String }),
}))
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/lib/orpc/query", () => {
  const options = (name: string) => ({
    queryOptions: (input: { input: unknown } & Record<string, unknown>) => ({
      ...input,
      queryKey: [name, input.input],
      queryFn: () => mocks.getDestination(input.input),
    }),
  })
  return {
    orpc: {
      conversionsAPI: {
        key: () => ["conversionsAPI"],
        getDestination: options("getDestination"),
        listRules: {
          queryOptions: () => ({
            queryKey: ["listRules"],
            queryFn: () => mocks.listRules(),
          }),
        },
      },
    },
  }
})
vi.mock("@/features/conversions/components/auto-send-rule-list", () => ({
  AutoSendRuleList: ({
    rules,
    layout,
    presetDestinationKey,
  }: {
    rules: { id: string }[]
    layout: string
    presetDestinationKey: string
  }) => (
    <ul
      data-layout={layout}
      data-preset={presetDestinationKey}
      data-testid="rule-list"
    >
      {rules.map((rule) => (
        <li key={rule.id}>{`rule-${rule.id}`}</li>
      ))}
    </ul>
  ),
}))
vi.mock(
  "@/features/meta-conversions/components/capi-disconnect-dialog",
  () => ({
    CapiDisconnectDialog: () => <button type="button">disconnect-stub</button>,
  }),
)
vi.mock("@/features/conversions/lib/capi-channel-actions", () => ({
  disconnectActions: { messenger: vi.fn() },
}))

const { DestinationDrawer } = await import(
  "@/features/conversions/components/destination-drawer"
)
const { isDestinationNotFound } = await import(
  "@/features/conversions/lib/event-errors"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const access = makeConversionsAccess({ isSuperAdmin: true })

const destination = (
  connectionMethod: "facebookLogin" | null,
  reasonCode: "connectFailed" | null,
) => ({
  destinationKey: "meta:messenger:1",
  platform: "meta",
  channel: "messenger",
  integrationId: "1",
  name: "Shop",
  adCustomers30d: 0,
  lastSentAt: null,
  lifetime: { sent: 0, failed: 0 },
  autoSendRules: { enabled: 0, total: 0 },
  setup: {
    classification: reasonCode ? "needsAttention" : "ready",
    stage: "connect",
    steps: [
      {
        key: "connect",
        status: reasonCode ? "actionNeeded" : "done",
        required: true,
        reasonCode,
        fixAction: reasonCode ? "retryConnect" : null,
      },
    ],
  },
  details: {
    datasetId: null,
    connectionMethod,
    settingsUpdatedAt: null,
    lastEditor: null,
    testModeOn: false,
    testEventCode: null,
  },
})

const withTestStep = (item: ReturnType<typeof destination>) => ({
  ...item,
  setup: {
    ...item.setup,
    steps: [
      ...item.setup.steps,
      {
        key: "testSend",
        status: "actionNeeded",
        required: false,
        reasonCode: "neverTested",
        fixAction: "sendTest",
      },
      {
        key: "whenToSend",
        status: "actionNeeded",
        required: true,
        reasonCode: "noSendingSource",
        fixAction: "addRule",
      },
    ],
  },
})

/** Lets the query settle and React commit what it produced. */
const flush = async () => {
  for (let round = 0; round < 3; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

describe("Destination drawer", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mocks.getDestination.mockReset()
    mocks.listRules.mockReset()
    mocks.listRules.mockResolvedValue({ data: [] })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = async (
    onClose = vi.fn(),
    onEdit = vi.fn(),
    onSendEvent = vi.fn(),
    onOpenWizard = vi.fn(),
    memberAccess = access,
  ) => {
    act(() => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ConversionsAccessProvider access={memberAccess}>
            <DestinationDrawer
              destinationKey="meta:messenger:1"
              onClose={onClose}
              onEdit={onEdit}
              onOpenWizard={onOpenWizard}
              onSendEvent={onSendEvent}
            />
          </ConversionsAccessProvider>
        </QueryClientProvider>,
      )
    })
    await flush()
    return onClose
  }
  const hasDisconnect = () =>
    document.body.textContent?.includes("disconnect-stub")

  test("connection settings are not repeated in the drawer: no Disconnect, no dataset fields; Edit connection opens them", async () => {
    mocks.getDestination.mockResolvedValue(destination("facebookLogin", null))

    await render()

    expect(hasDisconnect()).toBe(false)
    expect(document.body.querySelector("input")).toBeNull()
    expect(document.body.textContent).not.toContain(
      "conversions.drawer.technical.",
    )
    expect(document.body.textContent).toContain(
      "conversions.destinations.actions.edit",
    )
  })

  test("Edit opens the destination's settings dialog for a connected destination only", async () => {
    mocks.getDestination.mockResolvedValue(destination("facebookLogin", null))
    const onEdit = vi.fn()
    await render(vi.fn(), onEdit)

    const edit = Array.from(document.body.querySelectorAll("button")).find(
      (button) =>
        button.textContent === "conversions.destinations.actions.edit",
    )
    act(() => {
      edit?.click()
    })

    expect(onEdit).toHaveBeenCalledWith("meta:messenger:1")
  })

  test.each([
    [true, 1],
    [false, 0],
  ])("a Google destination links to the Google Ads settings only for ads managers (canManageAds %s)", async (canManageAds, links) => {
    mocks.getDestination.mockResolvedValue({
      ...destination(null, null),
      platform: "google",
      channel: null,
      lifetime: null,
    })

    await render(undefined, undefined, undefined, undefined, {
      ...access,
      canManageAds,
    })

    expect(document.body.textContent).toContain("conversions.events.viewAll")
    expect(
      document.body.querySelectorAll(
        'a[href="/space/ws-1/ads/connections/google-ads"]',
      ),
    ).toHaveLength(links)
  })

  test("View events opens the Events page on this destination", async () => {
    mocks.getDestination.mockResolvedValue(destination("facebookLogin", null))

    await render()

    const link = Array.from(document.body.querySelectorAll("a")).find(
      (anchor) => anchor.textContent === "conversions.events.viewAll",
    )
    expect(link?.getAttribute("href")).toBe(
      "/space/ws-1/conversions/events?destination=meta%3Amessenger%3A1",
    )
  })

  test("Send event opens the dialog for this destination, only for a connected one", async () => {
    mocks.getDestination.mockResolvedValue(destination("facebookLogin", null))
    const onSendEvent = vi.fn()
    await render(vi.fn(), vi.fn(), onSendEvent)

    const send = Array.from(document.body.querySelectorAll("button")).find(
      (button) => button.textContent === "conversions.events.sendEvent",
    )
    act(() => {
      send?.click()
    })

    expect(onSendEvent).toHaveBeenCalledWith("meta:messenger:1")
  })

  test("a destination that never connected offers no Send event", async () => {
    mocks.getDestination.mockResolvedValue(destination(null, "connectFailed"))

    await render()

    expect(document.body.textContent).not.toContain(
      "conversions.events.sendEvent",
    )
  })

  test("a recommended step that is not done reads Recommended, a required one reads Needs action", async () => {
    mocks.getDestination.mockResolvedValue(
      withTestStep(destination("facebookLogin", null)),
    )

    await render()

    const rows = Array.from(document.body.querySelectorAll("ol li")).map(
      (row) => row.textContent,
    )
    expect(rows[1]).toContain("conversions.drawer.stepStatus.recommended")
    expect(rows[1]).not.toContain("conversions.drawer.stepStatus.actionNeeded")
    expect(rows[2]).toContain("conversions.drawer.stepStatus.actionNeeded")
  })

  test("a destination with no rules says so in the Auto send box, with Add rule that opens When to send", async () => {
    mocks.getDestination.mockResolvedValue(destination("facebookLogin", null))
    const onOpenWizard = vi.fn()

    await render(vi.fn(), vi.fn(), vi.fn(), onOpenWizard)

    expect(document.body.textContent).toContain("conversions.autoSend.title")
    expect(document.body.textContent).toContain(
      "conversions.destinations.noRules",
    )
    expect(document.body.textContent).not.toContain(
      "conversions.destinations.autoSendValue",
    )
    const add = Array.from(document.body.querySelectorAll("button")).find(
      (button) =>
        button.textContent === "conversions.destinations.actions.addRule",
    ) as HTMLButtonElement
    act(() => add.click())
    expect(onOpenWizard).toHaveBeenCalledWith("whenToSend")
  })

  test("the Auto send box lists only this destination's rules, as rows that can be edited and deleted", async () => {
    mocks.getDestination.mockResolvedValue({
      ...destination("facebookLogin", null),
      autoSendRules: { enabled: 1, total: 1 },
    })
    const rule = (id: string, integrationMessengerId: string | null) => ({
      id,
      channel: "messenger",
      integrationMessengerId,
      integrationInstagramId: null,
      integrationWhatsappId: null,
    })
    mocks.listRules.mockResolvedValue({
      data: [rule("7", "1"), rule("8", "2")],
    })

    await render()
    await act(async () => {
      await Promise.resolve()
    })

    const list = document.body.querySelector("[data-testid=rule-list]")
    expect(list?.getAttribute("data-layout")).toBe("rows")
    expect(list?.getAttribute("data-preset")).toBe("meta:messenger:1")
    expect(list?.textContent).toBe("rule-7")
  })

  test("a first connect that failed leaves nothing to disconnect", async () => {
    mocks.getDestination.mockResolvedValue(destination(null, "connectFailed"))

    await render()

    expect(document.body.textContent).toContain("Shop")
    expect(hasDisconnect()).toBe(false)
  })

  test("a link to a destination that does not exist closes itself, without a retry", async () => {
    mocks.getDestination.mockRejectedValue(
      new ORPCError("destinationNotFound", { status: 404 }),
    )

    const onClose = await render()

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(mocks.getDestination).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).not.toContain("actions.retry")
  })

  test("only the not-found answer counts as an unknown destination", () => {
    expect(isDestinationNotFound(new ORPCError("destinationNotFound"))).toBe(
      true,
    )
    expect(isDestinationNotFound(new ORPCError("INTERNAL_SERVER_ERROR"))).toBe(
      false,
    )
    expect(isDestinationNotFound(new Error("destinationNotFound"))).toBe(false)
  })
})
