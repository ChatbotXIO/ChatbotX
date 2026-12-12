import { zodResolver } from "@hookform/resolvers/zod"
import { createContactRequest } from "../schema/action"

const baseResolver = zodResolver(createContactRequest)

/**
 * The create-contact form resolver. The "phone or BSUID" error of WhatsApp sits
 * on `phoneNumber` in the shared schema; a member without the email-and-phone
 * permission has no phone input, so the error moves to the BSUID input they
 * can see (otherwise Confirm silently does nothing).
 */
export const createContactResolver = (
  canViewEmailAndPhone: boolean,
): typeof baseResolver =>
  canViewEmailAndPhone
    ? baseResolver
    : async (values, context, options) => {
        const result = await baseResolver(values, context, options)
        const { phoneNumber, ...errors } = result.errors
        return phoneNumber
          ? { values: {}, errors: { ...errors, sourceUserId: phoneNumber } }
          : result
      }
