import { describe, expect, test } from "vitest"
import { stepExecutionKinds } from "../src/channel-rules/policies/define"
import {
  optInSmsStepDefaultFn,
  optInSmsStepSchema,
} from "../src/steps/opt-in-sms"
import {
  optOutSmsStepDefaultFn,
  optOutSmsStepSchema,
} from "../src/steps/opt-out-sms"
import { disabledCopyActionTypes } from "../src/steps/step-action"

describe("optInSms / optOutSms steps", () => {
  test("schemas parse a minimal step", () => {
    expect(
      optInSmsStepSchema.parse({ id: "1", stepType: "optInSms" }).stepType,
    ).toBe("optInSms")
    expect(
      optOutSmsStepSchema.parse({ id: "1", stepType: "optOutSms" }).stepType,
    ).toBe("optOutSms")
  })

  test("default fns build valid steps", () => {
    expect(optInSmsStepSchema.safeParse(optInSmsStepDefaultFn()).success).toBe(
      true,
    )
    expect(
      optOutSmsStepSchema.safeParse(optOutSmsStepDefaultFn()).success,
    ).toBe(true)
  })

  test("run in the worker", () => {
    expect(stepExecutionKinds.optInSms).toBe("worker")
    expect(stepExecutionKinds.optOutSms).toBe("worker")
  })

  test("are not copyable actions", () => {
    expect(disabledCopyActionTypes).toContain("optInSms")
    expect(disabledCopyActionTypes).toContain("optOutSms")
  })
})
