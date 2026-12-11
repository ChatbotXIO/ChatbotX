import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  createWithinLimit: vi.fn(),
  delete: vi.fn(),
  list: vi.fn(),
  update: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  workspaceOccasionRepository: mocks,
}))

const { OWN_DATES_LIMIT_CODE, workspaceOccasionService } = await import(
  "../src/workspace-occasion/service"
)

const row = (patch: Record<string, unknown> = {}) => ({
  createdAt: new Date(0),
  day: 5,
  id: "1",
  month: 3,
  name: "Anniversary",
  repeatsYearly: true,
  updatedAt: new Date(0),
  workspaceId: "w1",
  year: null,
  ...patch,
})

const values = (patch: Record<string, unknown> = {}) => ({
  day: 5,
  month: 3,
  name: "Anniversary",
  repeatsYearly: true,
  year: null,
  ...patch,
})

describe("workspaceOccasionService", () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  test("lists only what the repository returns for that workspace, as own dates", async () => {
    mocks.list.mockResolvedValue([row()])

    const result = await workspaceOccasionService.list("w1")

    expect(mocks.list).toHaveBeenCalledWith("w1")
    expect(result).toEqual([
      {
        day: 5,
        id: "1",
        month: 3,
        name: "Anniversary",
        repeatsYearly: true,
        year: null,
      },
    ])
  })

  test("create passes the limit of 50 and trims the name", async () => {
    mocks.createWithinLimit.mockResolvedValue(row())

    await workspaceOccasionService.create({
      values: values({ name: "  Anniversary  " }),
      workspaceId: "w1",
    })

    expect(mocks.createWithinLimit).toHaveBeenCalledWith({
      max: 50,
      values: expect.objectContaining({ name: "Anniversary" }),
      workspaceId: "w1",
    })
  })

  test("create answers 409 when the workspace is at its limit", async () => {
    mocks.createWithinLimit.mockResolvedValue(null)

    await expect(
      workspaceOccasionService.create({ values: values(), workspaceId: "w1" }),
    ).rejects.toMatchObject({ code: OWN_DATES_LIMIT_CODE, httpStatusCode: 409 })
  })

  test.each([
    ["a day the month does not have", { day: 31, month: 4 }, "day"],
    [
      "29 February of a common year",
      { day: 29, month: 2, repeatsYearly: false, year: 2027 },
      "day",
    ],
    [
      "no year on a date that does not repeat",
      { repeatsYearly: false },
      "year",
    ],
    ["an empty name", { name: "   " }, "name"],
  ])("rejects %s with 422 and writes nothing", async (_label, patch, field) => {
    await expect(
      workspaceOccasionService.create({
        values: values(patch),
        workspaceId: "w1",
      }),
    ).rejects.toMatchObject({ field, httpStatusCode: 422 })
    expect(mocks.createWithinLimit).not.toHaveBeenCalled()
  })

  test("a yearly 29 February is accepted", async () => {
    mocks.createWithinLimit.mockResolvedValue(row({ day: 29, month: 2 }))

    await workspaceOccasionService.create({
      values: values({ day: 29, month: 2 }),
      workspaceId: "w1",
    })

    expect(mocks.createWithinLimit).toHaveBeenCalled()
  })

  test("a yearly date drops a year that was sent with it", async () => {
    mocks.createWithinLimit.mockResolvedValue(row())

    await workspaceOccasionService.create({
      values: values({ year: 2027 }),
      workspaceId: "w1",
    })

    expect(mocks.createWithinLimit.mock.calls[0][0].values.year).toBeNull()
  })

  test("update of a date in another workspace is a 404", async () => {
    mocks.update.mockResolvedValue(null)

    await expect(
      workspaceOccasionService.update({
        id: "9",
        values: values(),
        workspaceId: "w2",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })

  test("delete is scoped to the workspace and never throws for a missing date", async () => {
    mocks.delete.mockResolvedValue(false)

    await workspaceOccasionService.delete({ id: "9", workspaceId: "w1" })

    expect(mocks.delete).toHaveBeenCalledWith({ id: "9", workspaceId: "w1" })
  })
})
