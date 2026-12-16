import { workspaceMemberPermissionsSchema } from "@chatbotx.io/database/partials"
import type { ColumnDef } from "@tanstack/react-table"
import { act, type ReactElement, Suspense } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const captured = vi.hoisted(() => ({ columns: [] as unknown[] }))

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@chatbotx.io/ui/hooks/use-data-table", () => ({
  useDataTable: ({ columns }: { columns: unknown[] }) => {
    captured.columns = columns
    return { table: {} }
  },
}))
vi.mock("@chatbotx.io/ui/components/data-table/data-table", () => ({
  DataTable: () => null,
}))
vi.mock("@/lib/auth/avatar", () => ({ useUserAvatarUrl: () => null }))
vi.mock(
  "../src/features/workspace-members/components/delete-workspace-member",
  () => ({ DeleteWorkspaceMemberDialog: () => null }),
)
vi.mock(
  "../src/features/workspace-members/components/invite-workspace-member",
  () => ({ InviteWorkspaceMemberDialog: () => null }),
)
vi.mock(
  "../src/features/workspace-members/components/update-workspace-member",
  () => ({ UpdateWorkspaceMemberDialog: () => null }),
)

import { WorkspaceMembersTable } from "../src/features/workspace-members/workspace-members-table"

type Row = { permissions: Record<string, boolean> }

const isShownGranted = (key: string, permissions: Row["permissions"]) => {
  const column = (captured.columns as ColumnDef<Row>[]).find(
    ({ id }) => id === key,
  )
  const cell = column?.cell as (context: {
    row: { original: Row }
  }) => ReactElement
  return renderToStaticMarkup(
    cell({ row: { original: { permissions } } }),
  ).includes("text-primary")
}

beforeEach(async () => {
  const root = createRoot(document.createElement("div"))
  await act(() =>
    root.render(
      <Suspense>
        <WorkspaceMembersTable
          promises={Promise.all([
            Promise.resolve({ data: [], pageCount: 0 }),
          ] as never)}
        />
      </Suspense>,
    ),
  )
})

describe("WorkspaceMembersTable", () => {
  test("every permission has a column", () => {
    const ids = (captured.columns as ColumnDef<Row>[]).map(({ id }) => id)
    // `onlyAssignedContacts` is shown inside the contacts column.
    const expected = Object.keys(workspaceMemberPermissionsSchema.shape).filter(
      (key) => key !== "onlyAssignedContacts",
    )

    expect(ids).toEqual(expect.arrayContaining(expected))
  })

  test("a super admin's row stored before ads existed shows ads as granted", () => {
    expect(isShownGranted("ads", { superAdmin: true })).toBe(true)
  })

  test("a regular member without the ads key shows ads as not granted", () => {
    expect(isShownGranted("ads", { superAdmin: false, analytics: true })).toBe(
      false,
    )
  })
})
