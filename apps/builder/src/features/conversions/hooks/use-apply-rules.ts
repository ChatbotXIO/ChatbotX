import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { toast } from "sonner"
import { useWorkspaceId } from "@/hooks/routing"
import { batchCreateConversionRulesAction } from "../actions/rule"
import { ruleOf } from "../lib/rule-sentence"

type AppliedRule = Parameters<typeof ruleOf>[0]

/**
 * What one application left: the rules created, the destinations that did not
 * take every rule and may be retried, and those that are not connected (a rule
 * cannot go there until they are).
 */
export type RuleApplication = {
  created: number
  failedTargets: string[]
  unconnectedTargets: string[]
  rejectionCodes: string[]
}

/**
 * Applies suggested rules to destinations, one batch create per rule (an
 * equivalent existing rule is skipped, so a retry never makes a second one).
 * A destination the server rejected, or every destination when the call itself
 * failed, is returned so the caller can offer a retry for just those.
 */
export function useApplyRules() {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const action = useAction(
    batchCreateConversionRulesAction.bind(null, workspaceId),
    {
      // The server's own text is English: say only what the member can act on.
      onError: () => {
        toast.error(t("conversions.error.actionFailed"))
      },
    },
  )

  const applyRules = async (
    rules: AppliedRule[],
    destinationKeys: string[],
  ): Promise<RuleApplication> => {
    let created = 0
    const failed = new Set<string>()
    const unconnected = new Set<string>()
    const rejectionCodes = new Set<string>()
    for (const rule of rules) {
      const result = await action.executeAsync({
        rule: ruleOf(rule),
        destinationKeys,
      })
      if (!result?.data) {
        for (const key of destinationKeys) {
          failed.add(key)
        }
        continue
      }
      for (const { status, destinationKey, error } of result.data.results) {
        created += status === "created" ? 1 : 0
        if (status !== "rejected") {
          continue
        }
        if (error?.code === "destinationNotConnected") {
          unconnected.add(destinationKey)
        } else {
          failed.add(destinationKey)
        }
        if (error?.code) {
          rejectionCodes.add(error.code)
        }
      }
    }
    return {
      created,
      failedTargets: [...failed],
      unconnectedTargets: [...unconnected],
      rejectionCodes: [...rejectionCodes],
    }
  }

  return { applyRules, isPending: action.isPending }
}
