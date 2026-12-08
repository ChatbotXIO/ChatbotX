// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  destinations: {
    value: {
      isPending: false,
      isError: false,
      data: undefined as unknown,
      refetch: () => undefined,
    },
  },
  lastInput: { value: undefined as unknown },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}))
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string
    children?: ReactNode
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useConversionDestinations: (input: unknown) => {
    mocks.lastInput.value = input
    return mocks.destinations.value
  },
}))

vi.mock("@/features/conversions/components/bulk-connect-bar", () => ({
  BulkConnectBar: () => null,
  BulkSelectCheckbox: () => null,
}))

const { NeedsAttention, StatusStrip, WorthConnecting } = await import(
  "@/features/conversions/components/overview-sections"
)

type TestDestination = ReturnType<typeof destination>

function destination(
  key: string,
  reasonCode: string,
  fixAction: string,
  classification = "needsAttention",
) {
  return {
    destinationKey: key,
    channel: "messenger",
    name: `Page ${key}`,
    adCustomers7d: 4,
    adCustomers30d: 9,
    setup: {
      classification,
      stage: "live",
      steps: [{ key: "live", status: "actionNeeded", reasonCode, fixAction }],
    },
  }
}

const page = (items: TestDestination[], nextCursor: string | null = null) => ({
  pages: [{ data: items, nextCursor }],
})

describe("Overview sections", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mocks.destinations.value = {
      isPending: false,
      isError: false,
      data: undefined,
      refetch: () => undefined,
    }
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (node: ReactNode) => {
    act(() => {
      root.render(node)
    })
  }

  test("the status strip counts each destination once and links every part to the same filter", () => {
    render(
      <StatusStrip
        counts={{
          ready: 8,
          needsAttention: 2,
          setupNotFinished: 3,
          notConnected: 7,
        }}
        workspaceId="ws-1"
      />,
    )
    expect(container.textContent).toContain('"ready":8')
    expect(container.textContent).toContain('"total":20')
    const hrefs = Array.from(container.querySelectorAll("a")).map((a) =>
      a.getAttribute("href"),
    )
    expect(hrefs).toContain(
      "/space/ws-1/conversions/destinations?classification=needsAttention",
    )
    expect(hrefs).toContain(
      "/space/ws-1/conversions/destinations?classification=notConnected",
    )
    expect(hrefs).toContain(
      "/space/ws-1/conversions/destinations?classification=setupNotFinished",
    )
  })

  test("waiting and unavailable parts appear only when something is in them", () => {
    render(<StatusStrip counts={{ ready: 1 }} workspaceId="ws-1" />)
    expect(container.innerHTML).not.toContain("classification=waiting")
    expect(container.innerHTML).not.toContain("classification=unavailable")
    render(
      <StatusStrip
        counts={{ ready: 1, waiting: 2, unavailable: 1 }}
        workspaceId="ws-1"
      />,
    )
    expect(container.innerHTML).toContain("classification=waiting")
    expect(container.innerHTML).toContain("classification=unavailable")
  })

  test("needs attention asks the server for that classification only and gives each row one fix button", () => {
    mocks.destinations.value.data = page([
      destination("a", "connectFailed", "retryConnect"),
      destination("b", "reconnect", "reconnect"),
    ])
    render(<NeedsAttention total={2} workspaceId="ws-1" />)

    expect(mocks.lastInput.value).toMatchObject({
      classification: "needsAttention",
      limit: 5,
    })
    const buttons = container.querySelectorAll("li a")
    expect(buttons).toHaveLength(2)
    expect(buttons[0]?.getAttribute("href")).toBe(
      "/space/ws-1/conversions/destinations?destination=a&step=live",
    )
    expect(container.textContent).toContain("conversions.fix.retryConnect")
    // Only five rows are listed; the rest are behind "View all".
    expect(container.textContent).not.toContain("conversions.overview.viewAll")
  })

  test("a destination with failing events links to its failed events instead of a setup step", () => {
    mocks.destinations.value.data = page([
      destination("a", "highFailureRate", "viewEvents"),
    ])
    render(<NeedsAttention total={1} workspaceId="ws-1" />)

    expect(container.querySelector("li a")?.getAttribute("href")).toBe(
      "/space/ws-1/conversions/events?destination=a&status=failed",
    )
  })

  test("a needs-attention row says the status once and the consequence on its own line, never the same words twice", () => {
    mocks.destinations.value.data = page([
      destination("a", "connectFailed", "retryConnect"),
    ])
    render(<NeedsAttention total={1} workspaceId="ws-1" />)

    const lines = Array.from(container.querySelectorAll("li > div > span")).map(
      (line) => line.textContent,
    )
    expect(lines).toContain("conversions.outcome.connectFailed")
    expect(lines).toContain("conversions.reasonHelp.connectFailed")
    expect(
      lines.filter((line) =>
        line?.includes("conversions.outcome.connectFailed"),
      ),
    ).toHaveLength(1)
    expect(container.textContent).not.toContain(" · conversions.reasonHelp")
  })

  test("needs attention offers View all with the total beyond five", () => {
    mocks.destinations.value.data = page(
      [destination("a", "connectFailed", "retryConnect")],
      "next",
    )
    render(<NeedsAttention total={9} workspaceId="ws-1" />)
    expect(container.textContent).toContain(
      'conversions.overview.viewAll:{"count":9}',
    )
  })

  test("needs attention uses the list cursor when the overview total is unavailable", () => {
    mocks.destinations.value.data = page(
      [destination("a", "connectFailed", "retryConnect")],
      "next",
    )
    render(<NeedsAttention total={null} workspaceId="ws-1" />)

    // No count was read, so the page size is not shown as a total.
    expect(container.textContent).toContain(
      "conversions.overview.worth.viewAll",
    )
  })

  test("needs attention is hidden when nothing needs it, and shows a skeleton only while loading", () => {
    mocks.destinations.value.data = page([])
    render(<NeedsAttention total={0} workspaceId="ws-1" />)
    expect(container.innerHTML).toBe("")

    mocks.destinations.value = {
      ...mocks.destinations.value,
      isPending: true,
      data: undefined,
    }
    render(<NeedsAttention total={0} workspaceId="ws-1" />)
    expect(container.textContent).toContain("conversions.status.needsAttention")
    expect(container.textContent).not.toContain(
      "conversions.overview.attention.adCustomers",
    )
  })

  test("a failing card shows its own error and Retry", () => {
    const refetch = vi.fn()
    mocks.destinations.value = {
      isPending: false,
      isError: true,
      data: undefined,
      refetch,
    }
    render(<NeedsAttention total={1} workspaceId="ws-1" />)
    const retry = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("actions.retry"),
    )
    act(() => retry?.click())
    expect(refetch).toHaveBeenCalledOnce()
  })

  test("worth connecting lists unconnected destinations with ad customers and links Connect to the wizard step", () => {
    mocks.destinations.value.data = page([
      destination("w1", "notConnected", "connect", "notConnected"),
    ])
    render(<WorthConnecting workspaceId="ws-1" />)

    expect(mocks.lastInput.value).toMatchObject({
      classification: "notConnected",
      hasAdCustomers: true,
      platform: "meta",
    })
    expect(container.querySelector("li a")?.getAttribute("href")).toBe(
      "/space/ws-1/conversions/destinations?destination=w1&step=connect",
    )
  })
})
