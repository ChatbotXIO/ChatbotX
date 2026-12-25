import type { CoexistChannel } from "@chatbotx.io/utils/channel"
import { and, type DatabaseClient, eq } from "../../client"
import {
  integrationInstagramModel,
  integrationMessengerModel,
  integrationTiktokPersonalModel,
  integrationWhatsappModel,
  integrationZaloPersonalModel,
} from "../../schema"
import type {
  IntegrationInstagramModel,
  IntegrationMessengerModel,
  IntegrationTiktokPersonalModel,
  IntegrationWhatsappModel,
  IntegrationZaloPersonalModel,
} from "../../types"

/**
 * The per-channel read/write of the coexist flag, as data rather than a
 * switch: `CoexistSyncRunRepository` never names a channel, it looks the
 * channel's accessor up in these two tables. Adding a coexist channel is one
 * entry in each (and the `satisfies Record<CoexistChannel, …>` makes a missing
 * one a compile error).
 */

export type CoexistIntegrationRow =
  | (IntegrationMessengerModel & { channel: "messenger" })
  | (IntegrationInstagramModel & { channel: "instagram" })
  | (IntegrationWhatsappModel & { channel: "whatsapp" })
  | (IntegrationZaloPersonalModel & { channel: "zaloPersonal" })
  | (IntegrationTiktokPersonalModel & { channel: "tiktokPersonal" })

type IntegrationAccessInput = {
  tx: DatabaseClient
  workspaceId: string
  integrationId: string
}

type IntegrationUpdateInput = IntegrationAccessInput & {
  enabled: boolean
  /** Undefined = leave `coexistAiReadsSyncedHistory` untouched. */
  aiReadsSyncedHistory?: boolean
}

export const integrationLookups = {
  messenger: async ({
    tx,
    workspaceId,
    integrationId,
  }: IntegrationAccessInput): Promise<CoexistIntegrationRow | null> => {
    const row = await tx.query.integrationMessengerModel.findFirst({
      where: { id: integrationId, workspaceId },
    })
    return row ? { ...row, channel: "messenger" } : null
  },
  instagram: async ({
    tx,
    workspaceId,
    integrationId,
  }: IntegrationAccessInput): Promise<CoexistIntegrationRow | null> => {
    // Admit both Instagram types — native login (`type: "instagram"`) and
    // Facebook-linked (`type: "facebook"`). The worker selects the matching
    // coexist adapter by `row.type`.
    const row = await tx.query.integrationInstagramModel.findFirst({
      where: { id: integrationId, workspaceId },
    })
    return row ? { ...row, channel: "instagram" } : null
  },
  whatsapp: async ({
    tx,
    workspaceId,
    integrationId,
  }: IntegrationAccessInput): Promise<CoexistIntegrationRow | null> => {
    const row = await tx.query.integrationWhatsappModel.findFirst({
      where: { id: integrationId, workspaceId },
    })
    return row ? { ...row, channel: "whatsapp" } : null
  },
  zaloPersonal: async ({
    tx,
    workspaceId,
    integrationId,
  }: IntegrationAccessInput): Promise<CoexistIntegrationRow | null> => {
    const row = await tx.query.integrationZaloPersonalModel.findFirst({
      where: { id: integrationId, workspaceId },
    })
    return row ? { ...row, channel: "zaloPersonal" } : null
  },
  tiktokPersonal: async ({
    tx,
    workspaceId,
    integrationId,
  }: IntegrationAccessInput): Promise<CoexistIntegrationRow | null> => {
    const row = await tx.query.integrationTiktokPersonalModel.findFirst({
      where: { id: integrationId, workspaceId },
    })
    return row ? { ...row, channel: "tiktokPersonal" } : null
  },
} satisfies Record<
  CoexistChannel,
  (input: IntegrationAccessInput) => Promise<CoexistIntegrationRow | null>
>

