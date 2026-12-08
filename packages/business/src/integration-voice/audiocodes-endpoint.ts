import type { DatabaseClient } from "@chatbotx.io/database/client"
import { and, db, eq } from "@chatbotx.io/database/client"
import {
  integrationVoiceModel,
  voiceAudioCodesEndpointModel,
} from "@chatbotx.io/database/schema"
import { BaseService } from "../base.service"
import {
  generateVoiceAudioCodesToken,
  hashToken,
} from "../workspace-api-token/credentials"

export type EnsureAudioCodesEndpointResult =
  | { created: true; token: string; tokenPrefix: string }
  | { created: false; tokenPrefix: string }

/** Compares hex strings char-by-char without an early exit. */
const constantTimeEqual = (a: string, b: string): boolean => {
  let equal = a.length === b.length
  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i++) {
    if (a.charCodeAt(i) !== b.charCodeAt(i)) {
      equal = false
    }
  }
  return equal
}

/**
 * The workspace-level AudioCodes LiveHub credential (one row per workspace,
 * shared by all of its AudioCodes numbers). Never logs the token.
 */
class VoiceAudioCodesEndpointService extends BaseService {
  /**
   * Mints the credential once. `ON CONFLICT DO NOTHING` makes concurrent
   * connects safe: exactly one caller sees `created: true` and the token.
   */
  async ensure(props: {
    workspaceId: string
    tx?: DatabaseClient
  }): Promise<EnsureAudioCodesEndpointResult> {
    const client = props.tx ?? db
    const credentials = await generateVoiceAudioCodesToken()
    const [inserted] = await client
      .insert(voiceAudioCodesEndpointModel)
      .values({
        workspaceId: props.workspaceId,
        tokenHash: credentials.tokenHash,
        tokenPrefix: credentials.tokenPrefix,
      })
      .onConflictDoNothing({ target: voiceAudioCodesEndpointModel.workspaceId })
      .returning({ tokenPrefix: voiceAudioCodesEndpointModel.tokenPrefix })
    if (inserted) {
      return {
        created: true,
        token: credentials.token,
        tokenPrefix: inserted.tokenPrefix,
      }
    }
    const existing = await this.find({
      workspaceId: props.workspaceId,
      tx: props.tx,
    })
    if (!existing) {
      throw new Error(
        "voiceAudioCodesEndpointService.ensure: row vanished after conflict",
      )
    }
    return { created: false, tokenPrefix: existing.tokenPrefix }
  }

  /** Replaces the token; null when the workspace has no credential row. */
  async regenerate(props: {
    workspaceId: string
  }): Promise<{ token: string; tokenPrefix: string } | null> {
    const credentials = await generateVoiceAudioCodesToken()
    const [updated] = await db
      .update(voiceAudioCodesEndpointModel)
      .set({
        tokenHash: credentials.tokenHash,
        tokenPrefix: credentials.tokenPrefix,
      })
      .where(eq(voiceAudioCodesEndpointModel.workspaceId, props.workspaceId))
      .returning({ id: voiceAudioCodesEndpointModel.id })
    if (!updated) {
      return null
    }
    return { token: credentials.token, tokenPrefix: credentials.tokenPrefix }
  }

  async find(props: {
    workspaceId: string
    tx?: DatabaseClient
  }): Promise<{ tokenPrefix: string; tokenHash: string } | null> {
    const [row] = await (props.tx ?? db)
      .select({
        tokenPrefix: voiceAudioCodesEndpointModel.tokenPrefix,
        tokenHash: voiceAudioCodesEndpointModel.tokenHash,
      })
      .from(voiceAudioCodesEndpointModel)
      .where(eq(voiceAudioCodesEndpointModel.workspaceId, props.workspaceId))
      .limit(1)
    return row ?? null
  }

  /** Constant-time check of a presented token against the stored hash. */
  async verify(props: {
    workspaceId: string
    token: string
  }): Promise<{ tokenHash: string } | null> {
    const row = await this.find({ workspaceId: props.workspaceId })
    if (!row) {
      return null
    }
    const presented = await hashToken(props.token)
    return constantTimeEqual(presented, row.tokenHash)
      ? { tokenHash: row.tokenHash }
      : null
  }

  /** Drops the credential once the last AudioCodes number is gone. */
  async deleteIfNoAudioCodesNumbers(props: {
    workspaceId: string
    tx: DatabaseClient
  }): Promise<void> {
    const [remaining] = await props.tx
      .select({ id: integrationVoiceModel.id })
      .from(integrationVoiceModel)
      .where(
        and(
          eq(integrationVoiceModel.workspaceId, props.workspaceId),
          eq(integrationVoiceModel.provider, "audiocodes"),
        ),
      )
      .limit(1)
    if (remaining) {
      return
    }
    await props.tx
      .delete(voiceAudioCodesEndpointModel)
      .where(eq(voiceAudioCodesEndpointModel.workspaceId, props.workspaceId))
  }
}

export const voiceAudioCodesEndpointService =
  new VoiceAudioCodesEndpointService()
