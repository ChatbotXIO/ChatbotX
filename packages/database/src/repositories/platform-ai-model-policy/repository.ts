import {
  and,
  asc,
  count,
  type DatabaseClient,
  db,
  eq,
  inArray,
} from "../../client"
import type {
  PlatformAiCapability,
  PlatformAiPolicyRow,
} from "../../partials/platform-ai-policy"
import {
  platformAiCredentialModel,
  platformAiModelPolicyModel,
} from "../../schema"

/**
 * One runtime gate read: the credential's switch and the policy row of one
 * (model, capability). `deductionMessages: null` = model not enabled.
 */
export type PlatformAiGateRow = {
  enabled: boolean
  deductionMessages: number | null
}

const policyColumns = {
  model: platformAiModelPolicyModel.model,
  capability: platformAiModelPolicyModel.capability,
  deductionMessages: platformAiModelPolicyModel.deductionMessages,
}

class PlatformAiModelPolicyRepository {
  async listForCredential(props: {
    credentialId: string
    tx?: DatabaseClient
  }): Promise<PlatformAiPolicyRow[]> {
    const { credentialId, tx = db } = props
    return await tx
      .select(policyColumns)
      .from(platformAiModelPolicyModel)
      .where(eq(platformAiModelPolicyModel.credentialId, credentialId))
      .orderBy(
        asc(platformAiModelPolicyModel.capability),
        asc(platformAiModelPolicyModel.model),
      )
  }

  /** Enabled-row count per credential (the settings card's "no model enabled" state). */
  async countByCredentialIds(props: {
    credentialIds: string[]
    tx?: DatabaseClient
  }): Promise<Map<string, number>> {
    const { credentialIds, tx = db } = props
    if (credentialIds.length === 0) {
      return new Map()
    }
    const rows = await tx
      .select({
        credentialId: platformAiModelPolicyModel.credentialId,
        total: count(),
      })
      .from(platformAiModelPolicyModel)
      .where(inArray(platformAiModelPolicyModel.credentialId, credentialIds))
      .groupBy(platformAiModelPolicyModel.credentialId)
    return new Map(rows.map((row) => [row.credentialId, Number(row.total)]))
  }

  /**
   * The runtime gate in ONE query: credential switch + policy row, both by
   * index (credential PK, policy unique key). `undefined` = credential deleted.
   */
  async findGateRow(props: {
    credentialId: string
    model: string
    capability: PlatformAiCapability
    tx?: DatabaseClient
  }): Promise<PlatformAiGateRow | undefined> {
    const { credentialId, model, capability, tx = db } = props
    const [row] = await tx
      .select({
        enabled: platformAiCredentialModel.enabled,
        deductionMessages: platformAiModelPolicyModel.deductionMessages,
      })
      .from(platformAiCredentialModel)
      .leftJoin(
        platformAiModelPolicyModel,
        and(
          eq(
            platformAiModelPolicyModel.credentialId,
            platformAiCredentialModel.id,
          ),
          eq(platformAiModelPolicyModel.model, model),
          eq(platformAiModelPolicyModel.capability, capability),
        ),
      )
      .where(eq(platformAiCredentialModel.id, credentialId))
      .limit(1)
    return row
  }

  /**
   * Replaces the whole policy of one credential inside the caller's
   * transaction and returns the previous set (for the audit diff). The caller
   * holds the parent credential row lock (its upsert), so two concurrent
   * saves cannot merge their DELETE+INSERT at READ COMMITTED.
   */
  async replaceInTx(props: {
    tx: DatabaseClient
    credentialId: string
    rows: PlatformAiPolicyRow[]
  }): Promise<PlatformAiPolicyRow[]> {
    const { tx, credentialId, rows } = props
    const previous = await this.listForCredential({ credentialId, tx })
    await tx
      .delete(platformAiModelPolicyModel)
      .where(eq(platformAiModelPolicyModel.credentialId, credentialId))
    if (rows.length > 0) {
      await tx.insert(platformAiModelPolicyModel).values(
        rows.map((row) => ({
          credentialId,
          model: row.model,
          capability: row.capability,
          deductionMessages: row.deductionMessages,
        })),
      )
    }
    return previous
  }
}

export const platformAiModelPolicyRepository =
  new PlatformAiModelPolicyRepository()
