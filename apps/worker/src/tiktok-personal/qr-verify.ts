import {
  type TiktokPersonalVerifyCommand,
  type TiktokPersonalVerifyState,
  tiktokPersonalQrSessionStore,
} from "@chatbotx.io/business"
import {
  decryptTiktokVerifyValue,
  type TiktokEncryptedVerifyValue,
} from "@chatbotx.io/integration-tiktok-personal"
import {
  type TiktokQrVerifier,
  type TiktokQrVerifyHandler,
  TiktokVerifyStepError,
} from "@chatbotx.io/integration-tiktok-personal/runtime"
import { logger } from "../lib/logger"

/** How often the worker looks for the person's next step. */
const COMMAND_POLL_MS = 1000

type VerifyDeps = {
  store: Pick<
    typeof tiktokPersonalQrSessionStore,
    "getById" | "update" | "takeVerifyCommand"
  >
  decryptValue: (
    loginId: string,
    blob: TiktokEncryptedVerifyValue,
  ) => Promise<string>
  sleep: (ms: number) => Promise<void>
}

/** Built on use, not at import: the worker boots without touching the store. */
const defaultDeps = (): VerifyDeps => ({
  store: tiktokPersonalQrSessionStore,
  decryptValue: decryptTiktokVerifyValue,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
})

/** The check's state after one step; `error` set when the step failed. */
const runStep = async (
  verifier: TiktokQrVerifier,
  command: TiktokPersonalVerifyCommand,
  state: TiktokPersonalVerifyState,
  readValue: (blob: TiktokEncryptedVerifyValue) => Promise<string>,
): Promise<TiktokPersonalVerifyState> => {
  const done = { ...state, pending: false, error: null }
  switch (command.action) {
    case "choose": {
      const choice = await verifier.choose(command.method)
      return {
        ...done,
        step: {
          method: command.method,
          kind: choice.kind,
          codeSent: choice.codeSent,
          accepted: false,
        },
      }
    }
    case "resend": {
      await verifier.resend()
      return {
        ...done,
        step: state.step ? { ...state.step, codeSent: true } : null,
      }
    }
    case "back": {
      await verifier.back()
      return { ...done, step: null }
    }
    case "submit": {
      const value = await readValue(command.value as TiktokEncryptedVerifyValue)
      await verifier.submit(value)
      return {
        ...done,
        step: state.step ? { ...state.step, accepted: true } : null,
      }
    }
    default:
      return done
  }
}

/**
 * Runs TikTok's identity check of one QR login: shows the methods TikTok
 * offers on the login, then carries out each step the person sends (open a
 * method, resend the code, go back, submit the code or password) and writes
 * the outcome back, until the login ends. The typed value is decrypted only
 * here, typed into TikTok's page, and never logged.
 */
export const createTiktokQrVerifyHandler =
  (
    sessionId: string,
    deps: VerifyDeps = defaultDeps(),
  ): TiktokQrVerifyHandler =>
  async ({ verifier, methods, deadline, signal }) => {
    const logData = { qrLoginId: sessionId }
    let state: TiktokPersonalVerifyState = {
      methods,
      step: null,
      error: null,
      pending: false,
    }
    logger.info(
      { ...logData, methods: methods.map((method) => method.kind) },
      "TikTok personal QR login waits for an identity check",
    )
    await deps.store.update(sessionId, {
      status: "verify",
      qrImage: null,
      qrExpiresAt: deadline.toISOString(),
      verify: state,
    })

    while (!signal.aborted) {
      const command = await deps.store.takeVerifyCommand(sessionId)
      if (!command) {
        await deps.sleep(COMMAND_POLL_MS)
        continue
      }
      try {
        state = await runStep(verifier, command, state, (blob) =>
          deps.decryptValue(sessionId, blob),
        )
        logger.info(
          { ...logData, action: command.action, kind: state.step?.kind },
          "TikTok personal identity check step done",
        )
      } catch (error) {
        const stepError =
          error instanceof TiktokVerifyStepError
            ? error
            : new TiktokVerifyStepError("pageChanged")
        if (!(error instanceof TiktokVerifyStepError)) {
          logger.warn(
            { ...logData, err: error },
            "TikTok personal identity check step broke",
          )
        }
        logger.info(
          {
            ...logData,
            action: command.action,
            reason: stepError.reason,
            // TikTok's own message and code; never the typed value.
            detail: stepError.detail,
          },
          "TikTok personal identity check step did not pass",
        )
        state = {
          ...state,
          pending: false,
          error: { reason: stepError.reason, detail: stepError.detail },
        }
      }
      if (signal.aborted) {
        return
      }
      await deps.store.update(sessionId, { verify: state })
    }
  }
