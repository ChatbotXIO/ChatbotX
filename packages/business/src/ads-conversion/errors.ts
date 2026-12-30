import { DeclaredRequestError, declaredErrorBody } from "../declared-error"

/**
 * Declared failures of editing an Ads conversion rule. Each code is a stable
 * contract: the API layers declare it on the routes that can throw it.
 */
export const adsConversionRuleErrors = {
  ruleVersionConflict: {
    code: "ruleVersionConflict",
    status: 409,
    message: "The rule was changed by someone else. Reload it and try again.",
  },
  invalidRule: {
    code: "invalidRule",
    status: 422,
    message: "The rule is not valid.",
  },
  frequencyNotSupported: {
    code: "frequencyNotSupported",
    status: 400,
    message:
      "Frequency only applies to rules on a tag, keyword, reply or template. Order and contact-info rules send once per occurrence by themselves.",
  },
  audienceNotSupported: {
    code: "audienceNotSupported",
    status: 400,
    message:
      "This audience is not available for this destination. Omit `audience` or send `adAttributed`.",
  },
  destinationFailed: {
    code: "destinationFailed",
    status: 500,
    message: "This destination could not be processed. Try again.",
  },
  templateNotInDestination: {
    code: "templateNotInDestination",
    status: 422,
    message:
      "A template of this rule belongs to another destination. Pick templates of this destination, or create the rule on it by itself.",
  },
} as const satisfies Record<
  string,
  { code: string; status: number; message: string }
>

export type AdsConversionRuleErrorKey = keyof typeof adsConversionRuleErrors

/** The `{ code, message }` a per-destination result carries. */
export const adsConversionRuleErrorBody = (key: AdsConversionRuleErrorKey) =>
  declaredErrorBody(adsConversionRuleErrors, key)

/** A declared failure of editing a rule, thrown for the whole request. */
export class AdsConversionRuleError extends DeclaredRequestError<AdsConversionRuleErrorKey> {
  constructor(key: AdsConversionRuleErrorKey) {
    super(adsConversionRuleErrors, key)
  }
}
