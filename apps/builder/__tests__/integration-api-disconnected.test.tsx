// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { renderWithIntl } from "./admin-license-fixtures"

const mocks = vi.hoisted(() => ({
  listByWorkspace: vi.fn(),
  findWorkspaceIntegration: vi.fn(),
  rotateToken: vi.fn(),
  generateApiChannelToken: vi.fn(),
  auditRecord: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  integrationApiRepository: {
    listByWorkspace: mocks.listByWorkspace,
    findWorkspaceIntegration: mocks.findWorkspaceIntegration,
    rotateToken: mocks.rotateToken,
  },
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  auditService: { record: mocks.auditRecord },
}))
vi.mock("@chatbotx.io/business/workspace-api-token/credentials", () => ({
  generateApiChannelToken: mocks.generateApiChannelToken,
}))
vi.mock("@/lib/auth/utils", () => ({
  assertCurrentUserCanAccessChatbot: vi.fn(),
}))
vi.mock("@/lib/safe-action", () => ({
  workspaceActionClient: {
    bindArgsSchemas: () => ({ action: (handler: unknown) => handler }),
  },
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("../src/features/integration-api/components/api-disconnect", () => ({
  ApiDisconnect: () => <button type="button">Disconnect</button>,
}))
vi.mock(
  "../src/features/integration-api/components/rotate-token-button",
  () => ({
    RotateTokenButton: () => <button type="button">Rotate token</button>,
  }),
)

vi.mock("@/features/inboxes/components/inbox-contact-count", () => ({
  InboxContactCountCell: ({ inboxId }: { inboxId: string }) => (
    <span>contacts of {inboxId}</span>
  ),
}))
vi.mock(
  "@/features/inboxes/components/channel-health/channel-health-sheet",
  () => ({
    ChannelHealthSheet: () => <button type="button">Health</button>,
  }),
)

const { ApiCredentialsCard } = await import(
  "../src/features/integration-api/components/api-credentials-card"
)
const { listIntegrationApis } = await import(
  "../src/features/integration-api/queries"
)
const { rotateApiTokenAction } = await import(
  "../src/features/integration-api/actions/rotate-token.action"
)

const rotate = rotateApiTokenAction as unknown as (props: {
  bindArgsParsedInputs: [string, string]
}) => Promise<{ token: string }>

const row = (status: "connected" | "disconnected") => ({
  id: "1",
  inboxId: "7",
  name: "My API",
  tokenPrefix: "cbx_abc",
  callbackUrl: null,
  enabled: true,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  inbox: { status },
})

let unmount: (() => Promise<void>) | undefined

beforeEach(() => {
  vi.clearAllMocks()
  mocks.generateApiChannelToken.mockResolvedValue({
    token: "new-token",
    tokenHash: "hash",
    tokenPrefix: "prefix",
  })
})

afterEach(async () => {
  await unmount?.()
  unmount = undefined
})

const renderCard = async (connected: boolean) => {
  const { inbox: _inbox, ...fields } = row("connected")
  const rendered = await renderWithIntl(
    <ApiCredentialsCard api={{ ...fields, connected }} />,
  )
  unmount = rendered.unmount
  return rendered.container
}

const buttonLabels = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("button"), (b) => b.textContent)

describe("API channel card", () => {
  test("shows a disconnected channel as disconnected, without rotation", async () => {
    const container = await renderCard(false)

    expect(container.textContent).toContain("Disconnected")
    expect(container.textContent).not.toContain("Enabled")
    expect(container.textContent).toContain("contacts of 7")
    expect(buttonLabels(container)).toEqual(["Health", "Disconnect"])
  })

  test("shows a connected channel as enabled, with rotation", async () => {
    const container = await renderCard(true)

    expect(container.textContent).toContain("Enabled")
    expect(container.textContent).not.toContain("Disconnected")
    expect(buttonLabels(container)).toEqual([
      "Health",
      "Rotate token",
      "Disconnect",
    ])
  })
})

describe("listIntegrationApis", () => {
  test("reports whether each channel's inbox is connected", async () => {
    mocks.listByWorkspace.mockResolvedValue([
      row("disconnected"),
      row("connected"),
    ])

    const { data } = await listIntegrationApis({ workspaceId: "10" })

    expect(data.map((api) => api.connected)).toEqual([false, true])
  })
})

describe("rotateApiTokenAction", () => {
  test("refuses a disconnected channel without writing a token", async () => {
    mocks.findWorkspaceIntegration.mockResolvedValue(row("disconnected"))

    await expect(
      rotate({ bindArgsParsedInputs: ["10", "1"] }),
    ).rejects.toMatchObject({
      message: "composer.issues.inboxDisconnected",
      httpStatusCode: 400,
    })
    expect(mocks.generateApiChannelToken).not.toHaveBeenCalled()
    expect(mocks.rotateToken).not.toHaveBeenCalled()
    expect(mocks.auditRecord).not.toHaveBeenCalled()
  })

  test("hands out no token when the channel disconnects before the write", async () => {
    mocks.findWorkspaceIntegration.mockResolvedValue(row("connected"))
    mocks.rotateToken.mockResolvedValue(null)

    await expect(
      rotate({ bindArgsParsedInputs: ["10", "1"] }),
    ).rejects.toMatchObject({ message: "composer.issues.inboxDisconnected" })
    expect(mocks.auditRecord).not.toHaveBeenCalled()
  })

  test("rotates the token of a connected channel", async () => {
    mocks.findWorkspaceIntegration.mockResolvedValue(row("connected"))
    mocks.rotateToken.mockResolvedValue(row("connected"))

    await expect(
      rotate({ bindArgsParsedInputs: ["10", "1"] }),
    ).resolves.toEqual({ token: "new-token" })
    expect(mocks.rotateToken).toHaveBeenCalledWith({
      id: "1",
      workspaceId: "10",
      tokenHash: "hash",
      tokenPrefix: "prefix",
    })
  })
})
