// @vitest-environment node
import { isValidElement } from "react"
import { beforeEach, describe, expect, test, vi } from "vitest"

const SECRET = "seeded-secret-value"

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  listThreads: vi.fn(),
  updateSmtp: vi.fn(),
  listWebchats: vi.fn(),
  findWebchat: vi.fn(),
  findWorkspace: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  flowService: { listPublishedOptions: vi.fn(async () => []) },
  inboxService: { find: vi.fn(async () => ({ markReadOnOutbound: false })) },
  inboxTeamService: { listByWorkspace: vi.fn(async () => []) },
  instagramIntegrationService: { listByWorkspaceId: mocks.list },
  integrationSmtpService: { update: mocks.updateSmtp },
  integrationThreadsService: { listByWorkspaceId: mocks.listThreads },
  integrationWebchatService: {
    list: mocks.listWebchats,
    findByIdForWorkspace: mocks.findWebchat,
  },
  messengerIntegrationService: { listByWorkspaceIdOrId: mocks.list },
  telegramIntegrationService: { listByWorkspace: mocks.list },
  tagService: { listActive: vi.fn(async () => []) },
  userService: { recordConnectionAuthorization: vi.fn() },
  workspaceMemberService: { listByWorkspaceId: vi.fn(async () => []) },
  workspaceService: { findById: mocks.findWorkspace },
  zaloIntegrationService: { listByWorkspace: mocks.list },
}))
vi.mock("@chatbotx.io/business/ai-platform", () => ({
  aiPlatformWorkspaceService: {
    getStatus: vi.fn(async () => ({ enabled: false, models: [] })),
  },
}))
vi.mock("@chatbotx.io/business/workspace-member/predicates", () => ({
  isWorkspaceAdminMember: vi.fn(),
}))
vi.mock("@/features/ai-agents/ai-agent-table", () => ({
  AIAgentsTable: () => null,
}))
vi.mock("@/features/ai-agents/lib/load-action-options", () => ({
  loadAllActionOptions: vi.fn(async () => []),
}))
vi.mock("@/features/ai-agents/queries", () => ({ listAIAgents: vi.fn() }))
vi.mock("@/features/ai-agents/schema/query", () => ({
  listAIAgentsRequest: { parse: () => ({}) },
}))
vi.mock("@/features/ai-hub/ai-hub-breadcrumb", () => ({ AITab: () => null }))
vi.mock("@/features/integration-openai-compatible/queries", () => ({
  listIntegrationOpenaiCompatible: vi.fn(async () => []),
}))
vi.mock(
  "@/features/integration-webchat/components/update-webchat-form",
  () => ({
    UpdateWebchatForm: () => null,
  }),
)
vi.mock("@/features/templates/components/locked-editor-guard", () => ({
  LockedEditorGuard: () => null,
}))
vi.mock("@/lib/auth/require-workspace-permission", () => ({
  requireWorkspacePermission: vi.fn(),
  resolveGuardedWorkspaceId: vi.fn(async () => "3"),
}))
vi.mock("@chatbotx.io/database/client", () => ({ findOrFail: vi.fn() }))
vi.mock("@/lib/auth/utils", () => ({
  assertCurrentUserCanAccessChatbot: vi.fn(),
}))
vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (fn: unknown) => fn
  return { workspaceActionClient: chain }
})
vi.mock("@/features/integration-smtp/lib/prepare-smtp-auth", () => ({
  prepareSmtpAuth: vi.fn(async () => ({ auth: {} })),
}))
vi.mock("@/features/integration-smtp/schema/mutation", () => ({
  updateSmtpRequest: {},
}))

const { listIntegrationMessengers } = await import(
  "@/features/integration-messenger/queries"
)
const { listIntegrationInstagrams } = await import(
  "@/features/integration-instagram/queries"
)
const { listIntegrationZalo } = await import(
  "@/features/integration-zalo/queries"
)
const { listIntegrationTelegrams } = await import(
  "@/features/integration-telegram/queries"
)
const { listIntegrationThreads } = await import(
  "@/features/integration-threads/queries"
)
const { updateSmtpAction } = await import(
  "@/features/integration-smtp/actions/update-smtp.action"
)

