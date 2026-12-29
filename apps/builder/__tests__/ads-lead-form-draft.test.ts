import { describe, expect, test } from "vitest"
import {
  buildLeadFormInput,
  isLeadFormDraftReady,
  type LeadFormDraft,
  newDraftQuestion,
} from "@/features/ads/lib/lead-form-draft"

const defaults = { linkText: "Privacy policy", thankYouTitle: "Thanks" }
const draft = (patch: Partial<LeadFormDraft> = {}): LeadFormDraft => ({
  integrationId: "int-1",
  name: "Spring",
  questions: [newDraftQuestion("EMAIL")],
  privacyUrl: "https://example.test/privacy",
  linkText: "",
  thankYouTitle: "",
  thankYouBody: "",
  ...patch,
})

describe("buildLeadFormInput", () => {
  test("fills the link text and thank-you title the person left empty", () => {
    expect(buildLeadFormInput(draft(), defaults)).toMatchObject({
      privacyPolicy: { linkText: "Privacy policy" },
      thankYouPage: { title: "Thanks" },
    })
  })

  test("a custom question carries its label and one option per line, empty lines dropped", () => {
    const custom = {
      ...newDraftQuestion("CUSTOM"),
      label: "Colour",
      optionsText: "Red\r\n\nBlue\n",
    }
    expect(
      buildLeadFormInput(draft({ questions: [custom] }), defaults)?.questions,
    ).toEqual([{ type: "CUSTOM", label: "Colour", options: ["Red", "Blue"] }])
  })

  test("is not ready without a valid privacy policy link, a name or a question", () => {
    expect(isLeadFormDraftReady(draft())).toBe(true)
    expect(isLeadFormDraftReady(draft({ privacyUrl: "not a link" }))).toBe(
      false,
    )
    expect(isLeadFormDraftReady(draft({ name: "  " }))).toBe(false)
    expect(isLeadFormDraftReady(draft({ questions: [] }))).toBe(false)
  })
})

describe("Meta ids in the lead form procedures", () => {
  test("a form or lead id that is not digits only is refused, so it cannot change a Graph path", async () => {
    const { getLeadFormInputSchema, deleteLeadFormTestLeadInputSchema } =
      await import("@/features/ads/schema/lead-forms")
    expect(
      getLeadFormInputSchema.safeParse({
        integrationId: "1",
        formId: "123/leads#",
      }).success,
    ).toBe(false)
    expect(
      deleteLeadFormTestLeadInputSchema.safeParse({
        integrationId: "1",
        formId: "123",
        leadId: "9/x",
      }).success,
    ).toBe(false)
    expect(
      getLeadFormInputSchema.safeParse({ integrationId: "1", formId: "123" })
        .success,
    ).toBe(true)
  })
})
