// @vitest-environment jsdom

import { conversionImportRowCodes } from "@chatbotx.io/business/meta-conversions/import-error-table"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import en from "../messages/en.json"

const mocks = vi.hoisted(() => ({
  item: { value: null as Record<string, unknown> | null },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useFormatter: () => ({ number: String }),
}))
vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/hooks/use-sources", () => ({
  useConversionImport: () => ({ data: mocks.item.value }),
}))
vi.mock("@chatbotx.io/ui/components/ui/sheet", () => ({
  Sheet: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SheetContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  SheetHeader: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  SheetTitle: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  SheetDescription: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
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

const { importCountLines, importGroupByCode, importGroupLabelKey } =
  await import("@/features/conversions/lib/import-count-lines")
const { ImportDetailDrawer } = await import(
  "@/features/conversions/components/import-detail-drawer"
)

const rowError = (code: string, row: number) => ({
  row,
  code,
  reason: "English",
})

describe("importCountLines", () => {
  test("every stable row error code is counted under a line of its own table", () => {
    expect(Object.keys(importGroupByCode).sort()).toEqual(
      [...conversionImportRowCodes].sort(),
    )
  })

  test("every line has a label in the English messages", () => {
    for (const key of Object.values(importGroupLabelKey)) {
      const found = key
        .split(".")
        .reduce<unknown>(
          (node, part) => (node as Record<string, unknown> | undefined)?.[part],
          en,
        )
      expect(found, key).toBeTypeOf("string")
    }
  })

  test("rows kept out for different reasons are not all counted as a not valid event", () => {
    const lines = importCountLines({ matched: 1, invalid: 3 }, [
      rowError("eventIdentityRequired", 2),
      rowError("eventIdentityRequired", 3),
      rowError("emailInvalid", 4),
    ])

    expect(lines).toEqual([
      { group: "matched", count: 1 },
      { group: "needsEventId", count: 2 },
      { group: "invalidContact", count: 1 },
    ])
  })

  test("a sample that is cut short (more rows than it keeps) falls back to the outcomes", () => {
    const lines = importCountLines({ matched: 1, invalid: 60 }, [
      rowError("eventIdentityRequired", 2),
    ])

    expect(lines).toEqual([
      { group: "matched", count: 1 },
      { group: "invalid", count: 60 },
    ])
  })

  test("a code a newer server added counts as an invalid row", () => {
    expect(
      importCountLines({ invalid: 1 }, [rowError("rowNewThing", 2)]),
    ).toEqual([{ group: "invalid", count: 1 }])
  })
})

describe("the import detail of a preview", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const item = (dryRun: boolean) => ({
    id: "1",
    fileName: "sales.csv",
    status: "completed",
    dryRun,
    cancelRequested: false,
    totalCount: 3,
    processedCount: 3,
    failedCount: 1,
    countsByReason: { offline: 2, invalid: 1 },
    errorSample: [rowError("eventIdentityRequired", 4)],
  })

  test("a preview says what would be sent, a real import what was sent", () => {
    mocks.item.value = item(true)
    act(() =>
      root.render(<ImportDetailDrawer importId="1" onClose={vi.fn()} />),
    )
    const preview = container.textContent ?? ""

    expect(preview).toContain("conversions.imports.reasons.wouldOffline")
    expect(preview).toContain("conversions.imports.preview.inStoreNote")
    expect(preview).toContain("conversions.imports.groups.needsEventId")
    expect(preview).not.toContain("conversions.imports.reasons.offline")

    mocks.item.value = item(false)
    act(() =>
      root.render(<ImportDetailDrawer importId="1" onClose={vi.fn()} />),
    )
    const real = container.textContent ?? ""

    expect(real).toContain("conversions.imports.reasons.offline")
    expect(real).toContain("conversions.imports.detail.inStoreNote")
    expect(real).not.toContain("wouldOffline")
  })
})
