import {
  AdsLeadErasedError,
  facebookLeadAdsAutomationService,
  facebookLeadAdsLeadService,
} from "@chatbotx.io/business"
import {
  announceLeadReceived,
  findContactInboxIdBySource,
} from "@chatbotx.io/business/ads-lead/lead-events"
import {
  adsLeadReceiptService,
  type ReceiptLease,
} from "@chatbotx.io/business/ads-lead/receipt-processing"
import { GOOGLE_LEAD_NETWORK } from "@chatbotx.io/business/ads-lead/webhook-endpoint"
import {
  contactSources,
  type FacebookLeadFieldMapping,
  FB_LEAD_STANDARD_FIELD_TARGET,
  type IntegrationType,
  LEGACY_LEAD_NETWORK,
} from "@chatbotx.io/database/partials"
import { AdsLeadLeaseLostError } from "@chatbotx.io/database/repositories/ads-lead"
import {
  getLead,
  type LeadFieldDatum,
} from "@chatbotx.io/integration-messenger/apis/leadgen"
import { classifyLeadFormError } from "@chatbotx.io/integration-messenger/apis/leadgen-forms"
import type { MessengerAuthValue } from "@chatbotx.io/integration-messenger/schema"
import type { IncomingContact } from "@chatbotx.io/sdk"
import { UnrecoverableError } from "bullmq"
import { logger } from "../../../lib/logger"
import { integrationService } from "../../../services/integrations"
import { detectContactAndConversation } from "../received-message"
import {
  applyContactField,
  extractPsidFromInboxUrl,
  findValue,
  recordAdAttribution,
  resolveFormName,
} from "./lead-fields"
import { assertStampMatchesBinding } from "./receipt"
import { runGoogleReceipt } from "./receipt-google"
import {
  classifyMetaTestLeadByIntent,
  verifyMetaTestLead,
} from "./receipt-test-lead"

const LEASE_RENEW_INTERVAL_MS = 60_000
/** After this many failed mappings (about three days with the backoff) a lead that still lacks a field is kept as it is: the data is never lost, but a field that can never be applied must not hold a drain forever. */
const MAX_MAPPING_FAILURES = 20

/** A category of the failure for the row (never the message, which may carry personal data). */
const failureReason = (error: unknown): string => {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined
  return typeof code === "string" || typeof code === "number"
    ? `graph:${code}`
    : "unexpected"
}

type Page = Awaited<
  ReturnType<
    typeof integrationService.identifyInboxAndIntegrationAuthFromIdentifier
  >
>

/**
 * Maps the lead's answers onto the contact, one reserved field at a time (a retry skips what
 * was applied). Returns the first field that could not be applied, if any.
 */
const mapAnswers = async (props: {
  lease: ReceiptLease
  contactId: string
  workspaceId: string
  mapping: FacebookLeadFieldMapping[]
  fieldData: LeadFieldDatum[]
}): Promise<string | undefined> => {
  let failedField: string | undefined
  for (const entry of props.mapping) {
    const value = findValue(props.fieldData, entry.key)
    if (!entry.target || entry.key === "inbox_url" || value === undefined) {
      continue
    }
    const isReserved = await adsLeadReceiptService.reserveMappingField(
      props.lease,
      entry.key,
    )
    if (!isReserved) {
      continue
    }
    try {
      await adsLeadReceiptService.assertHeld(props.lease)
      await applyContactField({
        workspaceId: props.workspaceId,
        contactId: props.contactId,
        target: entry.target,
        value,
      })
    } catch (error) {
      if (error instanceof AdsLeadLeaseLostError) {
        throw error
      }
      await adsLeadReceiptService.releaseMappingField(props.lease, entry.key)
      failedField ??= entry.key
    }
  }
  return failedField
}

/** The page the receipt was accepted for, still bound to the same workspace and route; ends the lead when it moved. */
const resolvePage = async (lease: ReceiptLease): Promise<Page | null> => {
  const route = lease.route
  if (!route?.receiptScope) {
    await adsLeadReceiptService.markPermanent(lease, "unstamped")
    return null
  }
  let page: Page
  try {
    page =
      await integrationService.identifyInboxAndIntegrationAuthFromIdentifier(
        route.integrationType as IntegrationType,
        route.integrationIdentifier,
      )
  } catch {
    // A disconnected Page can be reconnected: wait, never give up.
    await adsLeadReceiptService.markRetryable(lease, "disconnected")
    return null
  }
  try {
    await assertStampMatchesBinding({ receiptScope: route.receiptScope }, page)
  } catch (error) {
    if (!(error instanceof UnrecoverableError)) {
      throw error
    }
    await adsLeadReceiptService.markPermanent(lease, "rebound")
    return null
  }
  if (page.inbox.workspaceId !== lease.workspaceId) {
    await adsLeadReceiptService.markPermanent(lease, "rebound")
    return null
  }
  return page
}

