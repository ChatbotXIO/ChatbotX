import { beforeEach, describe, expect, test, vi } from "vitest"

const { contactService, mergeRichSystemFields } = await import(
  "../src/contact/service"
)

describe("mergeRichSystemFields", () => {
  test("maps each field to its columns", () => {
    expect(
      mergeRichSystemFields({
        first_name: "John",
        last_name: "Silva",
        email: "j@x.co",
        phone: "+84901234567",
      }),
    ).toEqual({
      firstName: "John",
      lastName: "Silva",
      email: "j@x.co",
      phoneNumber: "+84901234567",
    })
  })

  test("splits a full name into first and last and keeps the exact text", () => {
    expect(
      mergeRichSystemFields({ full_name: "  John Michael Silva\u00A0" }),
    ).toEqual({
      firstName: "John",
      lastName: "Michael Silva",
      displayName: "John Michael Silva",
    })
  })

  test("a blank full name clears the parts and the full name", () => {
    expect(mergeRichSystemFields({ full_name: " \u3000" })).toEqual({
      firstName: null,
      lastName: null,
      displayName: null,
    })
  })

  test("later fields win where they overlap, like sequential writes", () => {
    expect(
      mergeRichSystemFields({ first_name: "Ann", full_name: "John Silva" }),
    ).toEqual({
      firstName: "John",
      lastName: "Silva",
      displayName: "John Silva",
    })
    // A part written after the full name leaves it stale, so it is cleared.
    expect(
      mergeRichSystemFields({ full_name: "John Silva", last_name: "Doe" }),
    ).toEqual({ firstName: "John", lastName: "Doe", displayName: null })
  })

  test("a part that repeats the one the full name gave keeps the exact full name", () => {
    expect(
      mergeRichSystemFields({
        full_name: "Nagy  Laszlo Bence",
        first_name: "Nagy",
      }),
    ).toEqual({
      firstName: "Nagy",
      lastName: "Laszlo Bence",
      displayName: "Nagy  Laszlo Bence",
    })
    expect(
      mergeRichSystemFields({
        full_name: "Nagy  Laszlo Bence",
        last_name: "Laszlo Bence",
      }),
    ).toEqual({
      firstName: "Nagy",
      lastName: "Laszlo Bence",
      displayName: "Nagy  Laszlo Bence",
    })
  })

  test("a part alone does not name the full name, so the trigger drops the stored one", () => {
    expect(mergeRichSystemFields({ first_name: "Ann" })).toEqual({
      firstName: "Ann",
    })
  })

  test("is empty for no fields", () => {
    expect(mergeRichSystemFields({})).toEqual({})
  })
})

describe("contactService.applyRichSystemFields", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  test("writes every field in ONE update", async () => {
    const update = vi
      .spyOn(contactService, "updateWithInfo")
      .mockResolvedValue({ id: "c-1" } as never)

    await contactService.applyRichSystemFields({
      workspaceId: "ws-1",
      contactId: "c-1",
      fields: { first_name: "John", email: "j@x.co" },
      provenance: "customerProvided",
    })

    expect(update).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledWith(
      { workspaceId: "ws-1", id: "c-1" },
      { firstName: "John", email: "j@x.co" },
      "customerProvided",
      expect.anything(),
    )
  })

  test("does not touch the contact when there is nothing to write", async () => {
    const update = vi.spyOn(contactService, "updateWithInfo")

    await expect(
      contactService.applyRichSystemFields({
        workspaceId: "ws-1",
        contactId: "c-1",
        fields: {},
        provenance: "customerProvided",
      }),
    ).resolves.toBeNull()
    expect(update).not.toHaveBeenCalled()
  })
})
