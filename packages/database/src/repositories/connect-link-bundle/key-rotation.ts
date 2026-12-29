import type { EncryptedData } from "@chatbotx.io/encryption"
import {
  and,
  type DatabaseClient,
  db,
  eq,
  gt,
  isNotNull,
  sql,
} from "../../client"
import { connectLinkBundleModel } from "../../schema"

export type ConnectLinkBundleTokenRow = {
  id: string
  workspaceId: string
  tokenEncrypted: EncryptedData
}

/** Key rotation only: reads and rewrites the encrypted token. */
export const keyRotationMethods = {
  /** Key rotation only: keyset page of the rows that still hold a token. */
  async listTokenRowsAfter(
    input: { afterId: string | null; limit: number },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkBundleTokenRow[]> {
    const rows = await tx
      .select({
        id: connectLinkBundleModel.id,
        workspaceId: connectLinkBundleModel.workspaceId,
        tokenEncrypted: connectLinkBundleModel.tokenEncrypted,
      })
      .from(connectLinkBundleModel)
      .where(
        and(
          isNotNull(connectLinkBundleModel.tokenEncrypted),
          input.afterId === null
            ? undefined
            : gt(connectLinkBundleModel.id, input.afterId),
        ),
      )
      .orderBy(connectLinkBundleModel.id)
      .limit(input.limit)
    return rows.flatMap((row) =>
      row.tokenEncrypted
        ? [{ ...row, tokenEncrypted: row.tokenEncrypted }]
        : [],
    )
  },

  /**
   * Key rotation only: replaces the ciphertext while it is still the one that
   * was read, so a rotate-token or turn-off in between is never overwritten.
   * Touches neither `revision` nor `updatedAt`.
   */
  async compareAndSetToken(
    input: {
      id: string
      workspaceId: string
      expected: EncryptedData
      tokenEncrypted: EncryptedData
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(connectLinkBundleModel)
      .set({
        tokenEncrypted: input.tokenEncrypted,
        updatedAt: sql`${connectLinkBundleModel.updatedAt}`,
      })
      .where(
        and(
          eq(connectLinkBundleModel.id, input.id),
          eq(connectLinkBundleModel.workspaceId, input.workspaceId),
          sql`${connectLinkBundleModel.tokenEncrypted} = ${JSON.stringify(input.expected)}::jsonb`,
        ),
      )
      .returning({ id: connectLinkBundleModel.id })
    return rows.length > 0
  },
}
