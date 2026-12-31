// @vitest-environment node
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  LegalPagesIncompleteException,
  legalPagesDomainRequiredException,
  legalPagesNotAvailableException,
  legalPagesNotPublishedException,
} from "@chatbotx.io/business/tenant-legal-pages"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  service: { update: vi.fn(), preview: vi.fn() },
  returnValidationErrors: vi.fn((_schema: unknown, errors: unknown) => {
    throw Object.assign(new Error("validation"), { validationErrors: errors })
  }),
}))
vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business/tenant-legal-pages", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/business/tenant-legal-pages")
  >()),
  tenantLegalPagesService: mocks.service,
}))
vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.inputSchema = () => chain
  chain.action = (handler: unknown) => handler
  return { platformAdminActionClient: chain }
})
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("next-safe-action", () => ({
  returnValidationErrors: mocks.returnValidationErrors,
}))

const { updateLegalPagesAction } = await import(
  "../src/enterprise/features/legal-pages/actions/update-legal-pages.action"
)
const { previewLegalPagesAction } = await import(
  "../src/enterprise/features/legal-pages/actions/preview-legal-pages.action"
)

type Handler = (props: {
  ctx: { user: { id: string } }
  parsedInput: unknown
}) => Promise<unknown>
const update = updateLegalPagesAction as unknown as Handler
const preview = previewLegalPagesAction as unknown as Handler
const ctx = { user: { id: "owner-1" } }

const rejection = async (run: Promise<unknown>) =>
  (await run.then(
    () => null,
    (error: unknown) => error,
  )) as (Error & { validationErrors?: unknown }) | null

beforeEach(() => {
  vi.clearAllMocks()
})

describe("updateLegalPagesAction", () => {
  test("runs for the signed-in owner's tenant and returns the fresh state", async () => {
    mocks.service.update.mockResolvedValue({ published: true })
    const input = { contactEmail: "legal@example.com", published: true }

    const result = await update({ ctx, parsedInput: input })

    expect(result).toEqual({ published: true })
    expect(mocks.service.update).toHaveBeenCalledWith({
      scope: { kind: "owner", ownerId: "owner-1" },
      input,
    })
  })

  test("shows each missing detail on its own field", async () => {
    mocks.service.update.mockRejectedValue(
      new LegalPagesIncompleteException(["contactEmail", "legalName"]),
    )

    const error = await rejection(update({ ctx, parsedInput: {} }))

    expect(error?.validationErrors).toEqual({
      contactEmail: { _errors: ["contactEmailRequired"] },
      legalName: { _errors: ["legalNameRequired"] },
    })
  })

  test("shows only the detail that is missing", async () => {
    mocks.service.update.mockRejectedValue(
      new LegalPagesIncompleteException(["contactEmail"]),
    )

    const error = await rejection(update({ ctx, parsedInput: {} }))

    expect(error?.validationErrors).toEqual({
      contactEmail: { _errors: ["contactEmailRequired"] },
    })
  })

  test("shows a missing domain on the publish switch", async () => {
    mocks.service.update.mockRejectedValue(legalPagesDomainRequiredException())

    const error = await rejection(update({ ctx, parsedInput: {} }))

    expect(error?.validationErrors).toEqual({
      published: { _errors: ["domainRequired"] },
    })
  })

  test("shows linking before publishing on the link choice", async () => {
    mocks.service.update.mockRejectedValue(legalPagesNotPublishedException())

    const error = await rejection(
      update({ ctx, parsedInput: { linkedOnSignUp: true } }),
    )

    expect(error?.validationErrors).toEqual({
      linkedOnSignUp: { _errors: ["notPublished"] },
    })
  })

  test.each([
    ["an account without legal pages", legalPagesNotAvailableException()],
    ["an unexpected failure", new Error("db down")],
    ["another client-facing error", new ChatbotXException("nope", "other")],
  ])("leaves %s to the generic error handling", async (_name, failure) => {
    mocks.service.update.mockRejectedValue(failure)

    expect(await rejection(update({ ctx, parsedInput: {} }))).toBe(failure)
    expect(mocks.returnValidationErrors).not.toHaveBeenCalled()
  })
})

describe("previewLegalPagesAction", () => {
  test("renders for the signed-in owner's tenant with the values on screen", async () => {
    const document = { title: "Terms", sections: [] }
    mocks.service.preview.mockResolvedValue(document)
    const input = { document: "terms", legalName: "Banana" }

    expect(await preview({ ctx, parsedInput: input })).toBe(document)
    expect(mocks.service.preview).toHaveBeenCalledWith({
      scope: { kind: "owner", ownerId: "owner-1" },
      input,
    })
  })
})
