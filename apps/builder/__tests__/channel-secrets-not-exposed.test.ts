// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const SECRET = "seeded-secret-value"

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  listThreads: vi.fn(),
  updateSmtp: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  instagramIntegrationService: { listByWorkspaceId: mocks.list },
  integrationSmtpService: { update: mocks.updateSmtp },
  integrationThreadsService: { listByWorkspaceId: mocks.listThreads },
  messengerIntegrationService: { listByWorkspaceIdOrId: mocks.list },
  telegramIntegrationService: { listByWorkspace: mocks.list },
  userService: { recordConnectionAuthorization: vi.fn() },
  zaloIntegrationService: { listByWorkspace: mocks.list },
}))
vi.mock("@chatbotx.io/database/client", () => ({ findOrFail: vi.fn() }))
vi.mock("@chatbotx.io/database/schema", () => ({
  integrationInstagramModel: {},
  integrationMessengerModel: {},
}))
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
