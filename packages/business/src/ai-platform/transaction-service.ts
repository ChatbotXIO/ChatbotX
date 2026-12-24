import {
  type PlatformAiChargeStatus,
  type PlatformAiProvider,
  ROOT_TENANT_ID,
} from "@chatbotx.io/database/partials"
import {
  platformAiChargeRepository,
  userRepository,
} from "@chatbotx.io/database/repositories"
import type { PlatformAiChargeModel } from "@chatbotx.io/database/types"
import { credentialOwnerOf, tenantOfScope } from "./scope"
import type { AiPlatformScope } from "./types"

type TransactionQuery = {
  scope: AiPlatformScope
  from: string
  to: string
  ownerEmail?: string
  workspaceId?: string
  status?: PlatformAiChargeStatus
  provider?: PlatformAiProvider
  model?: string
  feature?: string
  free?: boolean
}

type Cursor = { createdAt: string; callId: string }

const filterOf = async ({
  scope,
  ownerEmail,
  ...filters
}: TransactionQuery) => {
  const tenantId = tenantOfScope(scope)
  const keyOwnerId = credentialOwnerOf(scope)
  let ownerId: string | undefined
  if (ownerEmail) {
    const email = ownerEmail.trim().toLowerCase()
    ownerId = (await userRepository.findIdByEmail({ tenantId, email }))?.id
    if (!ownerId && scope.kind === "reseller") {
      const root = await userRepository.findIdByEmail({
        tenantId: ROOT_TENANT_ID,
        id: scope.userId,
        email,
      })
      if (root?.id === scope.userId) {
        ownerId = root.id
      }
    }
    if (!ownerId) {
      return
    }
  }
  return { ...filters, tenantId, keyOwnerId, ownerId }
}

// Use snapshot IDs. A workspace may belong to another tenant by the time
// someone investigates a historical charge.
const transactionRow = (row: PlatformAiChargeModel) => ({
  callId: row.callId,
  createdAt: row.createdAt.toISOString(),
  workspaceId: row.workspaceId,
  feature: row.feature,
  model: row.model,
  provider: row.provider,
  providerModelId: row.providerModelId,
  creditsCharged: row.creditsCharged,
  free: row.free,
  status: row.status,
})

export type PlatformAiTransactionRow = ReturnType<typeof transactionRow>

export const aiPlatformTransactionService = {
  async listForScope({
    cursor,
    ...query
  }: TransactionQuery & { cursor?: Cursor }) {
    const filter = await filterOf(query)
    if (!filter) {
      return { rows: [], nextCursor: undefined }
    }
    const page = await platformAiChargeRepository.listForTenant({
      ...filter,
      cursor,
      limit: 25,
    })
    return {
      rows: page.rows.map(transactionRow),
      nextCursor: page.nextCursor,
    }
  },

  // Direct lookup intentionally has no date restriction. Check both snapshot
  // tenant and credential owner before returning any pricing or identity.
  async findForScope({
    scope,
    callId,
  }: {
    scope: AiPlatformScope
    callId: string
  }) {
    const tenantId = tenantOfScope(scope)
    const row = await platformAiChargeRepository.findForTenant(tenantId, callId)
    if (
      !row ||
      row.tenantId !== tenantId ||
      row.keyOwnerId !== credentialOwnerOf(scope)
    ) {
      return null
    }
    const owner = await userRepository.findById(row.ownerId)
    const ownerEmail =
      owner &&
      (owner.tenantId === tenantId ||
        (scope.kind === "reseller" &&
          owner.tenantId === ROOT_TENANT_ID &&
          owner.id === scope.userId))
        ? owner.email
        : null
    return {
      ...transactionRow(row),
      completedAt: row.completedAt?.toISOString() ?? null,
      ownerId: row.ownerId,
      ownerEmail,
      keyOwnerId: row.keyOwnerId,
      runId: row.runId,
      stepIndex: row.stepIndex,
      attempt: row.attempt,
      retrySource: row.retrySource,
      jobId: row.jobId,
      conversationId: row.conversationId,
      providerRequestId: row.providerRequestId,
      responseModel: row.responseModel,
      providerOutcome: row.providerOutcome,
      businessOutcome: row.businessOutcome,
      finishReason: row.finishReason,
      failureReason: row.failureReason,
      pricing: row.pricing,
      markupBps: row.markupBps,
      fixedCredits: row.fixedCredits,
      usage: row.usage,
      costMicroUsd: row.costMicroUsd,
    }
  },

  async summarizeForScope(query: TransactionQuery) {
    const filter = await filterOf(query)
    if (!filter) {
      return {
        calls: 0,
        creditsCharged: "0.000",
        costMicroUsd: "0",
        unknownCostCalls: 0,
      }
    }
    return await platformAiChargeRepository.summarizeForTenant(filter)
  },
}

export type PlatformAiTransactionDetail = NonNullable<
  Awaited<ReturnType<typeof aiPlatformTransactionService.findForScope>>
>
export type PlatformAiTransactionTotals = Awaited<
  ReturnType<typeof aiPlatformTransactionService.summarizeForScope>
>
