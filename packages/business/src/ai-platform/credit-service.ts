import {
  type AiCredits,
  userQuotaRepository,
} from "@chatbotx.io/database/repositories"
import { logger } from "../logger"
import { userQuotaService } from "../user-quota/service"
import { providerModelKey } from "./catalog"
import {
  costPicoToMicroUsd,
  costPicoUsd,
  milliCreditsToString,
  type PlatformAiTokenUsage,
  toMilliCredits,
} from "./pricing"
import { normalizeAIModelId } from "./provider-model-id"
import { referenceCost } from "./reference-cost"
import { AiPlatformError, type PlatformAiBilling } from "./types"
import { aiPlatformUsageService } from "./usage-service"

export type { AiCredits } from "@chatbotx.io/database/repositories"

/** What one charged call came to. */
export type AiPlatformChargeResult = {
  /** Credits added to `aiCreditUsed` (0 when free), in milli-credits. */
  milliCredits: bigint
  /** Provider cost price, whole micro-USD (rounded up). */
  costMicroUsd: bigint
  /** A token count the pricing needed was missing and counted as 0. */
  usageMissing: boolean
}

/**
 * AI credit balances and the runtime charge. `aiCreditLimit` is written only
 * by enterprise `publishEntitlements` (top-ups, grants); OSS only adds to
 * `aiCreditUsed` (in `charge`). There is no `adjust`.
 */
class AiPlatformCreditService {
  /**
   * `{limit, used, remaining}` as exact numeric strings, straight from the
   * database (`remaining` computed in SQL, may be slightly negative).
   * `undefined` when the owner has no `UserQuota` row.
   */
  getCredits(ownerId: string): Promise<AiCredits | undefined> {
    return userQuotaRepository.getAiCredits(ownerId)
  }

  /**
   * Refuses to start a run when the owner has no AI credits left
   * (`aiCreditLimit - aiCreditUsed <= 0`, or no `UserQuota` row at all):
   * `AiPlatformError("creditsExhausted")`, before any provider call. A free
   * grant (the owner holds the key) is never refused. Called once per run;
   * the run may then go slightly negative (no reservation).
   */
  async assertCanStart(
    billing: Pick<PlatformAiBilling, "ownerId" | "free">,
  ): Promise<void> {
    if (billing.free) {
      return
    }
    const credits = await this.getCredits(billing.ownerId)
    if (!credits || Number(credits.remaining) <= 0) {
      throw new AiPlatformError("creditsExhausted")
    }
  }

  /**
   * Charges one successful provider call, one path for every case: cost price
   * from the model's pricing and the reported usage, credits = cost with the
   * tenant's markup (0 when free), added atomically to the owner's
   * `aiCreditUsed`, then the Daily rollup (best effort: a failure there is
   * logged and never fails the charge). Never writes `aiCreditLimit`.
   *
   * Throws when adding to `aiCreditUsed` fails (logged first with the credits,
   * for reconciliation); the caller logs and keeps the AI result.
   */
  async charge(
    billing: PlatformAiBilling,
    call: { model: string; usage: PlatformAiTokenUsage | undefined },
  ): Promise<AiPlatformChargeResult> {
    const context = {
      callId: crypto.randomUUID(),
      action: "aiPlatform.charge",
      workspaceId: billing.workspaceId,
      ownerId: billing.ownerId,
      tenantId: billing.tenantId,
      provider: billing.provider,
      model: call.model,
      free: billing.free,
    }
    const pricing = billing.models.find(
      ({ model }) => model === call.model,
    )?.pricing
    if (!pricing) {
      // The factory only runs enabled models, so this is a model disabled
      // between resolving the grant and the call: nothing to price it with.
      logger.error(context, "AI Platform charge: model has no price")
      return { milliCredits: 0n, costMicroUsd: 0n, usageMissing: true }
    }

    const { costPico, divisor, usageMissing } = costPicoUsd(pricing, call.usage)
    if (usageMissing) {
      logger.warn(
        {
          ...context,
          usage: call.usage,
          unit: pricing.type,
          reconciliationRequired: true,
        },
        "AI Platform charge: usageMissing, missing measurements require reconciliation",
      )
    }
    const milliCredits = billing.free
      ? 0n
      : toMilliCredits(costPico, billing.markupBps, divisor)
    const costMicroUsd = costPicoToMicroUsd(costPico, divisor)
    const credits = milliCreditsToString(milliCredits)

    if (milliCredits > 0n) {
      try {
        const balance = await userQuotaRepository.incrementAiCreditUsed(
          billing.ownerId,
          credits,
        )
        if (!balance) {
          throw new Error("AI quota disappeared before debit")
        }
        if (Number(balance.remaining) < 0) {
          logger.warn(
            { ...context, remaining: balance.remaining },
            "AI Platform negative credit balance",
          )
        }
      } catch (err) {
        logger.error(
          {
            ...context,
            err,
            credits,
            reconciliationRequired: true,
            costMicroUsd: costMicroUsd.toString(),
          },
          "AI Platform charge: failed to add to aiCreditUsed",
        )
        throw err
      }
      try {
        await userQuotaService.invalidate(billing.ownerId)
      } catch (err) {
        logger.warn(
          { ...context, err },
          "AI Platform charge: failed to invalidate the quota cache",
        )
      }
    }

    try {
      await aiPlatformUsageService.record({
        billing,
        model: call.model,
        inputTokens: call.usage?.inputTokens ?? 0,
        outputTokens: call.usage?.outputTokens ?? 0,
        audioDurationMs: call.usage?.audioDurationMs ?? 0,
        costMicroUsd: Number(costMicroUsd),
        creditsCharged: credits,
      })
    } catch (err) {
      logger.error(
        { ...context, err, credits, reconciliationRequired: true },
        "AI Platform charge: failed to record daily usage",
      )
    }

    const providerModel = normalizeAIModelId(
      billing.provider,
      providerModelKey(billing.modelEntries, call.model),
    )
    const estimate =
      call.usage && pricing.type === "token"
        ? referenceCost(billing.provider, providerModel, call.usage, new Date())
        : undefined
    logger.info(
      {
        ...context,
        providerModel,
        responseModel: call.usage?.responseModel,
        referencePicoUsd: estimate?.toString(),
        referenceIncomplete: pricing.type === "token" && estimate === undefined,
        usageMissing,
        audioDurationMs: call.usage?.audioDurationMs,
        inputTokens: call.usage?.inputTokens,
        outputTokens: call.usage?.outputTokens,
        credits,
        costMicroUsd: costMicroUsd.toString(),
      },
      "AI Platform charge",
    )
    return { milliCredits, costMicroUsd, usageMissing }
  }
}

export const aiPlatformCreditService = new AiPlatformCreditService()
