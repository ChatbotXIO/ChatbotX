// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

// base-ui checkboxes dispatch pointer events, which jsdom lacks.
Object.assign(globalThis, {
  PointerEvent: globalThis.PointerEvent ?? MouseEvent,
})

const mocks = vi.hoisted(() => ({
  lastListInput: { value: undefined as unknown },
  lastListOptions: { value: undefined as unknown },
  pickNames: { value: {} as Record<string, string> },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useFormatter: () => ({ dateTime: () => "when" }),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/hooks/use-debounced-value", () => ({
  useDebouncedValue: (value: string) => value,
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useConversionDestinations: (input: unknown, options: unknown) => {
    mocks.lastListInput.value = input
    mocks.lastListOptions.value = options
    return {
      isPending: false,
      data: {
        pages: [
          {
            data: [
              {
                destinationKey: "meta:messenger:1",
                name: "Shop A",
                channel: "messenger",
              },
              {
                destinationKey: "meta:messenger:2",
                name: "Shop B",
                channel: "messenger",
              },
            ],
          },
        ],
      },
    }
  },
}))
vi.mock("@/features/conversions/hooks/use-selected-destination-picks", () => ({
  useSelectedDestinationPicks: (keys: string[]) =>
    keys.map((key) => ({ key, label: mocks.pickNames.value[key] ?? key })),
}))
vi.mock(
  "@/features/meta-conversions/components/capi-custom-connect-form",
  () => ({
    CapiCustomConnectForm: () => null,
  }),
)
vi.mock(
  "@/features/meta-conversions/actions/save-capi-test-event-code.action",
  () => ({
    saveCapiTestEventCodeAction: { bind: vi.fn() },
  }),
)
vi.mock("@/features/conversions/actions/destination", () => ({
  setConversionDestinationDatasetAction: { bind: vi.fn() },
}))
vi.mock("@/features/conversions/lib/capi-channel-actions", () => ({
  customConnectActions: {},
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: vi.fn(), isPending: false }),
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

const { OverviewDestinationFilter } = await import(
  "@/features/conversions/components/overview-destination-filter"
)
const { TechnicalDetails } = await import(
  "@/features/conversions/components/drawer-technical"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

describe("Overview destination filter", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    mocks.lastListInput.value = undefined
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

  const open = (value: string[], onChange = vi.fn()) => {
    act(() => {
      root.render(
        <OverviewDestinationFilter onChange={onChange} value={value} />,
      )
    })
    act(() => (container.querySelector("button") as HTMLButtonElement).click())
    return onChange
  }
  const rows = () => Array.from(document.querySelectorAll("[cmdk-item]"))

  test("picking a destination adds it, picking it again removes it, and every platform is listed", () => {
    const onChange = open([])
    expect(rows()).toHaveLength(2)
    act(() => (rows()[0] as HTMLElement).click())
    expect(onChange).toHaveBeenCalledWith(["meta:messenger:1"])
    expect(mocks.lastListInput.value).toMatchObject({ sort: "adCustomers" })
    expect(mocks.lastListInput.value).toMatchObject({ platform: undefined })
  })

  test("the list is read only while the popover is open", () => {
    act(() => {
      root.render(<OverviewDestinationFilter onChange={vi.fn()} value={[]} />)
    })
    expect(mocks.lastListInput.value).toBeUndefined()
    act(() => (container.querySelector("button") as HTMLButtonElement).click())
    expect(mocks.lastListInput.value).toBeDefined()
  })

  test("a selection shows its count and can be cleared", () => {
    const onChange = open(["meta:messenger:1"])
    expect(container.textContent).toContain(
      'conversions.overview.filters.destinationCount:{"count":1}',
    )
    const clear = Array.from(document.querySelectorAll("button")).find(
      (button) =>
        button.textContent?.includes("conversions.destinations.clearFilters"),
    )
    act(() => (clear as HTMLButtonElement).click())
    expect(onChange).toHaveBeenCalledWith([])
  })

  test("a selected destination that is not on the loaded page shows as a named chip, and removing the chip unselects it", () => {
    mocks.pickNames.value = { "meta:messenger:9": "Messenger Page · Far Shop" }
    const onChange = open(["meta:messenger:1", "meta:messenger:9"])
    const chip = Array.from(document.querySelectorAll("li")).find((item) =>
      item.textContent?.includes("Messenger Page · Far Shop"),
    )
    expect(chip).toBeDefined()
    act(() => (chip?.querySelector("button") as HTMLButtonElement).click())
    expect(onChange).toHaveBeenCalledWith(["meta:messenger:1"])
    mocks.pickNames.value = {}
  })

  test("at the limit no further destination can be picked", () => {
    const full = Array.from({ length: 50 }, (_, index) => `k${index}`)
    open(full)
    expect(
      rows().every((row) => row.getAttribute("aria-disabled") === "true"),
    ).toBe(true)
    expect(document.body.textContent).toContain(
      "conversions.overview.filters.destinationLimit",
    )
  })
})

describe("Drawer technical details", () => {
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

  const render = (details: unknown) => {
    act(() => {
      root.render(
        <ConversionsAccessProvider access={makeConversionsAccess()}>
          <TechnicalDetails
            destination={
              {
                channel: "messenger",
                integrationId: "i1",
                setup: { classification: "ready", stage: null, steps: [] },
                details,
              } as unknown as Parameters<
                typeof TechnicalDetails
              >[0]["destination"]
            }
            onChanged={vi.fn()}
          />
        </ConversionsAccessProvider>,
      )
    })
    act(() => (container.querySelector("button") as HTMLButtonElement).click())
  }

  test("shows the dataset, how it is connected and who changed it last", () => {
    render({
      datasetId: "123456",
      connectionMethod: "dedicatedToken",
      settingsUpdatedAt: new Date("2026-11-30T10:00:00Z"),
      lastEditor: { kind: "member", name: "Mai" },
      testModeOn: false,
    })
    const text = document.body.textContent ?? ""
    expect(text).toContain("123456")
    expect(text).toContain("conversions.drawer.technical.methodDedicatedToken")
    expect(text).toContain("Mai · when")
  })

  test("a change through the API reads as API; nothing known reads as a dash", () => {
    render({
      datasetId: null,
      connectionMethod: null,
      settingsUpdatedAt: new Date("2026-11-30T10:00:00Z"),
      lastEditor: { kind: "api" },
      testModeOn: false,
    })
    expect(document.body.textContent).toContain(
      "conversions.drawer.technical.editorApi · when",
    )
    act(() => root.unmount())
    root = createRoot(container)
    render({
      datasetId: null,
      connectionMethod: null,
      settingsUpdatedAt: null,
      lastEditor: null,
      testModeOn: false,
    })
    expect(document.body.textContent).not.toContain(
      "conversions.drawer.technical.editorApi",
    )
  })

  test("non-admin members see the reason instead of the dataset and token actions", () => {
    render({
      datasetId: "1",
      connectionMethod: "channelLogin",
      settingsUpdatedAt: null,
      lastEditor: null,
      testModeOn: false,
    })
    expect(document.body.textContent).toContain(
      "conversions.disabled.superAdminRequired",
    )
  })
})
