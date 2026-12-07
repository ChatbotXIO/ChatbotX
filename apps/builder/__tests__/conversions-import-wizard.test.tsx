// @vitest-environment jsdom

import type { ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

type Options = { onSuccess: (args: { data?: unknown }) => void }

const mocks = vi.hoisted(() => ({
  optionsByCall: [] as Options[],
  execute: vi.fn(),
  bind: vi.fn(),
  previewStatus: { value: undefined as string | undefined },
  previewCounts: { value: { matched: 2 } as Record<string, number> },
  toastError: vi.fn(),
  onFile: { value: null as null | ((file: unknown) => void) },
  onDestination: { value: null as null | ((key: string) => void) },
  mapping: {
    settings: null as null | { columnMap: Record<string, string> },
    change: null as null | ((settings: unknown) => void),
  },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}))
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: mocks.toastError },
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, options: Options) => {
    mocks.optionsByCall.push(options)
    return { execute: mocks.execute, isPending: false }
  },
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@chatbotx.io/ui/components/ui/dialog", () => ({
  Dialog: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogDescription: ({ children }: { children: ReactNode }) => (
    <p>{children}</p>
  ),
  DialogFooter: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogHeader: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}))
vi.mock("@/features/conversions/actions/import", () => ({
  startConversionImportAction: { bind: mocks.bind },
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useInvalidateImports: () => vi.fn(),
}))
vi.mock("@/features/conversions/hooks/use-sources", () => ({
  useConversionImport: () => ({
    data: mocks.previewStatus.value
      ? {
          status: mocks.previewStatus.value,
          countsByReason: mocks.previewCounts.value,
        }
      : undefined,
  }),
}))
vi.mock("@/features/conversions/components/import-file-step", () => ({
  ImportFileStep: ({
    onFile,
    onDestinationChange,
  }: {
    onFile: (file: unknown) => void
    onDestinationChange: (key: string) => void
  }) => {
    mocks.onFile.value = onFile
    mocks.onDestination.value = onDestinationChange
    return <div>file step</div>
  },
}))
vi.mock("@/features/conversions/components/import-mapping-step", () => ({
  ImportMappingStep: ({
    settings,
    onChange,
  }: {
    settings: { columnMap: Record<string, string> }
    onChange: (settings: unknown) => void
  }) => {
    mocks.mapping.settings = settings
    mocks.mapping.change = onChange
    return <div>map step</div>
  },
}))
vi.mock("@/features/conversions/components/import-preview-step", () => ({
  ImportPreviewStep: () => <div>preview step</div>,
}))

const { ImportWizardDialog } = await import(
  "@/features/conversions/components/import-wizard-dialog"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const access = makeConversionsAccess()
const file = {
  fileId: "9",
  fileName: "sales.csv",
  headers: ["PSID", "Time", "Event"],
  suggestedColumnMap: { psid: "PSID", eventTime: "Time", eventName: "Event" },
}

describe("the import wizard", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    mocks.optionsByCall = []
    mocks.previewStatus.value = undefined
    mocks.previewCounts.value = { matched: 2 }
    mocks.bind.mockReturnValue("bound")
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (
    imports: Parameters<typeof ImportWizardDialog>[0]["imports"] = [],
    overrides: Partial<typeof access> = {},
  ) =>
    act(() =>
      root.render(
        <ConversionsAccessProvider access={{ ...access, ...overrides }}>
          <ImportWizardDialog imports={imports} onClose={vi.fn()} />
        </ConversionsAccessProvider>,
      ),
    )
  const buttons = () => Array.from(container.querySelectorAll("button"))
  const named = (text: string) =>
    buttons().find((candidate) => candidate.textContent?.includes(text))
  const toPreview = () => {
    render()
    act(() => {
      mocks.onFile.value?.(file)
      mocks.onDestination.value?.("meta:messenger:1")
    })
    act(() => named("actions.next")?.click())
    act(() => named("conversions.imports.previewButton")?.click())
  }

  test("the preview is asked for with the import's own settings, as a dry run", () => {
    toPreview()

    expect(mocks.execute).toHaveBeenCalledWith({
      fileId: "9",
      destinationKey: "meta:messenger:1",
      columnMap: file.suggestedColumnMap,
      event: undefined,
      currency: undefined,
      allowDuplicates: false,
      dryRun: true,
    })
  })

  test("going back to the same file keeps the mapping the seller edited, and a different file starts it over", () => {
    render()
    act(() => {
      mocks.onFile.value?.(file)
      mocks.onDestination.value?.("meta:messenger:1")
    })
    act(() => named("actions.next")?.click())
    act(() =>
      mocks.mapping.change?.({
        columnMap: { psid: "Time" },
        defaultEvent: "",
        currency: "",
        allowDuplicates: false,
      }),
    )

    act(() => named("actions.back")?.click())
    act(() => named("actions.next")?.click())
    expect(mocks.mapping.settings?.columnMap).toEqual({ psid: "Time" })

    act(() => named("actions.back")?.click())
    act(() =>
      mocks.onFile.value?.({
        fileId: "10",
        fileName: "other.csv",
        headers: ["Phone"],
        suggestedColumnMap: { phone: "Phone" },
      }),
    )
    act(() => named("actions.next")?.click())
    expect(mocks.mapping.settings?.columnMap).toEqual({ phone: "Phone" })
  })

  test("Start stays off while the preview is still running, and turns on only once it completed", () => {
    toPreview()
    act(() =>
      mocks.optionsByCall.at(-2)?.onSuccess({
        data: { success: true, data: { importId: "70" } },
      }),
    )

    mocks.previewStatus.value = "processing"
    render()
    expect(named("conversions.imports.start")?.disabled).toBe(true)

    mocks.previewStatus.value = "failed"
    render()
    expect(named("conversions.imports.start")?.disabled).toBe(true)

    mocks.previewStatus.value = "completed"
    render()
    expect(named("conversions.imports.start")?.disabled).toBe(false)
  })

  test("Start stays off, and says why, when the preview would send no row", () => {
    toPreview()
    act(() =>
      mocks.optionsByCall.at(-2)?.onSuccess({
        data: { success: true, data: { importId: "70" } },
      }),
    )
    mocks.previewStatus.value = "completed"
    mocks.previewCounts.value = { duplicate: 3, invalid: 1 }

    render()

    expect(named("conversions.imports.start")?.disabled).toBe(true)
    expect(container.textContent).toContain(
      "conversions.imports.preview.nothingToSend",
    )
  })

  test("a busy destination is told from the newest imports before anything is uploaded", () => {
    render([
      {
        status: "processing",
        destinationKey: "meta:messenger:1",
        dryRun: false,
      },
    ])
    act(() => {
      mocks.onFile.value?.(file)
      mocks.onDestination.value?.("meta:messenger:1")
    })

    expect(container.textContent).toContain(
      "conversions.imports.blockers.destinationBusy",
    )
  })

  test("a refusal the server answers with is worded in the browser", () => {
    toPreview()
    act(() =>
      mocks.optionsByCall.at(-2)?.onSuccess({
        data: { success: false, refusal: "limitReached" },
      }),
    )

    expect(container.textContent).toContain(
      "conversions.imports.blockers.workspaceBusy",
    )
  })

  test("a member who reaches only some contacts cannot start an import", () => {
    render([], { mustPickContact: true })

    expect(container.textContent).toContain(
      "conversions.disabled.limitedContacts",
    )
    expect(named("actions.next")?.disabled).toBe(true)
  })
})
