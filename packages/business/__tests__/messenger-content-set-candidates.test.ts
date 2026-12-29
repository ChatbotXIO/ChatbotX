// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ listOnConnectedPages: vi.fn() }))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {},
  and: vi.fn(),
  eq: vi.fn(),
  ilike: vi.fn(),
  inArray: vi.fn(),
  sql: vi.fn(),
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  messengerMessageTemplateModel: {},
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  messengerMessageTemplateRepository: {
    listOnConnectedPages: mocks.listOnConnectedPages,
  },
}))

const { messengerMessageTemplateService } = await import(
  "../src/messenger-message-template/service"
)

const row = (templateName: string, language: string, setName: string) => ({
  templateName,
  language,
  setName,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listOnConnectedPages.mockResolvedValue([{ templateId: "1" }])
})

describe("messengerMessageTemplateService.listContentSetCandidates", () => {
  test("reads once for any number of rows, scoped to the workspace and to approved templates", async () => {
    const rows = [
      row("promo", "vi", "Tết"),
      row("promo", "vi", "Trung thu"),
      row("sale", "en_US", "Tết"),
    ]

    const candidates =
      await messengerMessageTemplateService.listContentSetCandidates({
        workspaceId: "ws-1",
        rows,
      })

    expect(mocks.listOnConnectedPages).toHaveBeenCalledOnce()
    expect(mocks.listOnConnectedPages).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      templates: [
        { name: "promo", language: "vi" },
        { name: "sale", language: "en_US" },
      ],
      status: "APPROVED",
      limit: expect.any(Number),
    })
    expect(candidates).toEqual([{ templateId: "1" }])
  })

  test("more copies than the bound is a 422, never a silent cut", async () => {
    mocks.listOnConnectedPages.mockImplementation(
      async ({ limit }: { limit: number }) =>
        Array.from({ length: limit }, (_, index) => ({
          templateId: `${index}`,
        })),
    )

    await expect(
      messengerMessageTemplateService.listContentSetCandidates({
        workspaceId: "ws-1",
        rows: [row("promo", "vi", "Tết")],
      }),
    ).rejects.toMatchObject({ code: "validation", field: "contentSets" })
  })
})
