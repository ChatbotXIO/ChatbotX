// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

// updateFieldsAndCustomFields writes contact + custom-field changes inside
// one transaction, then emits change events. Custom-field events MUST fire
// only after the transaction commits: the trigger worker re-reads the value
// from the DB, so emitting mid-transaction can surface uncommitted or
// rolled-back data. These tests lock the write-inside-tx / emit-after-commit
// ordering.

const localeSeparatorRegex = /[-_]/
const callLog: string[] = []

const mocks = vi.hoisted(() => ({
  findByIdOrFail: vi.fn(),
  findContactInboxByUncached: vi.fn(),
  contactUpdate: vi.fn(),
  updateLanguage: vi.fn(),
  setValuesInTransaction: vi.fn(),
  emitCustomFieldChanges: vi.fn(),
  emitContactInfoChangeEvents: vi.fn(),
  customFieldFindManyByIds: vi.fn(),
  dispatchAuditRecord: vi.fn(),
}))

const txHandle = { __tx: true }

vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecord: (...args: unknown[]) =>
    mocks.dispatchAuditRecord(...args),
}))

vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: {
    findByUncached: mocks.findContactInboxByUncached,
    updateLanguage: mocks.updateLanguage,
  },
}))

vi.mock("../src/contact-custom-field/service", () => ({
  contactCustomFieldService: {
    setValuesInTransaction: (...args: unknown[]) => {
      callLog.push("write")
      return mocks.setValuesInTransaction(...args)
    },
    emitCustomFieldChanges: (...args: unknown[]) => {
      callLog.push("emit-custom-field")
      return mocks.emitCustomFieldChanges(...args)
    },
  },
}))

vi.mock("../src/custom-field/service", () => ({
  customFieldService: { findManyByIds: mocks.customFieldFindManyByIds },
}))

vi.mock("../src/contact-locale", () => ({
  normalizeLanguage: (value: string | null | undefined) =>
    value?.split(localeSeparatorRegex)[0]?.toLowerCase(),
  normalizeStoredTimezone: (value: unknown) => value,
}))

vi.mock("./contact-info-changes", () => ({
  emitContactInfoChangeEvents: (...args: unknown[]) => {
    callLog.push("emit-contact-info")
    return mocks.emitContactInfoChangeEvents(...args)
  },
}))

vi.mock("../src/contact/contact-info-changes", () => ({
  emitContactInfoChangeEvents: (...args: unknown[]) => {
    callLog.push("emit-contact-info")
    return mocks.emitContactInfoChangeEvents(...args)
  },
}))

vi.mock("./service", () => ({
  contactService: {
    findByIdOrFail: mocks.findByIdOrFail,
    updateWithInfo: (...args: unknown[]) => {
      callLog.push("contact-update")
      return mocks.contactUpdate(...args)
    },
  },
}))

vi.mock("../src/contact/service", () => ({
  contactService: {
    findByIdOrFail: mocks.findByIdOrFail,
    updateWithInfo: (...args: unknown[]) => {
      callLog.push("contact-update")
      return mocks.contactUpdate(...args)
    },
  },
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    transaction: async (cb: (tx: unknown) => unknown) => {
      const result = await cb(txHandle)
      callLog.push("commit")
      return result
    },
  },
}))

vi.mock("@chatbotx.io/database/partials", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/database/partials")>()
  return actual
})

const { updateFieldsAndCustomFields } = await import(
  "../src/contact/update-fields"
)

const CTX = { workspaceId: "ws-1", id: "contact-1" }
const updateAsOperator = (input: Record<string, string>) =>
  updateFieldsAndCustomFields(CTX, input, "operatorEntered")

