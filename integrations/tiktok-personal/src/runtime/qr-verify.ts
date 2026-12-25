import type { QrLoginPage } from "tca-js"

/**
 * TikTok's "Verify it's really you" step of a QR login. A scan TikTok finds
 * risky (a new device or address, e.g. a proxy the account never used) is
 * answered with error 2135 instead of `confirmed`, and TikTok's page opens
 * its identity check: a code sent to the account's email or phone, the
 * password, or an authenticator code. The page itself signs and encrypts
 * every call of that check (`/passport/aaas/authenticate/`), so this never
 * calls TikTok directly: it clicks and types in the page, like the person
 * would, and reads each outcome from TikTok's own answer. Once the check
 * passes, the page retries the QR check, which now reports `confirmed`.
 *
 * Tied to TikTok's markup (`#idv-web-root`, `pc-<step>-…` classes, seen
 * 2026-12): when TikTok changes it, a step ends as `pageChanged`.
 */

export type TiktokVerifyMethodKind =
  | "email"
  | "sms"
  | "password"
  | "totp"
  | "pin"
  | "other"

const SMS_LABEL = /\b(sms|phone|text message)\b/
const PIN_LABEL = /\bpin\b/

/** Methods that send a code first (to the account's email or phone). */
export const TIKTOK_VERIFY_CODE_KINDS: ReadonlySet<TiktokVerifyMethodKind> =
  new Set(["email", "sms"])

/** Methods answered by typing something (a code or the password). */
export const TIKTOK_VERIFY_INPUT_KINDS: ReadonlySet<TiktokVerifyMethodKind> =
  new Set(["email", "sms", "password", "totp", "pin"])

export type TiktokVerifyMethod = {
  /** Its position in TikTok's list: what `choose` takes. */
  index: number
  kind: TiktokVerifyMethodKind
  /** As TikTok shows it (English), e.g. "Email". */
  label: string
  /** The masked address or number the code goes to, e.g. `n***5@gmail.com`. */
  hint: string | null
}

export type TiktokVerifyFailureReason =
  /** TikTok refuses more tries for now ("Maximum number of attempts reached"). */
  | "tooManyAttempts"
  /** The code or password is wrong (TikTok's own message in `detail`). */
  | "rejected"
  /** The code could not be sent. */
  | "notSent"
  /** TikTok did not answer in time. */
  | "timeout"
  /** A method this cannot drive (passkey, …), or one that is not listed. */
  | "unsupported"
  /** The page is not where it should be: TikTok changed its markup. */
  | "pageChanged"

/** A step of the check that did not pass. Never carries the typed value. */
export class TiktokVerifyStepError extends Error {
  readonly reason: TiktokVerifyFailureReason
  /** TikTok's own message, when it gave one. */
  readonly detail: string | null

  constructor(reason: TiktokVerifyFailureReason, detail: string | null = null) {
    super(`TikTok identity check: ${reason}${detail ? ` (${detail})` : ""}`)
    this.name = "TiktokVerifyStepError"
    this.reason = reason
    this.detail = detail
  }
}

/** Which screen of the check the page shows, by its container's class. */
const SCREENS = [
  ["home", "pc-home"],
  ["email", "pc-email-otp"],
  ["sms", "pc-sms-otp"],
  ["password", "pc-password"],
  ["totp", "pc-totp"],
  ["pin", "pc-pin"],
] as const

type Screen = (typeof SCREENS)[number][0] | "unknown" | "none"
type InputKind = Exclude<TiktokVerifyMethodKind, "other">

const classPrefixOf = (kind: InputKind): string =>
  SCREENS.find(([screen]) => screen === kind)?.[1] ?? "pc-unknown"

type PageState = {
  screen: Screen
  methods: { label: string; hint: string | null }[]
  /** The error TikTok shows under the input, if any. */
  error: string | null
  nextEnabled: boolean
}

const ROOT = "#idv-web-root"
const ITEMS = `${ROOT} [class*="pc-home-items"] > div`

const READ_STATE_JS = `(() => {
  const root = document.querySelector(${JSON.stringify(ROOT)});
  if (!root) return { screen: "none", methods: [], error: null, nextEnabled: false };
  const screens = ${JSON.stringify(SCREENS)};
  const found = screens.find(([, prefix]) => root.querySelector('[class*="' + prefix + '-container"]'));
  const text = (el) => (el && el.textContent ? el.textContent.trim() : "");
  const methods = found && found[0] === "home"
    ? [...document.querySelectorAll(${JSON.stringify(ITEMS)})].map((item) => ({
        label: text(item.querySelector('[class*="pc-home-item-desc"]')),
        hint: text(item.querySelector('[class*="pc-home-item-sub-desc"]')) || null,
      }))
    : [];
  const errorEl = root.querySelector('[class*="tux-form-item-footer--error"]');
  const next = found ? root.querySelector('[class*="' + found[1] + '-next-btn"] button') : null;
  return {
    screen: found ? found[0] : "unknown",
    methods,
    error: errorEl ? text(errorEl) : null,
    nextEnabled: Boolean(next && !next.disabled),
  };
})()`

