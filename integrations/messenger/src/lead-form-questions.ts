/** The standard question types a lead form can ask; `CUSTOM` carries its own label (and options). */
export const STANDARD_LEAD_FORM_QUESTIONS = [
  "FULL_NAME",
  "FIRST_NAME",
  "LAST_NAME",
  "EMAIL",
  "PHONE",
] as const

/** Meta's limit on the privacy policy link text. */
export const LEAD_FORM_LINK_TEXT_MAX = 70
