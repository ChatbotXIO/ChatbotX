import { ChatbotXException } from "@chatbotx.io/business/errors"
import { permissionRequiredException } from "@/lib/auth/permission-required-exception"

/**
 * The service's English `emailAndPhoneForbidden` message becomes the
 * translated permission error every server action shows; other errors pass
 * through unchanged. Call it as `throw await translateEmailAndPhoneForbidden(error)`.
 */
export const translateEmailAndPhoneForbidden = async (
  error: unknown,
): Promise<unknown> =>
  error instanceof ChatbotXException && error.code === "emailAndPhoneForbidden"
    ? await permissionRequiredException()
    : error
