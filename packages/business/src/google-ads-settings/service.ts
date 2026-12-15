import {
  DISABLED_ORDER_PURCHASE,
  type GoogleAdsConsent,
  type GoogleAdsOrderPurchase,
  type GoogleAdsSettingsDocument,
  googleAdsConsentSchema,
  googleAdsOrderPurchaseSchema,
  googleAdsSettingsDocumentSchema,
  NOT_PROVIDED_CONSENT,
} from "@chatbotx.io/database/partials"
import { googleAdsSettingsRepository } from "@chatbotx.io/database/repositories"
import { BaseService } from "../base.service"
import { validationException } from "../errors"

/** A row's document, `null` when there is no row or it cannot be read. */
const documentOf = (
  row: { settings: unknown } | null,
): GoogleAdsSettingsDocument | null => {
  if (!row) {
    return null
  }
  const document = googleAdsSettingsDocumentSchema.safeParse(row.settings)
  return document.success ? document.data : null
}

export type GoogleAdsConsentLoad =
  | { status: "absent"; consent: typeof NOT_PROVIDED_CONSENT }
  | { status: "ok"; consent: GoogleAdsConsent }
  | { status: "invalid" }

/**
 * Workspace-owned Google Ads options (they outlive a disconnect). Not cached:
 * one indexed row per conversion is cheap, and a saved change must apply to the
 * very next conversion with no invalidation step.
 */
class GoogleAdsSettingsService extends BaseService {
  /** The stored document, `null` when there is no row or it cannot be read. */
  private async readDocument(
    workspaceId: string,
  ): Promise<GoogleAdsSettingsDocument | null> {
    return documentOf(
      await googleAdsSettingsRepository.findByWorkspaceId(workspaceId),
    )
  }

  /**
   * No row is "absent" (nothing provided); a row that fails the versioned
   * document schema, unknown version included, is "invalid" so a caller can
   * refuse instead of guessing.
   */
  async getConsent(workspaceId: string): Promise<GoogleAdsConsentLoad> {
    const row = await googleAdsSettingsRepository.findByWorkspaceId(workspaceId)
    if (!row) {
      return { status: "absent", consent: NOT_PROVIDED_CONSENT }
    }
    const document = googleAdsSettingsDocumentSchema.safeParse(row.settings)
    if (!document.success) {
      return { status: "invalid" }
    }
    return { status: "ok", consent: document.data.consent }
  }

  async updateConsent(
    workspaceId: string,
    consent: GoogleAdsConsent,
  ): Promise<GoogleAdsConsent> {
    const parsed = googleAdsConsentSchema.safeParse(consent)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      throw validationException(
        issue?.path.join(".") || "consent",
        issue?.message ?? "Invalid Google Ads consent",
      )
    }
    // Read and written under one per-workspace lock: a concurrent order
    // setting save is kept, never overwritten with what was read before it.
    await googleAdsSettingsRepository.updateSettings(workspaceId, (row) => {
      const current = documentOf(row)
      return {
        version: 1,
        consent: parsed.data,
        ...(current?.orderPurchase
          ? { orderPurchase: current.orderPurchase }
          : {}),
      }
    })
    return parsed.data
  }

  /**
   * Which conversion action a confirmed and paid Inbox order is reported to.
   * Off when never set (or the stored document cannot be read).
   */
  async getOrderPurchase(workspaceId: string): Promise<GoogleAdsOrderPurchase> {
    const document = await this.readDocument(workspaceId)
    return document?.orderPurchase ?? DISABLED_ORDER_PURCHASE
  }

  /**
   * Saves the order setting next to the consent (which is kept). The caller
   * checks the action against the synced account (`integrationGoogleAdsService`).
   */
  async updateOrderPurchase(
    workspaceId: string,
    orderPurchase: GoogleAdsOrderPurchase,
  ): Promise<GoogleAdsOrderPurchase> {
    const parsed = googleAdsOrderPurchaseSchema.safeParse(orderPurchase)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      throw validationException(
        issue?.path.join(".") || "orderPurchase",
        issue?.message ?? "Invalid Google Ads order setting",
      )
    }
    if (parsed.data.enabled && !parsed.data.conversionActionId) {
      throw validationException(
        "conversionActionId",
        "Choose the conversion action orders are reported to.",
      )
    }
    // Under the same lock as `updateConsent`, so a concurrent consent save is kept.
    await googleAdsSettingsRepository.updateSettings(workspaceId, (row) => ({
      version: 1,
      consent: documentOf(row)?.consent ?? NOT_PROVIDED_CONSENT,
      orderPurchase: parsed.data,
    }))
    return parsed.data
  }
}

export const googleAdsSettingsService = new GoogleAdsSettingsService()
