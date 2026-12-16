import { createHash } from "node:crypto"
import { reportingPaidCalls } from "@chatbotx.io/ai/post-studio"
import { PostWriterProviderError } from "@chatbotx.io/ai/post-writer"
import {
  resolveTranslationModel,
  TranslationIntegrationUnavailableError,
} from "@chatbotx.io/ai/translation"
import {
  AI_NOT_CONNECTED_CODE,
  AI_RATE_LIMITED_CODE,
  AI_REQUEST_IN_PROGRESS_CODE,
  PostAiProviderFailure,
  resolvePostAiModel,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { LanguageModel } from "ai"

/** The code of a provider failure whose key or connection the provider refused. */
const AI_INTEGRATION_UNAVAILABLE_CODE = "integrationUnavailable"
/** A minute window frees a slot within 60 s: the next step waits this long, up to one full window. */
export const RATE_LIMIT_WAIT_MS = 15_000
export const RATE_LIMIT_MAX_WAITS = 4

/** The code a refusal or a provider failure carries, `null` for any other error. */
export const codeOf = (error: unknown): string | null =>
  error instanceof ChatbotXException ||
  error instanceof PostAiProviderFailure ||
  error instanceof PostWriterProviderError
    ? error.code
    : null

/** The per-minute limit, or another call of the same actor in flight: waiting a little helps. */
export const isWaitingCode = (code: string | null): boolean =>
  code === AI_RATE_LIMITED_CODE || code === AI_REQUEST_IN_PROGRESS_CODE

/** No AI is connected: only the seller can fix it. */
export const isAiNotConnected = (error: unknown): boolean =>
  codeOf(error) === AI_NOT_CONNECTED_CODE

/**
 * No usable AI: none connected, or the provider refused the connection (a
 * rejected key, no credit). The seller can fix it, a retry cannot.
 */
export const isAiUnavailable = (error: unknown): boolean =>
  error instanceof TranslationIntegrationUnavailableError ||
  isAiNotConnected(error) ||
  codeOf(error) === AI_INTEGRATION_UNAVAILABLE_CODE

/** The model the Posts AI writes with. */
export type WriteModel = Awaited<
  ReturnType<typeof resolveTranslationModel>
>["model"]

/**
 * The guard key of one paid call: `name` plus a digest of what the call is
 * asked (the same question within the replay window is answered from the
 * guard, a changed one is a new call).
 */
export const guardKeyOf = (name: string, request: unknown): string =>
  `${name}:${createHash("sha256").update(JSON.stringify(request)).digest("hex")}`

/**
 * The workspace's Posts AI model (see `resolvePostAiModel` for the order).
 * Throws when none is usable (nothing is paid for then).
 */
export const resolveWriteModel = async (
  workspaceId: string,
): Promise<WriteModel> => {
  const modelConfig = await resolvePostAiModel({ workspaceId })
  const { model } = await resolveTranslationModel({ modelConfig, workspaceId })
  return model
}

/**
 * {@link resolveWriteModel} as a model that reports every provider call that
 * answered, for a guarded run.
 */
export const resolveCountedWriteModel = async (
  workspaceId: string,
  paid: () => void,
): Promise<LanguageModel> => {
  try {
    return reportingPaidCalls(await resolveWriteModel(workspaceId), paid)
  } catch (error) {
    if (error instanceof TranslationIntegrationUnavailableError) {
      throw new PostAiProviderFailure(AI_INTEGRATION_UNAVAILABLE_CODE, error)
    }
    throw error
  }
}
