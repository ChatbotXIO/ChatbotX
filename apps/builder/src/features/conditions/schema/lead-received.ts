import { triggerEventTypes } from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import z from "zod"

const pin = (describe: string) =>
  z
    .string()
    .max(64)
    .nullish()
    .transform((value) => value || null)
    .describe(describe)

/** Empty text is "any", stored as null. */
const leadReceivedValue = z.object({
  network: pin(
    "Only leads of this network (`meta`; `none` for a conversation made into a lead). Omit or null for any network.",
  ),
  formId: pin(
    "Only leads of this network lead form (the `formId` of `ads.listLeads`). Omit or null for any form.",
  ),
  adAccountId: pin(
    "Only leads of an ad in this ad account (from `ads.listSyncHealthAccounts`). A lead whose ad is not known yet never matches. Omit or null for any ad account.",
  ),
})

export const leadReceived = z.object({
  id: zodBigintAsString()
    .optional()
    .describe(
      "Existing condition id (numeric string) when keeping a condition returned by `triggers.get`; omit for a new condition.",
    ),
  type: z
    .literal(triggerEventTypes.enum.leadReceived)
    .describe(
      'Condition type "leadReceived". Fires once when a lead from an ad arrives (or a conversation is made into a lead) for a contact, optionally narrowed by `value`.',
    ),
  value: leadReceivedValue
    .nullish()
    .transform(
      (value) => value ?? { network: null, formId: null, adAccountId: null },
    )
    .describe("Which leads the condition listens to."),
})

export const leadReceivedDefaultFn = () => ({
  type: triggerEventTypes.enum.leadReceived,
  value: { network: null, formId: null, adAccountId: null },
})