/** A test lead is kept (answers, history, the Test tag) with no contact, mapping, counter, event or trigger. */
const finishTestLead = async (props: {
  lease: ReceiptLease
  formName?: string
}): Promise<void> => {
  const testLease = await adsLeadReceiptService.markTest(props.lease)
  await adsLeadReceiptService.complete(testLease, {
    matchedAutomationId: null,
    formName: props.formName,
  })
}

/**
 * A test lead we asked for. The answers are kept when Meta still has the lead; a test lead the
 * customer already deleted is finished without them, so the receipt does not retry a lead that is gone.
 */
const runKnownTestLead = async (props: {
  lease: ReceiptLease
  route: NonNullable<ReceiptLease["route"]>
  auth: MessengerAuthValue
  formId: string | null
}): Promise<void> => {
  const { route, auth, formId } = props
  // Marked before any Graph read, so a read that has to retry never leaves a test among the real leads.
  const lease = await adsLeadReceiptService.markTest(props.lease)
  const { accessToken } = auth.tokens
  const { version } = auth.metadata
  try {
    const lead = await getLead(lease.leadgenId, accessToken, version)
    const createdAt = lead.created_time ? new Date(lead.created_time) : null
    await adsLeadReceiptService.storeFetched(lease, {
      answers: lead.field_data ?? [],
      submittedAt:
        createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt : null,
    })
  } catch (error) {
    // Only a lead Meta says is gone (the customer deleted the test lead) is finished without
    // its answers; a throttled or failing read retries so the answers are not lost.
    if (
      error instanceof AdsLeadLeaseLostError ||
      classifyLeadFormError(
        error as Parameters<typeof classifyLeadFormError>[0],
      ).kind !== "notFound"
    ) {
      throw error
    }
    logger.info(
      { err: error, leadId: lease.id },
      "a deleted test lead is finished without its answers",
    )
  }
  const formName = formId
    ? await resolveFormName({
        pageId: route.integrationIdentifier,
        formId,
        accessToken,
        version,
      })
    : undefined
  await adsLeadReceiptService.complete(lease, {
    matchedAutomationId: null,
    formName,
  })
}

