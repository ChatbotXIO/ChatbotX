import type { QrLoginPage } from "tca-js"
import { describe, expect, it } from "vitest"
import {
  decryptTiktokVerifyValue,
  encryptTiktokVerifyValue,
} from "../src/lib/verify-secret"
import {
  TiktokQrVerifier,
  TiktokVerifyStepError,
  tiktokVerifyKindOfLabel,
} from "../src/runtime/qr-verify"

type Screen = "home" | "email" | "sms" | "password" | "totp" | "unknown"
type Answer = { data: { error_code: number; description?: string } }

const HOME_ITEM_PATTERN = /pc-home-items[^\]]*\] > div"\)\[(\d+)\]/

const OK: Answer = { data: { error_code: 0 } }
const fail = (code: number, description = ""): Answer => ({
  data: { error_code: code, description },
})

/**
 * TikTok's identity check as the verifier sees it: it answers the verifier's
 * page scripts by what they target (`#idv-web-root`, `pc-<step>-…`), like
 * the real page seen in 2026-12, and replays TikTok's answers to the check's
 * calls (`/passport/aaas/authenticate/`).
 */
const fakeCheck = (options: {
  methods: { label: string; hint?: string; opens: Screen }[]
  /** TikTok's answer to sending the code on opening an email / phone step. */
  sendAnswer?: Answer | null
  /** TikTok's answer to each submitted value. */
  checkAnswer?: (value: string) => Answer | null
  resendAnswer?: Answer
}) => {
  let screen: Screen = "home"
  let typed = ""
  let focused = false
  let error: string | null = null
  const listeners = new Set<(url: string, body: unknown) => void>()
  const typedValues: string[] = []
  const answer = (body: Answer | null | undefined) => {
    if (!body) {
      return
    }
    const url = "https://web-sg.tiktok.com/passport/aaas/authenticate/"
    setTimeout(() => {
      for (const listener of listeners) {
        // The browser's CORS preflight comes first, with no body.
        listener(url, null)
      }
    }, 2)
    setTimeout(() => {
      for (const listener of listeners) {
        listener(url, body)
      }
    }, 5)
  }
  const prefix = (kind: Screen) =>
    ({
      home: "pc-home",
      email: "pc-email-otp",
      sms: "pc-sms-otp",
      password: "pc-password",
      totp: "pc-totp",
      unknown: "pc-other",
    })[kind]

  const page: QrLoginPage = {
    evaluate: (expression) => {
      if (expression.includes("const screens =")) {
        return Promise.resolve({
          screen,
          methods:
            screen === "home"
              ? options.methods.map((method) => ({
                  label: method.label,
                  hint: method.hint ?? null,
                }))
              : [],
          error,
          nextEnabled: screen !== "home" && typed.length >= 6,
        })
      }
      const item = HOME_ITEM_PATTERN.exec(expression)
      if (item) {
        const method = options.methods[Number(item[1])]
        if (!method) {
          return Promise.resolve(false)
        }
        screen = method.opens
        typed = ""
        error = null
        if (screen === "email" || screen === "sms") {
          answer(options.sendAnswer === undefined ? OK : options.sendAnswer)
        }
        return Promise.resolve(true)
      }
      if (expression.includes("pc-header")) {
        screen = "home"
        return Promise.resolve(true)
      }
      if (expression.includes(`${prefix(screen)}-input`)) {
        focused = true
        typed = ""
        return Promise.resolve(true)
      }
      if (expression.includes(`${prefix(screen)}-resend`)) {
        answer(options.resendAnswer ?? OK)
        return Promise.resolve(true)
      }
      if (expression.includes(`${prefix(screen)}-next-btn`)) {
        typedValues.push(typed)
        const body = options.checkAnswer?.(typed)
        if (body && body.data.error_code !== 0) {
          error = "Incorrect code"
        }
        answer(body)
        return Promise.resolve(true)
      }
      return Promise.resolve(false)
    },
    insertText: (text) => {
      if (focused) {
        typed = text
      }
      return Promise.resolve()
    },
    onResponse: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    extendTimeout: () => undefined,
  }
  return { page, typedValues, screen: () => screen }
}

const FAST = { answerTimeoutMs: 200, screenTimeoutMs: 200, pollMs: 5 }

const EMAIL_AND_PASSWORD = [
  { label: "Email", hint: "n***5@gmail.com", opens: "email" as const },
  { label: "Password", opens: "password" as const },
]