const clickJs = (selector: string, index = 0): string => `(() => {
  const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
  if (!el) return false;
  el.click();
  return true;
})()`

const focusInputJs = (prefix: string): string => `(() => {
  const el = document.querySelector(${JSON.stringify(`${ROOT} [class*="${prefix}-input"] input`)});
  if (!el) return false;
  el.focus();
  el.select();
  return true;
})()`

/** The kind a method's label names; `other` for one this cannot drive. */
export const tiktokVerifyKindOfLabel = (
  label: string,
): TiktokVerifyMethodKind => {
  const value = label.toLowerCase()
  if (value.includes("email")) {
    return "email"
  }
  if (value.includes("password")) {
    return "password"
  }
  if (SMS_LABEL.test(value)) {
    return "sms"
  }
  if (value.includes("authenticator")) {
    return "totp"
  }
  if (PIN_LABEL.test(value)) {
    return "pin"
  }
  return "other"
}

/** TikTok's answer to one call of the check. */
type AuthAnswer = { errorCode: number; description: string | null }

/** Error code TikTok answers a send or a check with when tries run out. */
const TOO_MANY_ATTEMPTS = 7

const AUTH_PATH = "/passport/aaas/authenticate/"

/**
 * Whether a response is TikTok's answer, not the browser's CORS preflight
 * (`OPTIONS`) to the same URL, which comes first and has no body.
 */
const isAuthAnswer = (body: unknown): boolean =>
  typeof body === "object" &&
  body !== null &&
  ("data" in body || "message" in body)

/** TikTok's error code; a bare `success` message counts as 0. */
const toErrorCode = (code: unknown, message: unknown): number => {
  if (typeof code === "number") {
    return code
  }
  return message === "success" ? 0 : -1
}

const toAuthAnswer = (body: unknown): AuthAnswer => {
  const record = (body ?? {}) as {
    message?: unknown
    data?: { error_code?: unknown; description?: unknown }
  }
  const code = record.data?.error_code
  const errorCode = toErrorCode(code, record.message)
  const description =
    typeof record.data?.description === "string" && record.data.description
      ? record.data.description.slice(0, 200)
      : null
  return { errorCode, description }
}

export type TiktokQrVerifierOptions = {
  /** How long to wait for TikTok to answer a send / a check. */
  answerTimeoutMs?: number
  /** How long to wait for the page to show the next screen. */
  screenTimeoutMs?: number
  pollMs?: number
}

const DEFAULTS: Required<TiktokQrVerifierOptions> = {
  answerTimeoutMs: 20_000,
  screenTimeoutMs: 10_000,
  pollMs: 250,
}

export type TiktokVerifyChoice = {
  kind: TiktokVerifyMethodKind
  /** A code went to the email or phone (TikTok sends it on entering the step). */
  codeSent: boolean
}

/** Drives TikTok's identity check in the QR login's page. */
export class TiktokQrVerifier {
  private readonly page: QrLoginPage
  private readonly options: Required<TiktokQrVerifierOptions>
  private current: InputKind | null = null

  constructor(page: QrLoginPage, options: TiktokQrVerifierOptions = {}) {
    this.page = page
    this.options = { ...DEFAULTS, ...options }
  }

  private async state(): Promise<PageState> {
    const value = (await this.page.evaluate(READ_STATE_JS)) as
      | PageState
      | undefined
    return (
      value ?? { screen: "none", methods: [], error: null, nextEnabled: false }
    )
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }

  private async waitFor(
    test: (state: PageState) => boolean,
    timeoutMs: number,
  ): Promise<PageState | null> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const state = await this.state()
      if (test(state)) {
        return state
      }
      if (Date.now() >= deadline) {
        return null
      }
      await this.sleep(this.options.pollMs)
    }
  }

  /**
   * The next answer TikTok gives to a call of the check, or `null` after the
   * timeout. Listen before acting, so a fast answer is not missed.
   */
  private nextAnswer(timeoutMs: number): {
    answer: Promise<AuthAnswer | null>
    cancel: () => void
  } {
    let unsubscribe: () => void = () => undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let settle: (value: AuthAnswer | null) => void = () => undefined
    const answer = new Promise<AuthAnswer | null>((resolve) => {
      settle = (value) => {
        clearTimeout(timer)
        unsubscribe()
        resolve(value)
      }
      unsubscribe = this.page.onResponse((url, body) => {
        if (url.includes(AUTH_PATH) && isAuthAnswer(body)) {
          settle(toAuthAnswer(body))
        }
      })
      timer = setTimeout(() => settle(null), timeoutMs)
    })
    return { answer, cancel: () => settle(null) }
  }

  /**
   * The methods TikTok offers, once its check shows (empty if it does not
   * within `timeoutMs`, by default the screen timeout).
   */
  async waitForMethods(
    timeoutMs = this.options.screenTimeoutMs,
  ): Promise<TiktokVerifyMethod[]> {
    const state = await this.waitFor(
      (current) => current.screen === "home" && current.methods.length > 0,
      timeoutMs,
    )
    return (state?.methods ?? []).map((method, index) => ({
      index,
      kind: tiktokVerifyKindOfLabel(method.label),
      label: method.label,
      hint: method.hint,
    }))
  }

  /** Back to the list of methods. */
  async back(): Promise<void> {
    const state = await this.state()
    this.current = null
    if (state.screen === "home") {
      return
    }
    await this.page.evaluate(clickJs(`${ROOT} [class*="pc-header"] button`))
    const home = await this.waitFor(
      (current) => current.screen === "home",
      this.options.screenTimeoutMs,
    )
    if (!home) {
      throw new TiktokVerifyStepError("pageChanged")
    }
  }

  /**
   * Opens a method. For an email or a phone, TikTok sends the code as the
   * step opens; `codeSent` is false when it did not say so in time (the
   * person can then ask for one with `resend`).
   */
  async choose(index: number): Promise<TiktokVerifyChoice> {
    await this.back()
    const listed = await this.state()
    if (!listed.methods[index]) {
      throw new TiktokVerifyStepError("unsupported")
    }
    const send = this.nextAnswer(this.options.answerTimeoutMs)
    await this.page.evaluate(clickJs(ITEMS, index))
    const opened = await this.waitFor(
      (current) => current.screen !== "home",
      this.options.screenTimeoutMs,
    )
    const screen = opened?.screen
    if (
      !screen ||
      screen === "none" ||
      screen === "unknown" ||
      screen === "home"
    ) {
      send.cancel()
      throw new TiktokVerifyStepError(screen ? "unsupported" : "pageChanged")
    }
    this.current = screen
    if (!TIKTOK_VERIFY_CODE_KINDS.has(screen)) {
      send.cancel()
      return { kind: screen, codeSent: false }
    }
    const answer = await send.answer
    if (!answer) {
      return { kind: screen, codeSent: false }
    }
    this.throwIfRefused(answer, "notSent")
    return { kind: screen, codeSent: true }
  }

  /** Asks TikTok for a new code (email / phone step). */
  async resend(): Promise<void> {
    const kind = this.current
    if (!(kind && TIKTOK_VERIFY_CODE_KINDS.has(kind))) {
      throw new TiktokVerifyStepError("unsupported")
    }
    const send = this.nextAnswer(this.options.answerTimeoutMs)
    const clicked = await this.page.evaluate(
      clickJs(`${ROOT} [class*="${classPrefixOf(kind)}-resend"] button`),
    )
    if (clicked !== true) {
      send.cancel()
      throw new TiktokVerifyStepError("pageChanged")
    }
    const answer = await send.answer
    if (!answer) {
      throw new TiktokVerifyStepError("timeout")
    }
    this.throwIfRefused(answer, "notSent")
  }

  /**
   * Types the code or password into the open step and submits it. Resolves
   * once TikTok accepts it; the page then finishes the login by itself.
   */
  async submit(value: string): Promise<void> {
    const kind = this.current
    if (!kind) {
      throw new TiktokVerifyStepError("unsupported")
    }
    const prefix = classPrefixOf(kind)
    if ((await this.page.evaluate(focusInputJs(prefix))) !== true) {
      throw new TiktokVerifyStepError("pageChanged")
    }
    await this.page.insertText(value)
    const ready = await this.waitFor(
      (current) => current.nextEnabled,
      this.options.screenTimeoutMs / 2,
    )
    if (!ready) {
      // TikTok keeps "Next" off for a value of the wrong shape.
      const state = await this.state()
      throw new TiktokVerifyStepError(
        "rejected",
        state.error ?? "TikTok did not take this value (Next stayed off)",
      )
    }
    const check = this.nextAnswer(this.options.answerTimeoutMs)
    await this.page.evaluate(
      clickJs(`${ROOT} [class*="${prefix}-next-btn"] button`),
    )
    const answer = await check.answer
    if (!answer) {
      throw new TiktokVerifyStepError("timeout")
    }
    if (answer.errorCode !== 0) {
      const state = await this.state()
      this.throwIfRefused(
        { ...answer, description: answer.description ?? state.error },
        "rejected",
      )
    }
  }

  private throwIfRefused(
    answer: AuthAnswer,
    otherwise: TiktokVerifyFailureReason,
  ): void {
    if (answer.errorCode === 0) {
      return
    }
    // TikTok's code always travels with its message, so a bare refusal
    // still says which one it was.
    throw new TiktokVerifyStepError(
      answer.errorCode === TOO_MANY_ATTEMPTS ? "tooManyAttempts" : otherwise,
      answer.description
        ? `${answer.description} (${answer.errorCode})`
        : `TikTok error ${answer.errorCode}`,
    )
  }
}