export const integrationUpdates = {
  messenger: async ({
    tx,
    workspaceId,
    integrationId,
    enabled,
    aiReadsSyncedHistory,
  }: IntegrationUpdateInput): Promise<CoexistIntegrationRow | null> => {
    const [row] = await tx
      .update(integrationMessengerModel)
      .set({
        coexistEnabled: enabled,
        ...(aiReadsSyncedHistory === undefined
          ? {}
          : { coexistAiReadsSyncedHistory: aiReadsSyncedHistory }),
      })
      .where(
        and(
          eq(integrationMessengerModel.id, integrationId),
          eq(integrationMessengerModel.workspaceId, workspaceId),
        ),
      )
      .returning()
    return row ? { ...row, channel: "messenger" } : null
  },
  instagram: async ({
    tx,
    workspaceId,
    integrationId,
    enabled,
    aiReadsSyncedHistory,
  }: IntegrationUpdateInput): Promise<CoexistIntegrationRow | null> => {
    const [row] = await tx
      .update(integrationInstagramModel)
      .set({
        coexistEnabled: enabled,
        ...(aiReadsSyncedHistory === undefined
          ? {}
          : { coexistAiReadsSyncedHistory: aiReadsSyncedHistory }),
      })
      .where(
        and(
          eq(integrationInstagramModel.id, integrationId),
          eq(integrationInstagramModel.workspaceId, workspaceId),
        ),
      )
      .returning()
    return row ? { ...row, channel: "instagram" } : null
  },
  whatsapp: async ({
    tx,
    workspaceId,
    integrationId,
    enabled,
    aiReadsSyncedHistory,
  }: IntegrationUpdateInput): Promise<CoexistIntegrationRow | null> => {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({
        coexistEnabled: enabled,
        ...(aiReadsSyncedHistory === undefined
          ? {}
          : { coexistAiReadsSyncedHistory: aiReadsSyncedHistory }),
      })
      .where(
        and(
          eq(integrationWhatsappModel.id, integrationId),
          eq(integrationWhatsappModel.workspaceId, workspaceId),
        ),
      )
      .returning()
    return row ? { ...row, channel: "whatsapp" } : null
  },
  zaloPersonal: async ({
    tx,
    workspaceId,
    integrationId,
    enabled,
    aiReadsSyncedHistory,
  }: IntegrationUpdateInput): Promise<CoexistIntegrationRow | null> => {
    const [row] = await tx
      .update(integrationZaloPersonalModel)
      .set({
        coexistEnabled: enabled,
        ...(aiReadsSyncedHistory === undefined
          ? {}
          : { coexistAiReadsSyncedHistory: aiReadsSyncedHistory }),
      })
      .where(
        and(
          eq(integrationZaloPersonalModel.id, integrationId),
          eq(integrationZaloPersonalModel.workspaceId, workspaceId),
        ),
      )
      .returning()
    return row ? { ...row, channel: "zaloPersonal" } : null
  },
  tiktokPersonal: async ({
    tx,
    workspaceId,
    integrationId,
    enabled,
    aiReadsSyncedHistory,
  }: IntegrationUpdateInput): Promise<CoexistIntegrationRow | null> => {
    const [row] = await tx
      .update(integrationTiktokPersonalModel)
      .set({
        coexistEnabled: enabled,
        ...(aiReadsSyncedHistory === undefined
          ? {}
          : { coexistAiReadsSyncedHistory: aiReadsSyncedHistory }),
      })
      .where(
        and(
          eq(integrationTiktokPersonalModel.id, integrationId),
          eq(integrationTiktokPersonalModel.workspaceId, workspaceId),
        ),
      )
      .returning()
    return row ? { ...row, channel: "tiktokPersonal" } : null
  },
} satisfies Record<
  CoexistChannel,
  (input: IntegrationUpdateInput) => Promise<CoexistIntegrationRow | null>
>

type IntegrationInboxInput = {
  tx: DatabaseClient
  workspaceId: string
  inboxId: string
}

/**
 * Locks the channel integration row (`SELECT … FOR UPDATE`) without changing
 * it: the one lock a history start, a connect-import start and a follow-up
 * handoff serialize on.
 */
