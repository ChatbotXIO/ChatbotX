// @vitest-environment node
import { readdirSync } from "node:fs"
import { resolve } from "node:path"
import { beforeEach, describe, expect, test, vi } from "vitest"

const DENIED = new Error("NEXT_HTTP_ERROR_FALLBACK;404")

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  read: vi.fn(async () => ({ data: [] })),
}))

vi.mock("@/lib/auth/require-workspace-permission", () => ({
  resolveGuardedWorkspaceId: mocks.guard,
}))
vi.mock("@/features/ai-agents/queries", () => ({ listAIAgents: mocks.read }))
vi.mock("@/features/integration-openai-compatible/queries", () => ({
  listIntegrationOpenaiCompatible: mocks.read,
}))
vi.mock("@/features/ai-files/queries", () => ({
  listAIFiles: mocks.read,
  getAIFile: mocks.read,
}))
vi.mock("@/features/ai-functions/queries", () => ({
  listAIFunctions: mocks.read,
}))
vi.mock("@/features/ai-mcp-servers/queries", () => ({
  listAIMcpServers: mocks.read,
}))
vi.mock("@chatbotx.io/business", () => ({
  customFieldService: { list: mocks.read },
  flowService: { listPublishedOptions: mocks.read },
  inboxTeamService: { listByWorkspace: mocks.read },
  tagService: { listActive: mocks.read },
  workspaceMemberService: { listByWorkspaceId: mocks.read },
  workspaceService: { findById: mocks.read },
}))

vi.mock("@/features/ai-agents/ai-agent-table", () => ({
  AIAgentsTable: () => null,
}))
vi.mock("@/features/ai-agents/lib/load-action-options", () => ({
  loadAllActionOptions: mocks.read,
}))
vi.mock("@/features/ai-files/ai-files-table", () => ({ default: () => null }))
vi.mock("@/features/ai-files/components/ai-file-detail", () => ({
  AIFileDetail: () => null,
}))
vi.mock("@/features/ai-files/components/test-query/test-query-page", () => ({
  TestQueryPage: () => null,
}))
vi.mock("@/features/ai-functions/ai-functions-table", () => ({
  AIFunctionsTable: () => null,
}))
vi.mock("@/features/ai-mcp-servers/ai-mcp-servers-table", () => ({
  AIMcpServersTable: () => null,
}))
vi.mock("@/features/ai-hub/ai-hub-breadcrumb", () => ({ AITab: () => null }))
vi.mock("@/features/templates/components/lock-context", () => ({
  LockedIdsProvider: () => null,
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))

const GROUP = "../src/app/space/[workspaceId]/(ai)"

const PAGES = {
  "ai-agents/page.tsx": () =>
    import("../src/app/space/[workspaceId]/(ai)/ai-agents/page"),
  "ai-files/[aiFileId]/page.tsx": () =>
    import("../src/app/space/[workspaceId]/(ai)/ai-files/[aiFileId]/page"),
  "ai-files/page.tsx": () =>
    import("../src/app/space/[workspaceId]/(ai)/ai-files/page"),
  "ai-files/test-query/page.tsx": () =>
    import("../src/app/space/[workspaceId]/(ai)/ai-files/test-query/page"),
  "ai-functions/page.tsx": () =>
    import("../src/app/space/[workspaceId]/(ai)/ai-functions/page"),
  "ai-mcp-servers/page.tsx": () =>
    import("../src/app/space/[workspaceId]/(ai)/ai-mcp-servers/page"),
}

beforeEach(() => {
  mocks.guard.mockReset().mockRejectedValue(DENIED)
  mocks.read.mockClear()
})

test("every page of the AI group is covered here", () => {
  const pages = readdirSync(resolve(import.meta.dirname, GROUP), {
    recursive: true,
    encoding: "utf8",
  }).filter((path) => path.endsWith("page.tsx"))

  expect(pages.sort()).toEqual(Object.keys(PAGES).sort())
})

// Next renders a page even when its layout answers 404, so the layout's guard
// alone does not keep the page's data out of the response.
describe("AI pages check access before reading", () => {
  test.each(Object.entries(PAGES))("%s", async (_path, load) => {
    const page = await load()
    const { default: Page } = page
    const params = Promise.resolve({ workspaceId: "3", aiFileId: "7" })

    await expect(
      Page({ params, searchParams: Promise.resolve({}) }),
    ).rejects.toBe(DENIED)
    expect(mocks.guard).toHaveBeenCalledWith(params, "flows")
    expect(mocks.read).not.toHaveBeenCalled()
    // Metadata would read outside the check above.
    expect(page).not.toHaveProperty("generateMetadata")
  })
})