describe("contactService.updateFieldsAndCustomFields — custom-field event ordering", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    callLog.length = 0
    mocks.findByIdOrFail.mockResolvedValue({
      id: "contact-1",
      firstName: null,
      lastName: null,
      gender: null,
      timezone: null,
      phoneNumber: null,
      email: null,
    })
    mocks.findContactInboxByUncached.mockResolvedValue(undefined)
    mocks.customFieldFindManyByIds.mockResolvedValue([
      { id: "1", name: "plan" },
    ])
    mocks.emitCustomFieldChanges.mockResolvedValue(undefined)
    mocks.emitContactInfoChangeEvents.mockResolvedValue(undefined)
  })

  test("writes inside the transaction and emits custom-field changes only after commit", async () => {
    const persisted = [
      {
        customFieldId: "1",
        customFieldName: "plan",
        oldValue: null,
        newValue: "pro",
      },
    ]
    mocks.setValuesInTransaction.mockResolvedValue(persisted)

    await updateAsOperator({
      "1": "pro",
      clientTimezone: "Asia/Ho_Chi_Minh",
    })

    expect(callLog.indexOf("write")).toBeLessThan(callLog.indexOf("commit"))
    expect(callLog.indexOf("emit-custom-field")).toBeGreaterThan(
      callLog.indexOf("commit"),
    )

    expect(mocks.setValuesInTransaction).toHaveBeenCalledWith(
      {
        workspaceId: "ws-1",
        contactId: "contact-1",
        fields: [{ customFieldId: "1", value: "pro" }],
        sourceTimezone: "Asia/Ho_Chi_Minh",
      },
      txHandle,
    )
    expect(mocks.emitCustomFieldChanges).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "contact-1",
      changes: persisted,
    })
    expect(mocks.dispatchAuditRecord).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      action: "update",
      detail: "updated a contact (#contact-1)",
    })
  })

  test("does not touch the custom-field funnel when no custom fields are submitted", async () => {
    await updateAsOperator({ firstName: "Ada" })

    expect(mocks.setValuesInTransaction).not.toHaveBeenCalled()
    expect(mocks.emitCustomFieldChanges).not.toHaveBeenCalled()
    expect(mocks.emitContactInfoChangeEvents).toHaveBeenCalledOnce()
  })

  test("hands the contact write an afterCommit that runs only once the transaction committed", async () => {
    mocks.findByIdOrFail.mockResolvedValue({
      id: "contact-1",
      firstName: "Ada",
      phoneNumber: null,
      email: null,
    })
    const afterCommitRan = vi.fn(() => {
      callLog.push("enqueue-after-commit")
      return Promise.resolve()
    })
    mocks.contactUpdate.mockImplementation((...args: unknown[]) => {
      const register = args[4] as (callback: () => Promise<void>) => void
      register(afterCommitRan)
    })

    await updateAsOperator({ phoneNumber: "+84912345678" })

    expect(afterCommitRan).toHaveBeenCalledOnce()
    expect(callLog.indexOf("enqueue-after-commit")).toBeGreaterThan(
      callLog.indexOf("commit"),
    )
  })

  test("skips contact writes, emits, and audit for an unchanged payload", async () => {
    mocks.findByIdOrFail.mockResolvedValue({
      id: "contact-1",
      firstName: "Ada",
      lastName: "Lovelace",
      gender: "female",
      timezone: "Asia/Ho_Chi_Minh",
      phoneNumber: "84901234567",
      email: "ada@example.com",
    })
    mocks.findContactInboxByUncached.mockResolvedValue({
      id: "contact-inbox-1",
      contactId: "contact-1",
      language: "en",
    })
    mocks.setValuesInTransaction.mockResolvedValue([])

    await updateAsOperator({
      contactInboxId: "contact-inbox-1",
      language: "en_US",
      firstName: "Ada",
      lastName: "Lovelace",
      gender: "female",
      timezone: "Asia/Ho_Chi_Minh",
      phoneNumber: "84901234567",
      email: "ada@example.com",
      "1": "pro",
    })

    expect(mocks.contactUpdate).not.toHaveBeenCalled()
    expect(mocks.updateLanguage).not.toHaveBeenCalled()
    expect(mocks.dispatchAuditRecord).not.toHaveBeenCalled()
    expect(mocks.emitContactInfoChangeEvents).not.toHaveBeenCalled()
    expect(mocks.emitCustomFieldChanges).not.toHaveBeenCalled()
  })

  test("updates, emits, and audits only the changed contact fields", async () => {
    mocks.findByIdOrFail.mockResolvedValue({
      id: "contact-1",
      firstName: "Ada",
      phoneNumber: null,
      email: "ada@example.com",
    })

    await updateAsOperator({
      firstName: "Grace",
      email: "ada@example.com",
    })

    expect(mocks.contactUpdate).toHaveBeenCalledWith(
      CTX,
      { firstName: "Grace" },
      "operatorEntered",
      txHandle,
      expect.any(Function),
    )
    expect(mocks.updateLanguage).not.toHaveBeenCalled()
    expect(mocks.dispatchAuditRecord).toHaveBeenCalledOnce()
    expect(mocks.emitContactInfoChangeEvents).toHaveBeenCalledWith(
      "ws-1",
      "contact-1",
      expect.objectContaining({ firstName: "Ada" }),
      { phoneNumber: null, email: "ada@example.com" },
    )
  })

  describe("a member without the emailAndPhone permission", () => {
    const asRestrictedMember = (input: Record<string, string>) =>
      updateFieldsAndCustomFields(
        { ...CTX, canViewEmailAndPhone: false },
        input,
        "operatorEntered",
      )

    beforeEach(() => {
      mocks.findByIdOrFail.mockResolvedValue({
        id: "contact-1",
        firstName: "Ada",
        phoneNumber: "84901234567",
        email: "ada@example.com",
      })
    })

    test("is rejected when changing the email", async () => {
      await expect(
        asRestrictedMember({ email: "new@example.com" }),
      ).rejects.toMatchObject({ code: "emailAndPhoneForbidden" })
      expect(mocks.contactUpdate).not.toHaveBeenCalled()
    })

    test("is rejected when clearing the phone", async () => {
      await expect(
        asRestrictedMember({ phoneNumber: "" }),
      ).rejects.toMatchObject({ code: "emailAndPhoneForbidden" })
      expect(mocks.contactUpdate).not.toHaveBeenCalled()
    })

    test("is refused even for the unchanged email and phone, so a guess is never confirmed", async () => {
      await expect(
        asRestrictedMember({
          firstName: "Grace",
          email: "ada@example.com",
          phoneNumber: "84901234567",
        }),
      ).rejects.toMatchObject({ code: "emailAndPhoneForbidden" })

      expect(mocks.contactUpdate).not.toHaveBeenCalled()
    })

    test("a caller that is not member-scoped may change the email", async () => {
      await updateAsOperator({ email: "new@example.com" })

      expect(mocks.contactUpdate).toHaveBeenCalledOnce()
    })
  })

  test("updates language and audits when the contact inbox language changed", async () => {
    mocks.findContactInboxByUncached.mockResolvedValue({
      id: "contact-inbox-1",
      contactId: "contact-1",
      language: "vi",
    })

    await updateAsOperator({
      contactInboxId: "contact-inbox-1",
      language: "en_US",
    })

    expect(mocks.updateLanguage).toHaveBeenCalledWith({
      tx: txHandle,
      workspaceId: "ws-1",
      contactId: "contact-1",
      contactInboxId: "contact-inbox-1",
      language: "en",
    })
    expect(mocks.contactUpdate).not.toHaveBeenCalled()
    expect(mocks.dispatchAuditRecord).toHaveBeenCalledOnce()
    expect(mocks.emitContactInfoChangeEvents).not.toHaveBeenCalled()
  })

  test("returns without writes, emits, or audit for an empty payload", async () => {
    await updateAsOperator({})

    expect(mocks.contactUpdate).not.toHaveBeenCalled()
    expect(mocks.updateLanguage).not.toHaveBeenCalled()
    expect(mocks.setValuesInTransaction).not.toHaveBeenCalled()
    expect(mocks.dispatchAuditRecord).not.toHaveBeenCalled()
    expect(mocks.emitContactInfoChangeEvents).not.toHaveBeenCalled()
    expect(mocks.emitCustomFieldChanges).not.toHaveBeenCalled()
  })

  // A2 fix: the old `customFieldService.list({ perPage: 10_000 })` call was
  // silently clamped to 50 by `parsePagination`'s maxLimit, so a workspace
  // with more than 50 custom fields could never update field #51+. The
  // candidate-key + `findManyByIds` approach has no such limit.
  test("writes a custom field beyond the old 50-row clamp (60 fields, field #55)", async () => {
    // Every numeric key the payload carries is a resolution *candidate* —
    // findManyByIds decides which ones are real custom fields, so a
    // workspace with 60 custom fields is exercised by echoing back
    // whichever numeric ids were actually queried.
    mocks.customFieldFindManyByIds.mockImplementation(async ({ ids }) => [
      ...ids.map((id: string) => ({ id, name: `field-${id}` })),
    ])
    mocks.setValuesInTransaction.mockResolvedValue([
      {
        customFieldId: "55",
        customFieldName: "field-55",
        oldValue: null,
        newValue: "value-55",
      },
    ])

    await updateAsOperator({ "55": "value-55" })

    expect(mocks.customFieldFindManyByIds).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      ids: ["55"],
    })
    expect(mocks.setValuesInTransaction).toHaveBeenCalledWith(
      {
        workspaceId: "ws-1",
        contactId: "contact-1",
        fields: [{ customFieldId: "55", value: "value-55" }],
        sourceTimezone: undefined,
      },
      txHandle,
    )
  })

  describe("an explicit blank phone", () => {
    const stored = (phoneNumber: string | null, clearedAt: Date | null) =>
      mocks.findByIdOrFail.mockResolvedValue({
        id: "contact-1",
        firstName: null,
        phoneNumber,
        email: null,
        phoneNumberClearedAt: clearedAt,
      })

    test("reaches the write core even when the phone is already empty, so the clear is recorded", async () => {
      stored("", null)

      await updateAsOperator({ phoneNumber: "" })

      expect(mocks.contactUpdate).toHaveBeenCalledWith(
        CTX,
        { phoneNumber: "" },
        "operatorEntered",
        txHandle,
        expect.any(Function),
      )
    })

    test("is not repeated once the clear is recorded", async () => {
      stored("", new Date())

      await updateAsOperator({ phoneNumber: "" })

      expect(mocks.contactUpdate).not.toHaveBeenCalled()
    })

    test("is not treated as a clear for a customer-provided write", async () => {
      stored("", null)

      await updateFieldsAndCustomFields(
        CTX,
        { phoneNumber: "" },
        "customerProvided",
      )

      expect(mocks.contactUpdate).not.toHaveBeenCalled()
    })
  })
})

