"use server"

import {
  adsConversionService,
  testAdsConversionRule,
} from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import {
  adsConversionRuleIdParams,
  batchCreateAdsConversionRulesPublicRequest,
  createAdsConversionRulePublicRequest,
  testAdsConversionRulePublicRequest,
  updateAdsConversionRulePublicRequest,
} from "@/features/ads/schema/public"
import {
  conversionsActionClient,
  conversionsActionClientAllowExpired,
} from "@/lib/safe-action"
import { contactAccessGuardFor, memberScopeOf } from "../lib/caller-scope"
import { ruleRefusalOf } from "../lib/rule-errors"
import { settleRefusal, settleTestSend } from "../lib/settle-refusal"

// Auto send rules from the Conversions page, gated by `conversions`. The same
// operations as the `ads.*Rule` public routes; the signed-in member is the
// rule's author. Enabling or disabling a rule is an update with only `enabled`.

export const createConversionRuleAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(createAdsConversionRulePublicRequest)
  .action(
    async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) =>
      await settleRefusal(
        () =>
          adsConversionService.createFromRequest({
            workspaceId,
            editor: { kind: "member", userId: ctx.user.id },
            request: parsedInput,
          }),
        ruleRefusalOf,
      ),
  )

export const updateConversionRuleAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(
    adsConversionRuleIdParams.and(updateAdsConversionRulePublicRequest),
  )
  .action(
    async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) =>
      await settleRefusal(
        () =>
          adsConversionService.updateFromRequest({
            workspaceId,
            editor: { kind: "member", userId: ctx.user.id },
            request: parsedInput,
          }),
        ruleRefusalOf,
      ),
  )

/** Allowed on an expired trial (invariant 14). */
export const deleteConversionRuleAction = conversionsActionClientAllowExpired
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(adsConversionRuleIdParams)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput }) => {
    await adsConversionService.remove({ id: parsedInput.id, workspaceId })
  })

export const batchCreateConversionRulesAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(batchCreateAdsConversionRulesPublicRequest)
  .action(
    async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => ({
      results: await adsConversionService.batchCreate(
        { ...parsedInput, workspaceId },
        { kind: "member", userId: ctx.user.id },
      ),
    }),
  )

/** Posts to Meta Test Events for one contact the member may see; nothing is recorded. */
export const testConversionRuleAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(
    adsConversionRuleIdParams.extend(testAdsConversionRulePublicRequest.shape),
  )
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) =>
    settleTestSend(workspaceId, async () => {
      const { contactId } = await testAdsConversionRule(
        { ...parsedInput, workspaceId },
        {
          assertContactAccess: contactAccessGuardFor(memberScopeOf(ctx)),
        },
      )
      return { contactId }
    }),
  )