const runMetaReceipt = async (lease: ReceiptLease): Promise<void> => {
  const page = await resolvePage(lease)
  const route = lease.route
  if (!(page && route)) {
    return
  }
  const { inbox, integrationRow } = page
  const auth = integrationRow.auth as MessengerAuthValue
  const formId = lease.formId ?? route.formId

  const byIntent = lease.isTest
    ? "test"
    : await classifyMetaTestLeadByIntent({ lease, formId })
  if (byIntent === "pending") {
    // The create request of a test lead we made has not answered yet: decide on the next attempt.
    await adsLeadReceiptService.markRetryable(lease, "testPending")
    return
  }
  if (byIntent === "test") {
    await runKnownTestLead({ lease, route, auth, formId })
    return
  }

  const lead = await getLead(
    lease.leadgenId,
    auth.tokens.accessToken,
    auth.metadata.version,
  )
  const fieldData = lead.field_data ?? []
  const automation = await facebookLeadAdsAutomationService.findMatching({
    workspaceId: inbox.workspaceId,
    pageId: route.integrationIdentifier,
    formId,
  })
  const formName =
    automation?.formName ??
    (await resolveFormName({
      pageId: route.integrationIdentifier,
      formId,
      accessToken: auth.tokens.accessToken,
      version: auth.metadata.version,
    }))
  const createdAt = lead.created_time ? new Date(lead.created_time) : null
  await adsLeadReceiptService.storeFetched(lease, {
    answers: fieldData,
    submittedAt:
      createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt : null,
    formName,
  })

  if ((await verifyMetaTestLead({ lease, formId, auth })) === "test") {
    await finishTestLead({ lease, formName })
    return
  }

  const inboxUrl = findValue(fieldData, "inbox_url")
  const psid = inboxUrl ? extractPsidFromInboxUrl(inboxUrl) : undefined
  const identity = {
    workspaceId: inbox.workspaceId,
    network: LEGACY_LEAD_NETWORK,
    leadgenId: lease.leadgenId,
  }
  let contactId = lease.contactId
  if (psid && !contactId) {
    await adsLeadReceiptService.assertHeld(lease)
    const fullName = findValue(fieldData, "full_name")
    const incomingContact: IncomingContact = {
      sourceId: psid,
      firstName: fullName,
      displayName: fullName,
    }
    // A brand-new contact records its lead identity inside its own creation transaction.
    const { contact } = await detectContactAndConversation({
      incomingContact,
      inbox,
      integrationRow,
      source: contactSources.enum.ads,
      onNewContact: (tx, created) =>
        facebookLeadAdsLeadService.linkNewContact(
          { ...identity, contactId: created.contactId },
          tx,
        ),
    })
    const isLinked = await facebookLeadAdsLeadService.linkExistingContact({
      ...identity,
      contactId: contact.id,
      leadId: lease.id,
      processingToken: lease.token,
    })
    if (!isLinked) {
      await adsLeadReceiptService.markRetryable(lease, "contactGone")
      return
    }
    contactId = contact.id
  }

  if (!lease.steps.attributedAt) {
    await adsLeadReceiptService.assertHeld(lease)
    await recordAdAttribution({
      leadId: lease.id,
      leadgenId: lease.leadgenId,
      adgroupId: lease.adgroupId ?? undefined,
      accessToken: auth.tokens.accessToken,
      version: auth.metadata.version,
    })
    await adsLeadReceiptService.markStep(lease, "attributedAt")
  }

  let failedField: string | undefined
  if (contactId && automation) {
    // A specific-form automation carries an explicit mapping; "all forms" maps the standard fields.
    const mapping: FacebookLeadFieldMapping[] =
      automation.fieldMapping.length > 0
        ? automation.fieldMapping
        : fieldData
            .filter((datum) => FB_LEAD_STANDARD_FIELD_TARGET[datum.name])
            .map((datum) => ({
              key: datum.name,
              label: datum.name,
              type: "",
              target: FB_LEAD_STANDARD_FIELD_TARGET[datum.name] ?? null,
            }))
    failedField = await mapAnswers({
      lease,
      contactId,
      workspaceId: inbox.workspaceId,
      mapping,
      fieldData,
    })
  }

  if (
    failedField &&
    Number(lease.steps.mappingFailures ?? 0) + 1 < MAX_MAPPING_FAILURES
  ) {
    await adsLeadReceiptService.markPartial(lease, failedField)
    return
  }
  if (contactId && !lease.steps.triggerAnnouncedAt) {
    // A step of its own, before the lead is completed: a queue that is down fails the run and
    // the receipt is retried, so the trigger is never lost; a retry skips a step that finished.
    await adsLeadReceiptService.assertHeld(lease)
    await announceLeadReceived({
      workspaceId: inbox.workspaceId,
      leadId: lease.id,
      contactId,
      contactInboxId: psid
        ? await findContactInboxIdBySource({
            inboxId: inbox.id,
            sourceId: psid,
          })
        : undefined,
      network: LEGACY_LEAD_NETWORK,
      adNetwork: LEGACY_LEAD_NETWORK,
      source: "form",
      formId,
      adId: await adsLeadReceiptService.readAdId(lease),
    })
    await adsLeadReceiptService.markStep(lease, "triggerAnnouncedAt")
  }
  await adsLeadReceiptService.complete(lease, {
    matchedAutomationId: automation?.id ?? null,
    formName,
    incompleteReason: failedField ? `mapping:${failedField}` : undefined,
  })
}

/** How each network's receipt is processed; Meta reads the lead from the Page, Google delivered it whole. */
const receiptRunners: Record<string, (lease: ReceiptLease) => Promise<void>> = {
  [LEGACY_LEAD_NETWORK]: runMetaReceipt,
  [GOOGLE_LEAD_NETWORK]: runGoogleReceipt,
}

const runReceipt = async (lease: ReceiptLease): Promise<void> => {
  const run = receiptRunners[lease.network]
  if (!run) {
    await adsLeadReceiptService.markPermanent(lease, "unknownNetwork")
    return
  }
  await run(lease)
}

/**
 * Processes one receipt under a lease: claims it (the claim decides whether it is a
 * duplicate of a lead the first processor handled, erased, or has to wait), runs the steps
 * with every write fenced by the lease, and records the outcome. A failure is retryable
 * and never deletes the row; a lost lease stops silently.
 */
export const processReceipt = async (receiptId: string): Promise<void> => {
  const claim = await adsLeadReceiptService.claim(receiptId)
  if (claim.kind !== "claimed") {
    return
  }
  const { lease } = claim
  const renewal = setInterval(() => {
    adsLeadReceiptService.renewLease(lease).catch((err: unknown) => {
      logger.warn(
        { err, leadId: lease.id },
        "lead receipt lease renewal failed",
      )
    })
  }, LEASE_RENEW_INTERVAL_MS)
  renewal.unref()
  try {
    await runReceipt(lease)
  } catch (error) {
    // Lease lost, or the lead was erased meanwhile: whoever holds it now owns the row.
    if (
      error instanceof AdsLeadLeaseLostError ||
      error instanceof AdsLeadErasedError
    ) {
      return
    }
    logger.warn(
      { err: error, leadId: lease.id },
      "lead receipt processing failed, will retry",
    )
    await adsLeadReceiptService
      .markRetryable(lease, failureReason(error))
      .catch((markError: unknown) => {
        if (!(markError instanceof AdsLeadLeaseLostError)) {
          throw markError
        }
      })
  } finally {
    clearInterval(renewal)
  }
}
