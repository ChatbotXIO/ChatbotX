import type {
  AiPlatformCredentialProvider,
  PlatformAiCapability,
} from "@chatbotx.io/database/partials"
import { aiPlatformUnavailableException } from "./feature-gate"
import { aiPlatformModelNotEnabledException } from "./policy"
import type { AiPlatformUnavailableReason } from "./types"

type ModelCheckInput = {
  workspaceId: string
  provider: AiPlatformCredentialProvider
  model: string
  capability: PlatformAiCapability
}

type ModelCheckResult =
  | { ok: true }
  | { ok: false; reason: AiPlatformUnavailableReason | "modelNotEnabled" }

type PlatformModelChecker = (
  input: ModelCheckInput,
) => Promise<ModelCheckResult>

let checker: PlatformModelChecker | undefined

/**
 * `aiPlatformCredentialService` registers its `checkPlatformModelAllowed`
 * here when it loads (always, via the package index). Flow publish, Decision
 * profile and setting gates call through this registry so they do not pull
 * the credential service's whole module graph (workspace, analytics) into
 * every module that imports them.
 */
export const registerPlatformModelChecker = (
  next: PlatformModelChecker,
): void => {
  checker = next
}

export const checkPlatformModelAllowedRegistered = (
  input: ModelCheckInput,
): Promise<ModelCheckResult> =>
  checker ? checker(input) : Promise.resolve({ ok: true })

/** Throwing form: 422 `aiPlatformModelNotEnabled`, or 409 `aiPlatformUnavailable`. */
export const assertPlatformModelAllowedRegistered = async (
  input: ModelCheckInput,
): Promise<void> => {
  const result = await checkPlatformModelAllowedRegistered(input)
  if (result.ok) {
    return
  }
  throw result.reason === "modelNotEnabled"
    ? aiPlatformModelNotEnabledException({
        model: input.model,
        capability: input.capability,
        reason: result.reason,
      })
    : aiPlatformUnavailableException(result.reason)
}