export const integrationLocks = {
  messenger: async ({
    tx,
    workspaceId,
    integrationId,
  }: IntegrationAccessInput): Promise<void> => {
    await tx
      .select({ id: integrationMessengerModel.id })
      .from(integrationMessengerModel)
      .where(
        and(
          eq(integrationMessengerModel.id, integrationId),
          eq(integrationMessengerModel.workspaceId, workspaceId),
        ),
      )
      .for("update")
  },
  instagram: async ({
    tx,
    workspaceId,
    integrationId,
  }: IntegrationAccessInput): Promise<void> => {
    await tx
      .select({ id: integrationInstagramModel.id })
      .from(integrationInstagramModel)
      .where(
        and(
          eq(integrationInstagramModel.id, integrationId),
          eq(integrationInstagramModel.workspaceId, workspaceId),
        ),
      )
      .for("update")
  },
  whatsapp: async ({
    tx,
    workspaceId,
    integrationId,
  }: IntegrationAccessInput): Promise<void> => {
    await tx
      .select({ id: integrationWhatsappModel.id })
      .from(integrationWhatsappModel)
      .where(
        and(
          eq(integrationWhatsappModel.id, integrationId),
          eq(integrationWhatsappModel.workspaceId, workspaceId),
        ),
      )
      .for("update")
  },
  zaloPersonal: async ({
    tx,
    workspaceId,
    integrationId,
  }: IntegrationAccessInput): Promise<void> => {
    await tx
      .select({ id: integrationZaloPersonalModel.id })
      .from(integrationZaloPersonalModel)
      .where(
        and(
          eq(integrationZaloPersonalModel.id, integrationId),
          eq(integrationZaloPersonalModel.workspaceId, workspaceId),
        ),
      )
      .for("update")
  },
  tiktokPersonal: async ({
    tx,
    workspaceId,
    integrationId,
  }: IntegrationAccessInput): Promise<void> => {
    await tx
      .select({ id: integrationTiktokPersonalModel.id })
      .from(integrationTiktokPersonalModel)
      .where(
        and(
          eq(integrationTiktokPersonalModel.id, integrationId),
          eq(integrationTiktokPersonalModel.workspaceId, workspaceId),
        ),
      )
      .for("update")
  },
} satisfies Record<
  CoexistChannel,
  (input: IntegrationAccessInput) => Promise<void>
>

/** The id of the integration an inbox belongs to, per channel; `null` when it has none. */
export const integrationIdsByInbox = {
  messenger: async ({
    tx,
    workspaceId,
    inboxId,
  }: IntegrationInboxInput): Promise<string | null> => {
    const row = await tx.query.integrationMessengerModel.findFirst({
      columns: { id: true },
      where: { inboxId, workspaceId },
    })
    return row?.id ?? null
  },
  instagram: async ({
    tx,
    workspaceId,
    inboxId,
  }: IntegrationInboxInput): Promise<string | null> => {
    const row = await tx.query.integrationInstagramModel.findFirst({
      columns: { id: true },
      where: { inboxId, workspaceId },
    })
    return row?.id ?? null
  },
  whatsapp: async ({
    tx,
    workspaceId,
    inboxId,
  }: IntegrationInboxInput): Promise<string | null> => {
    const row = await tx.query.integrationWhatsappModel.findFirst({
      columns: { id: true },
      where: { inboxId, workspaceId },
    })
    return row?.id ?? null
  },
  zaloPersonal: async ({
    tx,
    workspaceId,
    inboxId,
  }: IntegrationInboxInput): Promise<string | null> => {
    const row = await tx.query.integrationZaloPersonalModel.findFirst({
      columns: { id: true },
      where: { inboxId, workspaceId },
    })
    return row?.id ?? null
  },
  tiktokPersonal: async ({
    tx,
    workspaceId,
    inboxId,
  }: IntegrationInboxInput): Promise<string | null> => {
    const row = await tx.query.integrationTiktokPersonalModel.findFirst({
      columns: { id: true },
      where: { inboxId, workspaceId },
    })
    return row?.id ?? null
  },
} satisfies Record<
  CoexistChannel,
  (input: IntegrationInboxInput) => Promise<string | null>
>
