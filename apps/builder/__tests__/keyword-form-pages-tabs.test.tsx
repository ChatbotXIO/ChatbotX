// @vitest-environment node

import type { ReactElement } from "react"
import { describe, expect, test, vi } from "vitest"

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound")
  },
}))
vi.mock("@/features/automated-response/queries", () => ({
  findAutomatedResponse: vi.fn(async () => ({ id: "5" })),
}))
vi.mock("@/features/automated-response/create-automated-response-form", () => ({
  CreateAutomatedResponseForm: () => null,
}))
vi.mock("@/features/automated-response/edit-automated-response-form", () => ({
  default: () => null,
}))
vi.mock("@/features/templates/components/locked-editor-guard", () => ({
  LockedEditorGuard: () => null,
}))
vi.mock("@/features/automated-response/keywords-tab", () => ({
  KeywordsTab: () => null,
}))

const { KeywordsCard } = await import(
  "@/features/automated-response/keywords-card"
)
const { default: ContactCreatePage } = await import(
  "../src/app/space/[workspaceId]/automated-responses/create/page"
)
const { default: ContactEditPage } = await import(
  "../src/app/space/[workspaceId]/automated-responses/[id]/edit/page"
)
const { default: PageCreatePage } = await import(
  "../src/app/space/[workspaceId]/page-automated-responses/create/page"
)
const { default: PageEditPage } = await import(
  "../src/app/space/[workspaceId]/page-automated-responses/[id]/edit/page"
)

const params = Promise.resolve({ workspaceId: "1", id: "5" })
const searchParams = Promise.resolve({ folderId: null })

/** The type of the keyword card the page is wrapped in. */
const cardTypeOf = async (page: Promise<unknown>) => {
  const card = (await page) as ReactElement<{ activeType: string }>
  expect(card.type).toBe(KeywordsCard)
  return card.props.activeType
}

describe("keyword create and edit pages", () => {
  test.each([
    [
      "Contact create",
      () => ContactCreatePage({ params, searchParams }),
      "inbound",
    ],
    ["Contact edit", () => ContactEditPage({ params }), "inbound"],
    ["Page create", () => PageCreatePage({ params, searchParams }), "outbound"],
    ["Page edit", () => PageEditPage({ params }), "outbound"],
  ])("%s sits in its type's keyword card", async (_name, render, type) => {
    expect(await cardTypeOf(render())).toBe(type)
  })
})
