import type { PlatformAiUsageChargeMode } from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { isCloud } from "../keys"
import { logger } from "../logger"
import {
  type QuotaPeriodSnapshot,
  quotaEnforcementService,
} from "../quota-enforcement/service"
import { workspaceUsageService } from "../workspace-usage/service"
import {
  type PlatformAdmission,
  registerPlatformAdmissionHandler,
} from "./admission"
import { aiPlatformCredentialService } from "./service"
import {
  AiPlatformAdmissionError,
  type PlatformAiGrant,
  type PlatformCallMetadata,
} from "./types"
import {
  type PlatformAiBreakdownDims,
  platformAiUsageBreakdown,
} from "./usage-breakdown"

/**
 * Room left above the deduction for the reply that usually follows. Checked,
 * never consumed nor held: it lowers, but does not remove, the chance the
 * reply is then blocked by the send gate.
 */
export const PLATFORM_AI_RESERVE_HEADROOM = 1

type ChargeMode = PlatformAiUsageChargeMode | "none"

/** The surcharge mode, from the grant only (see `admitPlatformCall`). */
export const chargeModeFor = (grant: PlatformAiGrant): ChargeMode => {
  if (grant.credentialScope === "platform") {
    return "platform"
  }
  return grant.ownerId === grant.credentialOwnerId ? "none" : "subAccountOnly"
}

const noopAdmission = (requestId: string): PlatformAdmission => ({
  requestId,
  settle: () => Promise.resolve(),
  release: () => Promise.resolve(),
})

const providerOf = (grant: PlatformAiGrant): string =>
  grant.credentialKind === "agent" ? grant.provider : grant.providerKind

/** What an admitted request keeps in memory until its HTTP outcome is known. */
type AdmittedCharge = {
  requestId: string
  workspaceId: string
  count: number
  quotaPeriods: QuotaPeriodSnapshot[]
  dims: PlatformAiBreakdownDims
}

/**
 * Charges platform-key AI calls on the bot-message quota the way a bot message
 * is charged: the live Redis counter admits atomically, then one autocommit
 * upsert per quota level writes the durable `UserQuota` usage. No per-request
 * row and no row lock. The outcome of each request is kept in the returned
 * handle (in memory): `release` refunds exactly what was charged, `settle`
 * only records the breakdown. A process that dies in between keeps the charge
 * (the safe side for billing). Per-day totals go to `PlatformAiUsageDaily`
 * through Redis counters and a scheduled flush; per-request evidence is the
 * structured log line only.
 */
class PlatformAiUsageService {
  /** The registered admission: model gate (cached), then the charge. */
  async admit(
    grant: PlatformAiGrant,
    call: PlatformCallMetadata,
  ): Promise<PlatformAdmission> {
    const gate = await aiPlatformCredentialService.readModelGate({
      credentialId: grant.credentialId,
      model: call.model,
      capability: call.capability,
    })
    if (!gate.ok) {
      throw new AiPlatformAdmissionError(gate.reason)
    }
    return await this.reserve({
      grant,
      call,
      deductionMessages: gate.deductionMessages,
    })
  }

  async reserve(input: {
    grant: PlatformAiGrant
    call: PlatformCallMetadata
    deductionMessages: number
  }): Promise<PlatformAdmission> {
    const { grant, call, deductionMessages } = input
    const requestId = createId()
    const mode = chargeModeFor(grant)
    if (mode === "none" || deductionMessages <= 0) {
      return noopAdmission(requestId)
    }

    const targets = await quotaEnforcementService.resolveSurchargeTargets({
      userId: grant.ownerId,
      level: mode === "platform" ? "pooled" : "userOnly",
    })
    const result = await quotaEnforcementService.admitSurcharge({
      targets,
      count: deductionMessages,
      headroom: PLATFORM_AI_RESERVE_HEADROOM,
      whenUnlimited: this.whenUnlimited(mode),
    })
    if (!result.ok) {
      throw new AiPlatformAdmissionError("quotaExceeded")
    }
    if (!result.consumed) {
      return noopAdmission(requestId)
    }

    await workspaceUsageService
      .increment(grant.workspaceId, "botMessages", deductionMessages)
      .catch((err: unknown) =>
        logger.warn(
          { err, requestId, workspaceId: grant.workspaceId },
          "Platform AI surcharge: workspace usage display increment failed",
        ),
      )
    return this.handleFor({
      requestId,
      workspaceId: grant.workspaceId,
      count: deductionMessages,
      quotaPeriods: result.quotaPeriods,
      dims: {
        ownerId: grant.ownerId,
        credentialId: grant.credentialId,
        chargeMode: mode,
        provider: providerOf(grant),
        model: call.model,
        capability: call.capability,
      },
    })
  }

  /** Records the breakdown and the log line; never throws. */
  private async settle(
    charge: AdmittedCharge,
    outcome: "succeeded" | "unknown",
  ): Promise<void> {
    logger.info(
      { ...this.logFields(charge), outcome },
      "Platform AI usage charged",
    )
    await platformAiUsageBreakdown.record(charge.dims, {
      chargedRequests: 1,
      unknownRequests: outcome === "unknown" ? 1 : 0,
      deductionTotal: charge.count,
    })
  }

  /**
   * Refunds exactly what was charged (monthly only into the same cycle), then
   * the workspace display counter. Never throws.
   */
  private async release(charge: AdmittedCharge): Promise<void> {
    logger.info(
      { ...this.logFields(charge), outcome: "released" },
      "Platform AI usage released",
    )
    await quotaEnforcementService.releaseSurcharge({
      quotaPeriods: charge.quotaPeriods,
      count: charge.count,
    })
    await workspaceUsageService
      .decrement(charge.workspaceId, "botMessages", charge.count)
      .catch((err: unknown) =>
        logger.warn(
          { err, requestId: charge.requestId },
          "Platform AI surcharge: workspace usage display decrement failed",
        ),
      )
    await platformAiUsageBreakdown.record(charge.dims, { releasedRequests: 1 })
  }

  /** Folds the Redis breakdown counters into `PlatformAiUsageDaily`. */
  flushBreakdown(): Promise<number> {
    return platformAiUsageBreakdown.flush()
  }

  /** Retention: drops breakdown rows past the window (bounded, daily). */
  purgeExpiredBreakdown(now: Date = new Date()): Promise<number> {
    return platformAiUsageBreakdown.purgeExpired(now)
  }

  private whenUnlimited(mode: PlatformAiUsageChargeMode) {
    if (mode === "subAccountOnly") {
      return "consume" as const
    }
    return isCloud() ? ("refuse" as const) : ("skip" as const)
  }

  private logFields(charge: AdmittedCharge) {
    return {
      requestId: charge.requestId,
      workspaceId: charge.workspaceId,
      deductionMessages: charge.count,
      ...charge.dims,
    }
  }

  /**
   * The first of `settle` / `release` ends the request; a later call is a
   * no-op (never refund a settled request, never refund twice).
   */
  private handleFor(charge: AdmittedCharge): PlatformAdmission {
    let ended = false
    const end = async (run: () => Promise<void>) => {
      if (ended) {
        return
      }
      ended = true
      try {
        await run()
      } catch (err) {
        logger.error(
          { err, requestId: charge.requestId },
          "Platform AI usage: ending a request failed",
        )
      }
    }
    return {
      requestId: charge.requestId,
      settle: (outcome) => end(() => this.settle(charge, outcome)),
      release: () => end(() => this.release(charge)),
    }
  }
}

export const platformAiUsageService = new PlatformAiUsageService()

registerPlatformAdmissionHandler((grant, call) =>
  platformAiUsageService.admit(grant, call),
)
