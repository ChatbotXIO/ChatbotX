// @vitest-environment node
import { describe, expect, test } from "vitest"
import { messagesByLocale } from "@/i18n/messages"

/** The history names the actor of each change: "you", another member and a token must never read the same, or one person's change is shown as another's. */
describe("ads history actor labels", () => {
  test.each(
    Object.entries(messagesByLocale),
  )("%s tells you, a team member and a token apart", (_locale, messages) => {
    const { you, member, token } = (
      messages as {
        ads: {
          history: { actor: { you: string; member: string; token: string } }
        }
      }
    ).ads.history.actor

    expect(new Set([you, member, token]).size).toBe(3)
  })
})
