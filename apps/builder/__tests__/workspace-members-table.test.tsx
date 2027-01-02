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

const INTELLIGENCE_KEYS = [
  "editConversationIntelligence",
  "verifyConversationCommitments",
  "viewConversationEvaluations",
  "customizeConversationReports",
  "exportConversationReports",
]

const renderCell = (key: string, permissions: Row["permissions"]) => {
  const column = (captured.columns as ColumnDef<Row>[]).find(
    ({ id }) => id === key,
  )
  const cell = column?.cell as (context: {
    row: { original: Row }
  }) => ReactElement
  return cell({ row: { original: { permissions } } })
}

/** Text of an element tree, tooltip content included (it renders lazily in the DOM). */
const textOf = (node: unknown): string => {
  if (node === null || node === undefined || typeof node === "boolean") {
    return ""
  }
  if (typeof node === "string" || typeof node === "number") {
    return String(node)
  }
  if (Array.isArray(node)) {
    return node.map(textOf).join(" ")
  }
  const { props } = node as { props: { children?: unknown; render?: unknown } }
  return `${textOf(props.render)} ${textOf(props.children)}`
}

const isShownGranted = (key: string, permissions: Row["permissions"]) =>
  renderToStaticMarkup(renderCell(key, permissions)).includes("text-primary")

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
    // `onlyAssignedContacts` is shown inside the contacts column, and the
    // Conversation Intelligence permissions inside one AI Insights column.
    const expected = Object.keys(workspaceMemberPermissionsSchema.shape).filter(
      (key) =>
        key !== "onlyAssignedContacts" && !INTELLIGENCE_KEYS.includes(key),
    )

    expect(ids).toEqual(expect.arrayContaining(expected))
    expect(ids).toContain("conversationIntelligence")
    expect(ids).not.toEqual(expect.arrayContaining(INTELLIGENCE_KEYS))
  })

  test("a super admin's row stored before ads existed shows ads as granted", () => {
    expect(isShownGranted("ads", { superAdmin: true })).toBe(true)
  })

  test("a regular member without the ads key shows ads as not granted", () => {
    expect(isShownGranted("ads", { superAdmin: false, analytics: true })).toBe(
      false,
    )
  })

  test("AI Insights shows granted/total and lists each permission in the tooltip", () => {
    const text = textOf(
      renderCell("conversationIntelligence", {
        superAdmin: false,
        editConversationIntelligence: true,
        verifyConversationCommitments: true,
        customizeConversationReports: true,
      }),
    )

    expect(text).toContain("3/5")
    for (const label of [
      "conversationIntelligence.editIssues",
      "conversationIntelligence.verifyCommitments",
      "conversationIntelligence.viewEvaluations",
      "conversationIntelligence.customizeReports",
      "conversationIntelligence.exportReports",
    ]) {
      expect(text).toContain(label)
    }
  })

  test("AI Insights counts every permission for a super admin's older row", () => {
    expect(
      textOf(renderCell("conversationIntelligence", { superAdmin: true })),
    ).toContain("5/5")
  })
})