describe("TiktokQrVerifier", () => {
  it("lists TikTok's methods with their kind and masked target", async () => {
    const { page } = fakeCheck({ methods: EMAIL_AND_PASSWORD })
    expect(await new TiktokQrVerifier(page, FAST).waitForMethods()).toEqual([
      { index: 0, kind: "email", label: "Email", hint: "n***5@gmail.com" },
      { index: 1, kind: "password", label: "Password", hint: null },
    ])
  })

  it("opens the email step, which sends the code, then submits it", async () => {
    const { page, typedValues } = fakeCheck({
      methods: EMAIL_AND_PASSWORD,
      checkAnswer: (value) => (value === "123456" ? OK : fail(1202)),
    })
    const verifier = new TiktokQrVerifier(page, FAST)
    expect(await verifier.choose(0)).toEqual({ kind: "email", codeSent: true })
    await verifier.submit("123456")
    expect(typedValues).toEqual(["123456"])
  })

  it("reports a wrong code with TikTok's message, and lets it try again", async () => {
    const { page } = fakeCheck({
      methods: EMAIL_AND_PASSWORD,
      checkAnswer: (value) =>
        value === "123456" ? OK : fail(1202, "Incorrect code"),
    })
    const verifier = new TiktokQrVerifier(page, FAST)
    await verifier.choose(0)
    await expect(verifier.submit("000000")).rejects.toMatchObject({
      reason: "rejected",
      detail: "Incorrect code (1202)",
    })
    await expect(verifier.submit("123456")).resolves.toBeUndefined()
  })

  it("tells when TikTok refuses more tries", async () => {
    const { page } = fakeCheck({
      methods: EMAIL_AND_PASSWORD,
      sendAnswer: fail(7, "Maximum number of attempts reached."),
    })
    await expect(
      new TiktokQrVerifier(page, FAST).choose(0),
    ).rejects.toMatchObject({ reason: "tooManyAttempts" })
  })

  it("treats a send TikTok did not confirm as not sent, and resends on request", async () => {
    const { page } = fakeCheck({
      methods: EMAIL_AND_PASSWORD,
      sendAnswer: null,
    })
    const verifier = new TiktokQrVerifier(page, FAST)
    expect(await verifier.choose(0)).toEqual({ kind: "email", codeSent: false })
    await expect(verifier.resend()).resolves.toBeUndefined()
  })

  it("types the password into the password step", async () => {
    const { page, typedValues } = fakeCheck({
      methods: EMAIL_AND_PASSWORD,
      checkAnswer: () => OK,
    })
    const verifier = new TiktokQrVerifier(page, FAST)
    expect(await verifier.choose(1)).toEqual({
      kind: "password",
      codeSent: false,
    })
    await verifier.submit("s3cret-pass")
    expect(typedValues).toEqual(["s3cret-pass"])
  })

  it("goes back to the list before opening another method", async () => {
    const { page, screen } = fakeCheck({ methods: EMAIL_AND_PASSWORD })
    const verifier = new TiktokQrVerifier(page, FAST)
    await verifier.choose(0)
    expect(screen()).toBe("email")
    await verifier.choose(1)
    expect(screen()).toBe("password")
  })

  it("refuses a method that is not listed or opens an unknown step", async () => {
    const { page } = fakeCheck({
      methods: [{ label: "Passkey", opens: "unknown" }],
    })
    const verifier = new TiktokQrVerifier(page, FAST)
    await expect(verifier.choose(3)).rejects.toMatchObject({
      reason: "unsupported",
    })
    await expect(verifier.choose(0)).rejects.toMatchObject({
      reason: "unsupported",
    })
  })

  it("keeps the typed value out of its errors", async () => {
    const { page } = fakeCheck({
      methods: EMAIL_AND_PASSWORD,
      checkAnswer: () => fail(1202, "Incorrect password"),
    })
    const verifier = new TiktokQrVerifier(page, FAST)
    await verifier.choose(1)
    const error = await verifier.submit("s3cret-pass").catch((e) => e)
    expect(error).toBeInstanceOf(TiktokVerifyStepError)
    expect(String(error.message)).not.toContain("s3cret")
  })

  it("times out when TikTok does not answer a submitted code", async () => {
    const { page } = fakeCheck({
      methods: EMAIL_AND_PASSWORD,
      checkAnswer: () => null,
    })
    const verifier = new TiktokQrVerifier(page, FAST)
    await verifier.choose(0)
    await expect(verifier.submit("123456")).rejects.toMatchObject({
      reason: "timeout",
    })
  })

  it("reads each method's kind from TikTok's English label", () => {
    expect(tiktokVerifyKindOfLabel("Email")).toBe("email")
    expect(tiktokVerifyKindOfLabel("Password")).toBe("password")
    expect(tiktokVerifyKindOfLabel("SMS")).toBe("sms")
    expect(tiktokVerifyKindOfLabel("Phone number")).toBe("sms")
    expect(tiktokVerifyKindOfLabel("Authenticator app")).toBe("totp")
    expect(tiktokVerifyKindOfLabel("Passkey")).toBe("other")
  })
})

describe("verify value encryption", () => {
  it("binds the code or password to its login", async () => {
    const blob = await encryptTiktokVerifyValue("login-1", "s3cret-pass")
    expect(JSON.stringify(blob)).not.toContain("s3cret")
    expect(await decryptTiktokVerifyValue("login-1", blob)).toBe("s3cret-pass")
    await expect(decryptTiktokVerifyValue("login-2", blob)).rejects.toThrow()
  })
})
