import { ChatbotXException } from "@chatbotx.io/business/errors"
import { throwCapiTestEventRefusal } from "@/features/meta-conversions/lib/capi-operations"
import { isConversionEventsSendRateLimited } from "./rate-limit"
import { RATE_LIMITED_REFUSAL } from "./refusals"
import { browserTestRefusalCodeOf } from "./test-refusal-code"

/** What an action returns when it was refused for a reason the member can be told about in words. */
export type Refused<TRefusal extends string> = {
  success: false
  refusal: TRefusal
}

/** The send limit hit, answered as data so the member reads a translated message instead of a 429. */
export const rateLimitedRefusal: Refused<typeof RATE_LIMITED_REFUSAL> = {
  success: false,
  refusal: RATE_LIMITED_REFUSAL,
}

/** A Google Ads retry asked by a member who is not a workspace super admin (or by a support session). */
export const superAdminOnlyRefusal: Refused<"superAdminOnly"> = {
  success: false,
  refusal: "superAdminOnly",
}

/**
 * Runs an action body and turns a declared refusal (a `ChatbotXException` whose
 * `code` the caller maps) into data, so the browser words it in the member's
 * language instead of showing the server's English. Any other failure is thrown.
 */
export async function settleRefusal<
  TData,
  TRefusal extends string,
  TExtra extends object = Record<never, never>,
>(
  run: () => Promise<TData>,
  refusalOf: (code: string, error: ChatbotXException) => TRefusal | null,
  extraOf?: (error: ChatbotXException) => TExtra,
): Promise<
  { success: true; data: TData } | (Refused<TRefusal> & Partial<TExtra>)
> {
  try {
    return { success: true, data: await run() }
  } catch (error) {
    if (!(error instanceof ChatbotXException)) {
      throw error
    }
    const refusal = refusalOf(error.code, error)
    if (!refusal) {
      throw error
    }
    return { success: false, refusal, ...extraOf?.(error) }
  }
}

/** `settleRefusal` for an action whose result fields sit beside `success` (the send actions). */
export async function settleSpread<
  TResult extends object,
  TRefusal extends string,
  TExtra extends object = Record<never, never>,
>(
  run: () => Promise<TResult>,
  refusalOf: (code: string, error: ChatbotXException) => TRefusal | null,
  extraOf?: (error: ChatbotXException) => TExtra,
): Promise<
  ({ success: true } & TResult) | (Refused<TRefusal> & Partial<TExtra>)
> {
  const settled = await settleRefusal(run, refusalOf, extraOf)
  return settled.success ? { success: true, ...settled.data } : settled
}

/**
 * A browser test send (to Meta Test events): the shared send limit first, then the
 * send. A refusal with its own code comes back as data, so the dialog shows its own
 * translation of it; any other failure becomes the API error.
 */
export async function settleTestSend<TResult extends object>(
  workspaceId: string,
  run: () => Promise<TResult>,
) {
  if (await isConversionEventsSendRateLimited(workspaceId)) {
    return rateLimitedRefusal
  }
  try {
    return { success: true as const, ...(await run()) }
  } catch (error) {
    const refusal = browserTestRefusalCodeOf(error)
    if (refusal) {
      return { success: false as const, refusal }
    }
    throwCapiTestEventRefusal(error)
  }
}
