import { describe, expect, it } from "vitest"
import { resolveAudioCodesInbox } from "../src/audiocodes/inbox"

const ac = (inboxId: string, phoneNumber: string) => ({
  inboxId,
  phoneNumber,
  provider: "audiocodes",
})

describe("resolveAudioCodesInbox", () => {
  it("matches +15551234567 to callee 15551234567 and to sip-ish 1-555-123-4567", () => {
    const rows = [ac("in-a", "+15550000000"), ac("in-b", "+15551234567")]
    expect(resolveAudioCodesInbox(rows, "15551234567")).toBe("in-b")
    expect(resolveAudioCodesInbox(rows, "1-555-123-4567")).toBe("in-b")
  })

  it("falls back to the only audiocodes row", () => {
    const rows = [ac("in-a", "+15550000000")]
    expect(resolveAudioCodesInbox(rows, "LiveHub")).toBe("in-a")
    expect(resolveAudioCodesInbox(rows, null)).toBe("in-a")
  })

  it("null with two rows and no match", () => {
    const rows = [ac("in-a", "+15550000000"), ac("in-b", "+15551234567")]
    expect(resolveAudioCodesInbox(rows, "LiveHub")).toBeNull()
    expect(resolveAudioCodesInbox(rows, null)).toBeNull()
  })

  it("ignores twilio rows", () => {
    const twilio = {
      inboxId: "in-t",
      phoneNumber: "+15551234567",
      provider: "twilio",
    }
    expect(resolveAudioCodesInbox([twilio], "15551234567")).toBeNull()
    expect(
      resolveAudioCodesInbox(
        [twilio, ac("in-a", "+15550000000")],
        "15551234567",
      ),
    ).toBe("in-a")
  })
})
