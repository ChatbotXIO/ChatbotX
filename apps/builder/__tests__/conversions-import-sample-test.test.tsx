// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

type Options = {
  onSuccess: (args: { data?: unknown }) => void
  onError: () => void
}

const mocks = vi.hoisted(() => ({
  options: null as Options | null,
  execute: vi.fn(),
  bind: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, options: Options) => {
    mocks.options = options
    return { execute: mocks.execute, isPending: false }
  },
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/actions/import", () => ({
  testConversionImportRowAction: { bind: mocks.bind },
}))

const { CONVERSION_IMPORT_FIRST_DATA_ROW, CONVERSION_IMPORT_SAMPLE_SCAN_ROWS } =
  await import("@chatbotx.io/utils/meta-capi")
const { ImportSampleTest } = await import(
  "@/features/conversions/components/import-sample-test"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const access = makeConversionsAccess()
const request = {
  fileId: "9",
  destinationKey: "meta:messenger:1",
  columnMap: { psid: "PSID" },
  allowDuplicates: false,
}

describe("send 1 sample row as a test", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    mocks.bind.mockReturnValue("bound")
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (overrides: Partial<typeof access> = {}) =>
    act(() =>
      root.render(
        <ConversionsAccessProvider access={{ ...access, ...overrides }}>
          <ImportSampleTest request={request} />
        </ConversionsAccessProvider>,
      ),
    )
  const button = () =>
    Array.from(container.querySelectorAll("button")).find((candidate) =>
      candidate.textContent?.includes("conversions.imports.sample.button"),
    ) as HTMLButtonElement
  const type = (code: string) => {
    const input = container.querySelector("input") as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set
    act(() => {
      setter?.call(input, code)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }

  test("nothing can be sent until a code Events Manager would show is typed", () => {
    render()
    expect(button().disabled).toBe(true)
    type("not a code!")
    expect(button().disabled).toBe(true)
    type("TEST12345")
    expect(button().disabled).toBe(false)
  })

  test("the import's own settings go with the code, which is trimmed", () => {
    render()
    type("  TEST12345 ")
    act(() => button().click())

    expect(mocks.execute).toHaveBeenCalledWith({
      ...request,
      testEventCode: "TEST12345",
    })
  })

  test("a sent row says which row, which event and how it matched", () => {
    render()
    type("TEST12345")
    act(() =>
      mocks.options?.onSuccess({
        data: {
          success: true,
          rowNumber: 2,
          matchedAs: "inStore",
          event: "Purchase",
        },
      }),
    )

    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      '"row":2',
    )
    expect(container.textContent).toContain(
      "conversions.imports.sample.matchedInStore",
    )
  })

  test("a refused row is explained by its own stable code in the member's language", () => {
    render()
    act(() =>
      mocks.options?.onSuccess({
        data: {
          success: false,
          refusal: "sampleRowRefused",
          rowCode: "eventTooOld",
        },
      }),
    )

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "conversions.imports.errorCodes.eventTooOld",
    )
  })

  test("a refused scan says how many rows were tried and which row's reason it gives", () => {
    render()
    act(() =>
      mocks.options?.onSuccess({
        data: {
          success: false,
          refusal: "sampleRowRefused",
          rowCode: "eventTooOld",
        },
      }),
    )

    const message = container.querySelector('[role="alert"]')?.textContent
    expect(message).toContain(`"scanned":${CONVERSION_IMPORT_SAMPLE_SCAN_ROWS}`)
    expect(message).toContain(`"row":${CONVERSION_IMPORT_FIRST_DATA_ROW}`)
  })

  test("any other refusal reads its own sentence, and an unexpected failure says to try again", () => {
    render()
    act(() =>
      mocks.options?.onSuccess({
        data: { success: false, refusal: "testEventCodeInvalid" },
      }),
    )
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "conversions.wizard.test.errors.testEventCodeInvalid",
    )

    act(() => mocks.options?.onError())
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "conversions.error.actionFailed",
    )
  })

  test("a member who does not reach every contact cannot send it, and is told why", () => {
    render({ mustPickContact: true })
    type("TEST12345")

    expect(button().disabled).toBe(true)
    expect(container.textContent).toContain(
      "conversions.disabled.limitedContacts",
    )
  })

  test("editing the code clears the last answer", () => {
    render()
    act(() =>
      mocks.options?.onSuccess({
        data: { success: false, refusal: "testEventFailed" },
      }),
    )
    expect(container.querySelector('[role="alert"]')).not.toBeNull()

    type("TEST999")
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })
})
