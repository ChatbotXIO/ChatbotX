import { createId, zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  errorStateDefaultFn,
  errorStateSchema,
  successStateDefaultFn,
  successStateSchema,
} from "../states"
import { optionalTemplateOrStatic } from "./send-meta-capi-event"
import { stepTypes } from "./step-action"

/**
 * TikTok Events API standard events a chat can lead to. The names are
 * TikTok's own and go out unchanged.
 */
export const tiktokFlowEventNameValues = [
  "Purchase",
  "CompletePayment",
  "PlaceAnOrder",
  "InitiateCheckout",
  "AddToCart",
  "ViewContent",
  "Lead",
  "SubmitForm",
  "CompleteRegistration",
  "Contact",
  "Subscribe",
  "Schedule",
] as const
export const tiktokFlowEventNameSchema = z.enum(tiktokFlowEventNameValues)
export type TiktokFlowEventName = z.infer<typeof tiktokFlowEventNameSchema>

/** The longest order id the step keeps; it becomes part of TikTok's event id. */
export const TIKTOK_EVENT_ORDER_ID_MAX_LENGTH = 64

const validationKey = (key: string) => `flows.sendTiktokEvent.validation.${key}`

const valueStaticSchema = z
  .string()
  .trim()
  .regex(/^\d+(\.\d+)?$/, validationKey("valueInvalid"))
  .refine(
    (value) => Number(value) <= Number.MAX_SAFE_INTEGER,
    validationKey("valueInvalid"),
  )

const currencyStaticSchema = z
  .string()
  .trim()
  .toUpperCase()
  .pipe(z.string().regex(/^[A-Z]{3}$/, validationKey("currencyInvalid")))

const orderIdStaticSchema = z
  .string()
  .trim()
  .min(1)
  .max(TIKTOK_EVENT_ORDER_ID_MAX_LENGTH, validationKey("orderIdTooLong"))

/** The fields of the step; the worker resolves their `{{variables}}`. */
export const tiktokEventFieldsSchema = z.object({
  eventName: tiktokFlowEventNameSchema.describe(
    "TikTok standard event to report, e.g. `Purchase`, `Lead`, `Contact`.",
  ),
  value: optionalTemplateOrStatic(valueStaticSchema).describe(
    "Optional value as a decimal string, e.g. `49.90`, or a `{{variable}}`. Must be set together with `currency`.",
  ),
  currency: optionalTemplateOrStatic(currencyStaticSchema).describe(
    "ISO 4217 currency code, e.g. `VND`, or a `{{variable}}`. Must be set together with `value`.",
  ),
  orderId: optionalTemplateOrStatic(orderIdStaticSchema).describe(
    "Optional order or event id (up to 64 characters, or a `{{variable}}`): the same id is reported to TikTok once. Unset, every run of the step is a new event.",
  ),
})
export type TiktokEventFieldsSchema = z.infer<typeof tiktokEventFieldsSchema>

/** `value` and `currency` are set together, or not at all. */
export const requireTiktokValueAndCurrencyTogether = (
  data: { value?: string; currency?: string },
  ctx: z.RefinementCtx,
): void => {
  if (data.value && !data.currency) {
    ctx.addIssue({
      code: "custom",
      path: ["currency"],
      message: validationKey("currencyRequired"),
    })
  }
  if (data.currency && !data.value) {
    ctx.addIssue({
      code: "custom",
      path: ["value"],
      message: validationKey("valueRequired"),
    })
  }
}

export const sendTiktokEventSchema = tiktokEventFieldsSchema
  .extend({
    id: zodBigintAsString().describe(
      "Step id (numeric string), unique within the flow.",
    ),
    stepType: z
      .literal(stepTypes.enum.sendTiktokEvent)
      .describe('Step type discriminator: "sendTiktokEvent".'),
    states: z.tuple([successStateSchema, errorStateSchema]),
  })
  .superRefine(requireTiktokValueAndCurrencyTogether)
export type SendTiktokEventSchema = z.infer<typeof sendTiktokEventSchema>

export const sendTiktokEventDefaultFn = (): SendTiktokEventSchema => ({
  id: createId(),
  stepType: stepTypes.enum.sendTiktokEvent,
  eventName: "Purchase",
  value: undefined,
  currency: undefined,
  orderId: undefined,
  states: [successStateDefaultFn(), errorStateDefaultFn()],
})
