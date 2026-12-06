import { describe, expect, it } from "vitest"
import {
  hangupTwiml,
  LISTEN_WINDOW_MS,
  listenTwiml,
  rejectTwiml,
  speakModeFromTag,
  speakTwiml,
  splitSpeech,
} from "../src/twilio/twiml"

const SAY_THEN_DIAL =
  /<Say[^>]*>Connecting you\.<\/Say><Dial><Number>\+14155552671<\/Number><\/Dial><\/Response>$/

describe("twiml", () => {
  it("speak escapes text and redirects to next", () => {
    const x = speakTwiml({
      texts: ["a<b"],
      gatherUrl: "https://x/g",
      nextUrl: "https://x/next",
    })
    expect(x).toContain("a&lt;b")
    expect(x).toContain('<Redirect method="POST">https://x/next</Redirect>')
    expect(x).toContain('<Say language="en-US">')
  })
  it("speak: quickReply submits one key; keypadAnswer collects until #", () => {
    const base = {
      texts: ["What is your number?"],
      gatherUrl: "https://x/g",
      nextUrl: "https://x/next",
    }
    const menu = speakTwiml(base)
    expect(menu).toContain('numDigits="1"')
    expect(menu).toContain('timeout="1"')
    const answer = speakTwiml({ ...base, mode: "keypadAnswer" })
    expect(answer).not.toContain("numDigits")
    // A spoken answer right after the prompt is heard too, as in listenTwiml.
    expect(answer).toContain('input="dtmf speech"')
    expect(answer).toContain('speechTimeout="auto"')
    expect(answer).toContain('language="en-US"')
    expect(menu).toContain('input="dtmf"')
    expect(answer).toContain('finishOnKey="#"')
    expect(answer).toContain('timeout="5"')
    expect(answer).toContain(
      '<Redirect method="POST">https://x/next</Redirect>',
    )
  })
  it("speak: the gather action URL carries the speak-mode tag", () => {
    const base = {
      texts: ["x"],
      gatherUrl: "https://x/g",
      nextUrl: "https://x/n",
    }
    expect(speakTwiml(base)).toContain('action="https://x/g?m=q"')
    expect(speakTwiml({ ...base, mode: "pendingAnswer" })).toContain(
      'action="https://x/g?m=p"',
    )
    expect(speakTwiml({ ...base, mode: "keypadAnswer" })).toContain(
      'action="https://x/g?m=a"',
    )
    expect(speakModeFromTag("a")).toBe("keypadAnswer")
    expect(speakModeFromTag("p")).toBe("pendingAnswer")
    expect(speakModeFromTag("q")).toBe("quickReply")
    expect(speakModeFromTag("zz")).toBeUndefined()
    expect(speakModeFromTag(null)).toBeUndefined()
    // The listen block's gather is untagged.
    expect(
      listenTwiml({
        gatherUrl: "https://x/g",
        silenceUrl: "https://x/s",
        mode: "speech",
      }),
    ).toContain('action="https://x/g"')
  })
  it("speak: pendingAnswer hears speech and whole keys with a 1 s gap", () => {
    const pending = speakTwiml({
      texts: ["Enter your number then press hash, or press 1 to skip."],
      gatherUrl: "https://x/g",
      nextUrl: "https://x/next",
      mode: "pendingAnswer",
    })
    expect(pending).toContain('input="dtmf speech"')
    expect(pending).toContain('speechTimeout="auto"')
    expect(pending).toContain('language="en-US"')
    expect(pending).toContain('finishOnKey="#"')
    expect(pending).toContain('timeout="1"')
    expect(pending).not.toContain("numDigits")
  })
  it("listen numDigits only in quickReply", () => {
    const base = { gatherUrl: "https://x/g", silenceUrl: "https://x/s" }
    expect(listenTwiml({ ...base, mode: "quickReply" })).toContain(
      'numDigits="1"',
    )
    expect(listenTwiml({ ...base, mode: "keypadAnswer" })).not.toContain(
      "numDigits",
    )
    // ~10 s of silence before /silence: a 5 s pause, then the 5 s timeout.
    const speech = listenTwiml({ ...base, mode: "speech" })
    expect(speech).toContain('<Pause length="5"/>')
    expect(speech).toContain('timeout="5"')
    expect(LISTEN_WINDOW_MS).toBe(10_000)
  })
  it("hangup and reject", () => {
    expect(hangupTwiml()).toContain("<Hangup/>")
    expect(hangupTwiml({ text: "bye" })).toContain(">bye</Say>")
    expect(rejectTwiml()).toContain("<Reject/>")
  })

  it("transfers with Dial instead of hanging up when given a number", () => {
    const xml = hangupTwiml({
      text: "Connecting you.",
      transferTo: "+14155552671",
    })
    expect(xml).toMatch(SAY_THEN_DIAL)
    expect(xml).not.toContain("<Hangup/>")
  })
})

describe("splitSpeech", () => {
  it("keeps short text whole", () => {
    expect(splitSpeech("Hello. Bye.", 100)).toEqual(["Hello. Bye."])
  })
  it("splits at sentence boundaries within the budget", () => {
    expect(splitSpeech("One two. Three four! Five six?", 19)).toEqual([
      "One two.",
      "Three four!",
      "Five six?",
    ])
    expect(splitSpeech("Aa. Bb. Cc. Dd.", 8)).toEqual(["Aa. Bb.", "Cc. Dd."])
  })
  it("hard-splits a sentence longer than the budget, on spaces then characters", () => {
    expect(splitSpeech("aaaa bbbb cccc", 9)).toEqual(["aaaa bbbb", "cccc"])
    expect(splitSpeech("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"])
  })
  it("budgets the escaped length", () => {
    // "&" escapes to "&amp;" (5 chars).
    const chunks = splitSpeech("&&&&&&", 10)
    expect(chunks).toEqual(["&&", "&&", "&&"])
  })
})
