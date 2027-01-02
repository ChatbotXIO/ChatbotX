import {
  and,
  asc,
  type DatabaseClient,
  db,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  sql,
  type Transaction,
} from "../../client"
import {
  conversationAnalysisModel as analysis,
  conversationEpisodeModel as episode,
  episodeWorkSql,
  conversationIntelligenceSettingModel as setting,
  whatsappCallModel,
  workspaceModel,
} from "../../schema"

type SettingInsert = typeof setting.$inferInsert
type EpisodeInsert = typeof episode.$inferInsert
type AnalysisInsert = typeof analysis.$inferInsert

const workspaceLockKey = (workspaceId: string) =>
  `conversation-intelligence:${workspaceId}`

/** Hold off a workspace delete while the transaction writes its rows. */
async function shareWorkspaceRow(tx: Transaction, workspaceId: string) {
  await tx
    .select({ id: workspaceModel.id })
    .from(workspaceModel)
    .where(eq(workspaceModel.id, workspaceId))
    .for("share")
}

function required<T>(rows: T[]): T {
  const value = rows.at(0)
  if (!value) {
    throw new Error("Conversation intelligence write returned no row")
  }
  return value
}

export const conversationIntelligenceRepository = {
  /** Serialize settings, claims, commits and issue edits, never a model call. */
  locked<T>(
    workspaceId: string,
    run: (tx: Transaction) => Promise<T>,
  ): Promise<T> {
    return db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${workspaceLockKey(workspaceId)}, 0))`,
      )
      await shareWorkspaceRow(tx, workspaceId)
      return run(tx)
    })
  },
  /**
   * Message ingestion: the workspace lock in shared mode, so messages of
   * different conversations are accepted in parallel while every `locked`
   * writer (settings, claim, commit, issue edit) still excludes them; the
   * conversation lock orders messages of one conversation. Lock order is
   * always workspace, then conversation.
   */
  lockedConversation<T>(
    workspaceId: string,
    conversationId: string,
    run: (tx: Transaction) => Promise<T>,
  ): Promise<T> {
    return db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${workspaceLockKey(workspaceId)}, 0))`,
      )
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${workspaceLockKey(workspaceId)}:conversation:${conversationId}`}, 0))`,
      )
      await shareWorkspaceRow(tx, workspaceId)
      return run(tx)
    })
  },
  workspace(workspaceId: string, tx: DatabaseClient = db) {
    return tx.query.workspaceModel.findFirst({ where: { id: workspaceId } })
  },
  /** Episodes of the workspace holding a live analysis lease. */
  async activeLeaseCount(workspaceId: string, tx: DatabaseClient = db) {
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(episode)
      .where(
        and(
          eq(episode.workspaceId, workspaceId),
          isNotNull(episode.processingSnapshot),
          sql`(${episode.processingSnapshot}->>'until')::timestamptz > now()`,
        ),
      )
    return row?.count ?? 0
  },
  /** Automatic analyses completed since `since`, counted up to `cap` (index range on workspaceId, analyzedAt). */
  async automaticAnalysesSince(
    workspaceId: string,
    since: Date,
    cap: number,
    tx: DatabaseClient = db,
  ) {
    const limited = tx
      .select({ id: analysis.id })
      .from(analysis)
      .where(
        and(
          eq(analysis.workspaceId, workspaceId),
          sql`${analysis.analyzedAt} >= ${since}`,
          eq(analysis.triggerOrigin, "automatic"),
        ),
      )
      .limit(cap)
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(limited.as("automatic"))
    return row?.count ?? 0
  },
  manualToken(workspaceId: string, id: string) {
    return db.query.workspaceApiTokenModel.findFirst({
      where: { id, workspaceId },
      columns: { permission: true, scopes: true },
    })
  },
  manualAccountToken(id: string) {
    return db.query.accountApiTokenModel.findFirst({
      where: { id },
      columns: {
        userId: true,
        expiresAt: true,
        permission: true,
        scopes: true,
      },
    })
  },
  call(workspaceId: string, id: string, tx: DatabaseClient) {
    return tx.query.whatsappCallModel.findFirst({ where: { id, workspaceId } })
  },
  async updateCall(
    workspaceId: string,
    id: string,
    data: Partial<typeof whatsappCallModel.$inferInsert>,
    tx: DatabaseClient,
  ) {
    await tx
      .update(whatsappCallModel)
      .set(data)
      .where(
        and(
          eq(whatsappCallModel.workspaceId, workspaceId),
          eq(whatsappCallModel.id, id),
        ),
      )
  },
  sourceAvailable(
    workspaceId: string,
    inboxId: string,
    tx: DatabaseClient = db,
  ) {
    return tx.query.inboxModel.findFirst({
      where: { id: inboxId, workspaceId, status: "connected" },
      columns: { id: true },
    })
  },
  /** Whether the workspace has intelligence on, and when it was last turned on (kept after a disable). */
  activation(workspaceId: string) {
    return db.query.conversationIntelligenceSettingModel.findFirst({
      where: { workspaceId },
      columns: { enabled: true, enabledAt: true },
    })
  },
  async settings(workspaceId: string, tx: DatabaseClient = db) {
    return (
      (
        await tx
          .select()
          .from(setting)
          .where(eq(setting.workspaceId, workspaceId))
          .limit(1)
      ).at(0) ?? null
    )
  },
  async saveSettings(data: SettingInsert, tx: DatabaseClient) {
    return required(
      await tx
        .insert(setting)
        .values(data)
        .onConflictDoUpdate({ target: setting.workspaceId, set: data })
        .returning(),
    )
  },
  async current(
    workspaceId: string,
    conversationId: string,
    tx: DatabaseClient = db,
  ) {
    return (
      (
        await tx
          .select()
          .from(episode)
          .where(
            and(
              eq(episode.workspaceId, workspaceId),
              eq(episode.conversationId, conversationId),
            ),
          )
          .orderBy(
            desc(episode.activationVersion),
            desc(episode.startedAt),
            desc(episode.id),
          )
          .limit(1)
      ).at(0) ?? null
    )
  },
  episodeAt(
    workspaceId: string,
    conversationId: string,
    activationVersion: number,
    at: Date,
    tx: DatabaseClient = db,
  ) {
    return tx
      .select({
        id: episode.id,
        lastEligibleAt: episode.lastEligibleAt,
        closedAt: episode.closedAt,
      })
      .from(episode)
      .where(
        and(
          eq(episode.workspaceId, workspaceId),
          eq(episode.conversationId, conversationId),
          eq(episode.activationVersion, activationVersion),
          sql`${episode.startedAt} <= ${at}`,
        ),
      )
      .orderBy(desc(episode.startedAt), desc(episode.id))
      .limit(1)
  },
  /**
   * The newest episode that has an analysis, in one conversation or, without
   * one, across the contact's conversations. Backs the `conversation_*`
   * system fields.
   */
  async latestAnalyzed(
    input: { workspaceId: string; contactId: string; conversationId?: string },
    tx: DatabaseClient = db,
  ) {
    return (
      (
        await tx
          .select({ episode, analysis })
          .from(episode)
          .innerJoin(
            analysis,
            and(
              eq(analysis.id, episode.latestAnalysisId),
              eq(analysis.workspaceId, episode.workspaceId),
            ),
          )
          .where(
            and(
              eq(episode.workspaceId, input.workspaceId),
              input.conversationId
                ? eq(episode.conversationId, input.conversationId)
                : eq(episode.contactId, input.contactId),
            ),
          )
          .orderBy(desc(episode.startedAt), desc(episode.id))
          .limit(1)
      ).at(0) ?? null
    )
  },
  episodesById(workspaceId: string, ids: string[], tx: DatabaseClient = db) {
    return tx
      .select()
      .from(episode)
      .where(
        and(eq(episode.workspaceId, workspaceId), inArray(episode.id, ids)),
      )
  },
  analysesById(workspaceId: string, ids: string[], tx: DatabaseClient = db) {
    return tx
      .select()
      .from(analysis)
      .where(
        and(eq(analysis.workspaceId, workspaceId), inArray(analysis.id, ids)),
      )
  },
  async episode(workspaceId: string, id: string, tx: DatabaseClient = db) {
    return (
      (
        await tx
          .select()
          .from(episode)
          .where(and(eq(episode.workspaceId, workspaceId), eq(episode.id, id)))
          .limit(1)
      ).at(0) ?? null
    )
  },
  episodes(workspaceId: string, conversationId: string, before?: string) {
    return db
      .select()
      .from(episode)
      .where(
        and(
          eq(episode.workspaceId, workspaceId),
          eq(episode.conversationId, conversationId),
          before ? lt(episode.id, before) : undefined,
        ),
      )
      .orderBy(desc(episode.id))
      .limit(21)
  },
  versions(workspaceId: string, episodeId: string, before?: string) {
    return db
      .select()
      .from(analysis)
      .where(
        and(
          eq(analysis.workspaceId, workspaceId),
          eq(analysis.episodeId, episodeId),
          before ? lt(analysis.id, before) : undefined,
        ),
      )
      .orderBy(desc(analysis.id))
      .limit(21)
  },
  analysis(workspaceId: string, id: string) {
    return db.query.conversationAnalysisModel.findFirst({
      where: { workspaceId, id },
    })
  },
  async insertEpisode(data: EpisodeInsert, tx: DatabaseClient) {
    return required(await tx.insert(episode).values(data).returning())
  },
  async updateEpisode(
    workspaceId: string,
    id: string,
    data: Partial<EpisodeInsert>,
    tx: DatabaseClient,
  ) {
    return required(
      await tx
        .update(episode)
        .set(data)
        .where(and(eq(episode.workspaceId, workspaceId), eq(episode.id, id)))
        .returning(),
    )
  },
  async disable(workspaceId: string, tx: DatabaseClient) {
    // No mass rewrite needed on disable: authoritative Setting fences jobs.
    // Open episodes are closed lazily on the next activation's first message.
    await tx
      .update(setting)
      .set({ enabled: false, version: sql`${setting.version} + 1` })
      .where(eq(setting.workspaceId, workspaceId))
  },
  async latest(
    workspaceId: string,
    episodeId: string,
    id: string,
    tx: DatabaseClient = db,
  ) {
    return (
      (
        await tx
          .select()
          .from(analysis)
          .where(
            and(
              eq(analysis.workspaceId, workspaceId),
              eq(analysis.episodeId, episodeId),
              eq(analysis.id, id),
            ),
          )
          .limit(1)
      ).at(0) ?? null
    )
  },
  async insertAnalysis(data: AnalysisInsert, tx: DatabaseClient) {
    return required(await tx.insert(analysis).values(data).returning())
  },
  async nextVersion(episodeId: string, tx: DatabaseClient) {
    const [row] = await tx
      .select({
        value: sql<number>`coalesce(max(${analysis.versionNo}), 0) + 1`,
      })
      .from(analysis)
      .where(eq(analysis.episodeId, episodeId))
    return Number(row?.value ?? 1)
  },
  recoverySettings(limit = 10) {
    return db
      .select()
      .from(setting)
      .orderBy(
        sql`coalesce(${setting.reconciledAt}, ${setting.createdAt})`,
        setting.id,
      )
      .limit(limit)
  },
  async checkpoint(
    workspaceId: string,
    version: number,
    data: Partial<SettingInsert>,
    previous: Date | null,
  ) {
    await db
      .update(setting)
      .set(data)
      .where(
        and(
          eq(setting.workspaceId, workspaceId),
          eq(setting.version, version),
          previous
            ? eq(setting.reconciledAt, previous)
            : isNull(setting.reconciledAt),
        ),
      )
  },
  conversationPage(
    workspaceId: string,
    conversationId: string,
    before?: { startedAt: Date; id: string },
  ) {
    return db
      .select()
      .from(episode)
      .where(
        and(
          eq(episode.workspaceId, workspaceId),
          eq(episode.conversationId, conversationId),
          before
            ? sql`(${episode.startedAt}, ${episode.id}) < (${before.startedAt}, ${before.id}::bigint)`
            : undefined,
        ),
      )
      .orderBy(desc(episode.startedAt), desc(episode.id))
      .limit(50)
  },
  analysisPage(
    workspaceId: string,
    episodeIds: string[],
    after?: { episodeId: string; id: string },
  ) {
    return db
      .select()
      .from(analysis)
      .where(
        and(
          eq(analysis.workspaceId, workspaceId),
          inArray(analysis.episodeId, episodeIds),
          after
            ? sql`(${analysis.episodeId}, ${analysis.id}) > (${after.episodeId}::bigint, ${after.id}::bigint)`
            : undefined,
        ),
      )
      .orderBy(analysis.episodeId, analysis.id)
      .limit(50)
  },
  retentionPage(workspaceId: string, after: string | null) {
    return db
      .select()
      .from(analysis)
      .where(
        and(
          eq(analysis.workspaceId, workspaceId),
          after ? sql`${analysis.id} > ${after}::bigint` : undefined,
        ),
      )
      .orderBy(asc(analysis.id))
      .limit(50)
  },
  async deleteAnalyses(workspaceId: string, ids: string[], tx: DatabaseClient) {
    await tx
      .delete(analysis)
      .where(
        and(eq(analysis.workspaceId, workspaceId), inArray(analysis.id, ids)),
      )
    await tx
      .update(episode)
      .set({ latestAnalysisId: null, attentionPriority: null })
      .where(
        and(
          eq(episode.workspaceId, workspaceId),
          inArray(episode.latestAnalysisId, ids),
        ),
      )
  },
  expired(limit = 100) {
    return db
      .select()
      .from(episode)
      .where(
        and(
          eq(episode.jobState, "running"),
          sql`coalesce((${episode.processingSnapshot}->>'until')::timestamptz,'-infinity') <= now()`,
        ),
      )
      .orderBy(episode.dueAt, episode.id)
      .limit(limit)
  },
  /**
   * Due episodes that have a customer message. Across workspaces it serves one
   * per workspace before returning to a busy one; for one workspace (a freed
   * slot's hand-off) a manual request goes first, then the oldest due.
   */
  due(limit = 100, workspaceId?: string) {
    return db
      .select({ episode })
      .from(episode)
      .innerJoin(setting, eq(setting.workspaceId, episode.workspaceId))
      .where(
        and(
          workspaceId ? eq(episode.workspaceId, workspaceId) : undefined,
          eq(setting.enabled, true),
          // The ConversationEpisode_work_idx predicate, word for word: bot-only
          // and completed episodes accumulate and must never be scanned here.
          episodeWorkSql(episode),
          eq(episode.activationVersion, setting.activationVersion),
          // New settings give a spent budget another start (`schedule` resets it).
          sql`(${episode.attempts} < 3 OR ${episode.settingsVersion} <> ${setting.version})`,
          sql`coalesce((${episode.processingSnapshot}->>'until')::timestamptz,'-infinity') <= now()`,
          sql`(${episode.settingsVersion} <> ${setting.version} OR ${episode.dueAt} <= ${new Date()})`,
        ),
      )
      .orderBy(
        ...(workspaceId
          ? [sql`${episode.manualRequest} IS NULL`]
          : [
              // Serve one due episode per workspace before returning to a busy workspace.
              sql`row_number() over (partition by ${episode.workspaceId} order by ${episode.dueAt}, ${episode.id})`,
            ]),
        episode.dueAt,
        episode.id,
      )
      .limit(limit)
  },
  async deferBlocked(
    job: Pick<
      typeof episode.$inferSelect,
      "workspaceId" | "sourceRevision" | "settingsVersion"
    > & { episodeId: string },
  ) {
    await db
      .update(episode)
      .set({ dueAt: new Date(Date.now() + 15 * 60_000) })
      .where(
        and(
          eq(episode.workspaceId, job.workspaceId),
          eq(episode.id, job.episodeId),
          eq(episode.sourceRevision, job.sourceRevision),
          eq(episode.settingsVersion, job.settingsVersion),
          isNull(episode.processingSnapshot),
          sql`${episode.jobState} IN ('pending','failed') AND ${episode.dueAt} <= now()`,
        ),
      )
  },
}
