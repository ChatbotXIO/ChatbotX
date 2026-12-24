// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import type { ReactNode } from "react"
import { act, Suspense } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdminWorkspacesTable } from "@/features/admin-workspaces/admin-workspaces-table"
import type { ListAdminWorkspacesResponse } from "@/features/admin-workspaces/queries"
import messages from "../messages/en.json"

const mocks = vi.hoisted(() => ({
  bindCancel: vi.fn(),
  execute: vi.fn(),
  refresh: vi.fn(),
  toastError: vi.fn(),
  options: undefined as unknown,
}))

vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, options: unknown) => {
    mocks.options = options
    return { execute: mocks.execute, isPending: false }
  },
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}))
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }))
vi.mock(
  "@/features/admin-workspaces/actions/workspace-deletion.action",
  () => ({
    scheduleAdminWorkspaceDeletionAction: { bind: vi.fn() },
    cancelAdminWorkspaceDeletionAction: { bind: mocks.bindCancel },
  }),
)
vi.mock(
  "@/enterprise/features/admin-workspaces/create-admin-workspace-dialog",
  () => ({ CreateAdminWorkspaceDialog: () => null }),
)
vi.mock("@chatbotx.io/ui/hooks/use-data-table", () => ({
  useDataTable: (options: unknown) => ({ table: options }),
}))
vi.mock("@chatbotx.io/ui/components/data-table/data-table-toolbar", () => ({
  DataTableToolbar: () => null,
}))
type Cell = (context: { row: { original: unknown } }) => ReactNode
vi.mock("@chatbotx.io/ui/components/data-table/data-table", () => ({
  DataTable: ({
    table,
  }: {
    table: { data: unknown[]; columns: { id: string; cell: Cell }[] }
  }) =>
    table.columns.map(({ id, cell }) => (
      <div data-column={id} key={id}>
        {cell({ row: { original: table.data[0] } })}
      </div>
    )),
}))

type UndoOptions = {
  onSuccess: () => void
  onError: (result: { error: { serverError?: string } }) => void
}

type Row = ListAdminWorkspacesResponse["data"][number]

const row = (overrides: Partial<Row> = {}): Row => ({
  id: "ws-1",
  name: "Acme Shop",
  ownerId: "owner-1",
  ownerName: "Ann",
  ownerEmail: "ann@example.com",
  tenantId: "1",
  tenantName: "Root",
  createdAt: new Date(2026, 0, 1),
  supportAccessUntil: null,
  scheduledDeletionAt: null,
  purgeStartedAt: null,
  ...overrides,
})

const DEADLINE = new Date(2026, 11, 25, 10, 30)

describe("AdminWorkspacesTable deletion", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.clearAllMocks()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = async (data: Row, consentRequired = true) => {
    const promises = Promise.resolve<[ListAdminWorkspacesResponse]>([
      { data: [data], pageCount: 1 },
    ])
    await act(async () =>
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <Suspense>
            <AdminWorkspacesTable
              canCreateWorkspace={false}
              consentRequired={consentRequired}
              promises={promises}
            />
          </Suspense>
        </NextIntlClientProvider>,
      ),
    )
  }

  const column = (id: string) =>
    container.querySelector(`[data-column="${id}"]`)?.textContent ?? ""

  test("offers Delete without support access, and hides only the support button", async () => {
    await render(row())

    expect(column("actions")).toBe("Delete")
    expect(column("name")).toBe("Acme Shop")
  })

  test("offers both when support access is available", async () => {
    await render(row(), false)

    expect(column("actions")).toBe("Open as supportDelete")
  })

  test("shows when a scheduled workspace is deleted and offers Undo", async () => {
    await render(row({ scheduledDeletionAt: DEADLINE }))

    expect(column("name")).toContain("Deletion scheduled")
    expect(column("name")).toContain("December 25, 2026")
    expect(column("name")).toContain("10:30")
    expect(column("actions")).toBe("Undo")

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-column="actions"] button')
        ?.click(),
    )
    expect(mocks.bindCancel).toHaveBeenCalledWith(null, "ws-1")
    expect(mocks.execute).toHaveBeenCalledWith()
  })

  test.each([
    [{ serverError: "Too late" }, "Too late"],
    [{}, messages.platformAdmin.workspaces.deletionRequestFailed],
  ])("a failed Undo says why and refreshes the row (%o)", async (error, shown) => {
    await render(row({ scheduledDeletionAt: DEADLINE }))

    act(() => (mocks.options as UndoOptions).onError({ error }))

    expect(mocks.toastError).toHaveBeenCalledWith(shown)
    expect(mocks.refresh).toHaveBeenCalledTimes(1)
  })

  test("a successful Undo refreshes the list", async () => {
    await render(row({ scheduledDeletionAt: DEADLINE }))

    act(() => (mocks.options as UndoOptions).onSuccess())

    expect(mocks.refresh).toHaveBeenCalledTimes(1)
  })

  test("offers no deletion button once the purge has started", async () => {
    await render(
      row({ scheduledDeletionAt: DEADLINE, purgeStartedAt: DEADLINE }),
    )

    expect(column("name")).toContain("Workspace deletion is in progress.")
    expect(column("actions")).toBe("")
  })
})