const { listIntegrationWebchats } = await import(
  "@/features/integration-webchat/queries"
)
const { default: WebchatEditPage } = await import(
  "@/app/space/[workspaceId]/webchats/[id]/edit/page"
)
const { default: AIAgentsPage } = await import(
  "@/app/space/[workspaceId]/(ai)/ai-agents/page"
)

/** The first value passed as prop `name` anywhere in a rendered element tree. */
function findProp(node: unknown, name: string): unknown {
  if (Array.isArray(node)) {
    return node.map((child) => findProp(child, name)).find(Boolean)
  }
  if (!isValidElement<Record<string, unknown>>(node)) {
    return
  }
  return node.props[name] ?? findProp(node.props.children, name)
}

const webchat = {
  id: "1",
  inboxId: "2",
  workspaceId: "3",
  name: "Chat",
  enable: true,
  authorizedDomains: ["example.com"],
  brandColor: "#000000",
  updatedAt: new Date(0),
  auth: { apiKey: SECRET },
}
const { auth: _auth, ...webchatWithoutAuth } = webchat

const row = {
  id: "1",
  inboxId: "2",
  workspaceId: "3",
  name: "Channel",
  tokenRefreshError: null,
  auth: { accessToken: SECRET, clientSecret: SECRET },
  capiAccessToken: SECRET,
}

beforeEach(() => {
  mocks.list.mockResolvedValue([row])
  mocks.listThreads.mockResolvedValue({ data: [row] })
  mocks.listWebchats.mockResolvedValue({ data: [webchat], pageCount: 1 })
  mocks.findWebchat.mockResolvedValue(webchat)
  mocks.findWorkspace.mockResolvedValue({
    id: "3",
    token: SECRET,
    smartResponseDelaySeconds: 5,
  })
  mocks.updateSmtp.mockResolvedValue({ ...row, inboundToken: SECRET })
})

describe("channel settings lists never return credentials", () => {
  test.each([
    ["messenger", () => listIntegrationMessengers({ workspaceId: "3" })],
    ["instagram", () => listIntegrationInstagrams({ workspaceId: "3" })],
    ["zalo", () => listIntegrationZalo({ where: { workspaceId: "3" } })],
    [
      "telegram",
      () => listIntegrationTelegrams({ where: { workspaceId: "3" } }),
    ],
    ["threads", () => listIntegrationThreads({ workspaceId: "3" })],
  ])("%s", async (_channel, load) => {
    const { data } = await load()

    expect(data[0]).toMatchObject({ id: "1", name: "Channel" })
    expect(JSON.stringify(data)).not.toContain(SECRET)
  })
})

test("updating SMTP does not send the stored passwords back", async () => {
  const run = updateSmtpAction as unknown as (
    props: unknown,
  ) => Promise<unknown>
  const result = await run({
    bindArgsParsedInputs: ["3", "1"],
    ctx: { user: { id: "9" } },
    parsedInput: {},
  })

  expect(mocks.updateSmtp).toHaveBeenCalledOnce()
  expect(result).toBeUndefined()
})

describe("webchat settings never receive the auth column", () => {
  test("list", async () => {
    const result = await listIntegrationWebchats({ workspaceId: "3" })

    expect(result).toStrictEqual({ data: [webchatWithoutAuth], pageCount: 1 })
  })

  test("edit form", async () => {
    const page = await WebchatEditPage({
      params: Promise.resolve({ workspaceId: "3", id: "1" }),
    })

    expect(findProp(page, "integrationWebchat")).toStrictEqual(
      webchatWithoutAuth,
    )
    expect(JSON.stringify(page)).not.toContain(SECRET)
  })
})

test("the AI Agents page does not send the workspace token", async () => {
  const page = await AIAgentsPage({
    params: Promise.resolve({ workspaceId: "3" }),
    searchParams: Promise.resolve({}),
  })
  const sent = await findProp(page, "promises")

  expect(sent).toEqual(
    expect.arrayContaining([{ smartResponseDelaySeconds: 5 }]),
  )
  expect(JSON.stringify([page, sent])).not.toContain(SECRET)
})
