// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ listFolders: vi.fn() }))

vi.mock("@/features/folders/queries", () => ({
  listFolders: mocks.listFolders,
}))
vi.mock("@/orpc", () => {
  // A chainable stand-in that records the handler so the test can call it
  // directly with a context, skipping the auth middlewares (covered elsewhere).
  const chain: Record<string, unknown> = {}
  for (const method of ["route", "input", "use", "output"]) {
    chain[method] = () => chain
  }
  chain.handler = (handler: unknown) => handler
  return { authorizedAPI: chain }
})
vi.mock("@/middlewares/auth", () => ({ workspaceAuthorizedMidddleware: {} }))

const { foldersAuthenticatedAPI } = await import(
  "../src/features/folders/api/private"
)

type ListHandler = (args: {
  context: { workspaceMember: { permissions: Record<string, boolean> } }
  input: { workspaceId: string; folderType: string; folderId: null }
}) => Promise<unknown>

const list =
  foldersAuthenticatedAPI.listFoldersAuthenticatedAPI as unknown as ListHandler

const run = (folderType: string, permissions: Record<string, boolean>) =>
  list({
    context: { workspaceMember: { permissions } },
    input: { workspaceId: "1", folderType, folderId: null },
  })

describe("listFolders private gate", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listFolders.mockResolvedValue({ data: [] })
  })

  test("a trigger folder list is FORBIDDEN without `triggers`", async () => {
    await expect(run("trigger", { webhooks: true })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(mocks.listFolders).not.toHaveBeenCalled()
  })

  test("a trigger folder list is allowed with `triggers`", async () => {
    await expect(run("trigger", { triggers: true })).resolves.toEqual({
      data: [],
    })
  })

  test("a tag folder list is open to a member with no section key", async () => {
    await expect(run("tag", {})).resolves.toEqual({ data: [] })
  })
})
