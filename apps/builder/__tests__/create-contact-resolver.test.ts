import { describe, expect, test } from "vitest"
import { createContactResolver } from "@/features/contacts/lib/create-contact-resolver"

const whatsappWithoutIdentity = {
  channel: "whatsapp",
  inboxId: "1",
  gender: "unknown",
  phoneNumber: "",
  sourceUserId: "",
  email: "",
  contactId: "",
}

const resolve = (canViewEmailAndPhone: boolean, values: object) =>
  createContactResolver(canViewEmailAndPhone)(values as never, undefined, {
    fields: {},
    shouldUseNativeValidation: false,
  })

describe("createContactResolver", () => {
  test("puts the WhatsApp phone-or-BSUID error on the phone input when it is shown", async () => {
    const { errors } = await resolve(true, whatsappWithoutIdentity)

    expect(errors.phoneNumber?.message).toContain("phone number or a BSUID")
    expect(errors.sourceUserId).toBeUndefined()
  })

  test("moves it to the BSUID input when the phone input is hidden", async () => {
    const { errors } = await resolve(false, whatsappWithoutIdentity)

    expect(errors.sourceUserId?.message).toContain("phone number or a BSUID")
    expect(errors.phoneNumber).toBeUndefined()
  })

  test("a BSUID alone is valid without the phone input", async () => {
    const result = await resolve(false, {
      ...whatsappWithoutIdentity,
      sourceUserId: "US.13491208655302741918",
    })

    expect(result.errors).toEqual({})
  })
})
