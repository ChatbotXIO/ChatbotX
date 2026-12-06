// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const row = (overrides: Record<string, unknown>) => ({
  id: "1",
  fileName: "sales.csv",
  status: "completed",
  dryRun: false,
  cancelRequested: false,
  destination: null,
  destinationKey: null,
  startedBy: null,
  createdAt: new Date("2026-12-01T10:00:00Z"),
  processedCount: 10,
  totalCount: 10,
  countsByReason: { matched: 7, duplicate: 3 },
  ...overrides,
})

const mocks = vi.hoisted(() => ({
  wizardImports: { value: null as unknown[] | null },
  list: { value: [] as ReturnType<typeof row>[] },
  active: { value: [] as ReturnType<typeof row>[] },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useFormatter: () => ({
    number: (value: number) => String(value),
    dateTime: () => "date",
  }),
}))
vi.mock("nuqs", () => ({
  parseAsString: {},
  useQueryState: () => [null, vi.fn()],
}))
vi.mock("@/features/conversions/hooks/use-sources", () => ({
  useConversionImports: () => ({
    isPending: false,
    isError: false,
    isSuccess: true,
    data: { data: mocks.list.value, pageCount: 1 },
  }),
  useActiveConversionImports: () => ({ imports: mocks.active.value }),
}))
vi.mock("@/features/conversions/lib/access", () => ({
  disabledReasonFor: () => null,
}))
vi.mock(
  "@/features/conversions/components/conversions-access-provider",
  () => ({ useConversionsAccess: () => ({}) }),
)
vi.mock("@/features/conversions/components/disabled-reason-hint", () => ({
  DisabledReasonHint: () => null,
}))
vi.mock("@/features/conversions/components/import-detail-drawer", () => ({
  ImportDetailDrawer: () => null,
}))
vi.mock("@/features/conversions/components/import-status", () => ({
  ImportStatusBadge: () => null,
}))
vi.mock("@/features/conversions/components/import-stop-button", () => ({
  ImportStopButton: () => null,
}))
vi.mock("@/features/conversions/components/section-error", () => ({
  SectionError: () => null,
}))
vi.mock("@/features/conversions/components/import-wizard-dialog", () => ({
  ImportWizardDialog: ({ imports }: { imports: unknown[] }) => {
    mocks.wizardImports.value = imports
    return <div data-testid="wizard" />
  },
}))

const { ImportsSection } = await import(
  "@/features/conversions/components/imports-section"
)

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  mocks.wizardImports.value = null
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("ImportsSection", () => {
  test("a preview reads what would be sent, a real import reads what was sent", () => {
    mocks.list.value = [
      row({ id: "1", dryRun: true }),
      row({ id: "2", dryRun: false }),
    ]

    act(() => root.render(<ImportsSection />))

    const text = container.textContent ?? ""
    expect(text).toContain('conversions.imports.outcome.wouldSend:{"count":7}')
    expect(text).toContain('conversions.imports.outcome.sent:{"count":7}')
  })

  test("a preview words skipped and failed rows as what would happen too", () => {
    mocks.list.value = [
      row({
        dryRun: true,
        countsByReason: { matched: 1, duplicate: 2, invalid: 3 },
      }),
    ]

    act(() => root.render(<ImportsSection />))

    const text = container.textContent ?? ""
    expect(text).toContain('conversions.imports.outcome.wouldSkip:{"count":2}')
    expect(text).toContain('conversions.imports.outcome.wouldFail:{"count":3}')
    expect(text).not.toContain("conversions.imports.outcome.failed")
  })

  test("the new-import wizard is told the active imports, not the first page of the list", () => {
    const running = row({ id: "9", status: "processing" })
    mocks.list.value = [row({ id: "1" })]
    mocks.active.value = [running]

    act(() => root.render(<ImportsSection />))
    const open = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "conversions.imports.new",
    )
    act(() => open?.click())

    expect(mocks.wizardImports.value).toEqual([running])
  })
})
