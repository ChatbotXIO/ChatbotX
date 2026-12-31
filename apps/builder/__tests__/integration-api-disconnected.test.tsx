// @vitest-environment jsdom
import {
  ChatbotXException,
  notFoundException,
} from "@chatbotx.io/business/errors"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { renderWithIntl } from "./admin-license-fixtures"

const mocks = vi.hoisted(() => ({
  listByWorkspace: vi.fn(),
  rotateToken: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  integrationApiRepository: {
    listByWorkspace: mocks.listByWorkspace,
  },
}))
vi.mock("@chatbotx.io/business/integration-api/service", () => ({
  integrationApiService: { rotateToken: mocks.rotateToken },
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
  test("refuses a disconnected channel in the member's language", async () => {
    mocks.rotateToken.mockRejectedValue(
      new ChatbotXException("English refusal", "inboxDisconnected", 400),
    )

    await expect(
      rotate({ bindArgsParsedInputs: ["10", "1"] }),
    ).rejects.toMatchObject({
      message: "composer.issues.inboxDisconnected",
      code: "inboxDisconnected",
      httpStatusCode: 400,
    })
  })

  test("passes any other failure through unchanged", async () => {
    const error = notFoundException("Integration API not found")
    mocks.rotateToken.mockRejectedValue(error)

    await expect(rotate({ bindArgsParsedInputs: ["10", "1"] })).rejects.toBe(
      error,
    )
  })

  test("returns the new token of the workspace's own channel", async () => {
    mocks.rotateToken.mockResolvedValue({ token: "new-token" })

    await expect(
      rotate({ bindArgsParsedInputs: ["10", "1"] }),
    ).resolves.toEqual({ token: "new-token" })
    expect(mocks.rotateToken).toHaveBeenCalledExactlyOnceWith({
      id: "1",
      workspaceId: "10",
    })
  })
})