describe("updateFieldsAndCustomFields: fullName", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    callLog.length = 0
    mocks.findByIdOrFail.mockResolvedValue({
      id: "contact-1",
      firstName: "Bence",
      lastName: "Nagy",
      displayName: null,
      gender: null,
      timezone: null,
      phoneNumber: null,
      email: null,
    })
    mocks.customFieldFindManyByIds.mockResolvedValue([])
    mocks.contactUpdate.mockResolvedValue({})
  })

  const writtenContactFields = () => mocks.contactUpdate.mock.calls[0]?.[1]

  test("stores the trimmed text as the full name", async () => {
    await updateAsOperator({ fullName: "  Nagy Laszlo Bence  " })

    expect(writtenContactFields()).toEqual({ displayName: "Nagy Laszlo Bence" })
  })

  test("the same full name again writes nothing", async () => {
    mocks.findByIdOrFail.mockResolvedValue({
      id: "contact-1",
      firstName: "Bence",
      lastName: "Nagy",
      displayName: "Nagy Laszlo Bence",
      fullName: "Nagy Laszlo Bence",
    })

    await updateAsOperator({ fullName: "Nagy Laszlo Bence" })

    expect(mocks.contactUpdate).not.toHaveBeenCalled()
  })

  test("the stored full name sent again rides along with another write", async () => {
    mocks.findByIdOrFail.mockResolvedValue({
      id: "contact-1",
      firstName: "Bence",
      lastName: "Nagy",
      displayName: "Nagy Laszlo Bence",
      fullName: "Nagy Laszlo Bence",
      email: null,
    })

    await updateAsOperator({ fullName: "Nagy Laszlo Bence", email: "a@b.co" })

    expect(writtenContactFields()).toEqual({
      email: "a@b.co",
      displayName: "Nagy Laszlo Bence",
    })
  })

  test("sent with changed first and last name, all three are written so the full name shows", async () => {
    mocks.findByIdOrFail.mockResolvedValue({
      id: "contact-1",
      firstName: "Old",
      lastName: "Name",
      displayName: "Nagy Laszlo Bence",
    })

    await updateAsOperator({
      fullName: "Nagy Laszlo Bence",
      firstName: "Bence",
      lastName: "Nagy",
    })

    expect(writtenContactFields()).toEqual({
      firstName: "Bence",
      lastName: "Nagy",
      displayName: "Nagy Laszlo Bence",
    })
  })

  test("a raw displayName key is not a field: ignored like any unknown key", async () => {
    await updateAsOperator({ displayName: "Injected" })

    expect(mocks.contactUpdate).not.toHaveBeenCalled()
  })

  test("a custom field id still writes next to fullName", async () => {
    mocks.customFieldFindManyByIds.mockResolvedValue([{ id: "123456" }])
    mocks.setValuesInTransaction.mockResolvedValue([])

    await updateAsOperator({ fullName: "Ada Lovelace", "123456": "vip" })

    expect(writtenContactFields()).toEqual({ displayName: "Ada Lovelace" })
    expect(mocks.setValuesInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: [{ customFieldId: "123456", value: "vip" }],
      }),
      txHandle,
    )
  })

  test("returns the row the database stored, with the full name it computed", async () => {
    const stored = {
      id: "contact-1",
      fullName: "Bence Nagy",
      displayName: null,
    }
    mocks.contactUpdate.mockResolvedValue(stored)

    const result = await updateAsOperator({ firstName: "Ann" })

    expect(result).toBe(stored)
  })

  test("returns the contact as it was when only a custom field changed", async () => {
    mocks.customFieldFindManyByIds.mockResolvedValue([
      { id: "123", type: "shortText" },
    ])
    mocks.setValuesInTransaction.mockResolvedValue([{ customFieldId: "123" }])
    const existing = await mocks.findByIdOrFail()

    const result = await updateAsOperator({ "123": "vip" })

    expect(mocks.contactUpdate).not.toHaveBeenCalled()
    expect(result).toBe(existing)
  })

  test("returns the contact unchanged when nothing needed writing", async () => {
    const existing = await mocks.findByIdOrFail()

    const result = await updateAsOperator({ unknownKey: "x" })

    expect(result).toBe(existing)
  })
})
