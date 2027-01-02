import {
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  inArray,
  lt,
  ne,
  type SQL,
  sql,
} from "../../client"
import {
  conversationAnalysisModel as analysis,
  customerCommitmentModel as commitment,
  conversationModel as conversation,
  conversationEpisodeModel as episode,
  customerIssueEventModel as event,
  customerIssueModel as issue,
  customerIssueOccurrenceModel as occurrence,
  userModel as user,
} from "../../schema"

const first = <T>(rows: T[]) => {
  const row = rows[0]
  if (!row) {
    throw new Error("Issue write returned no row")
  }
  return row
}
export const customerIssueRepository = {
  async issueSources(
    workspaceId: string,
    ids: string[],
    tx: DatabaseClient = db,
  ) {
    const limit = 500 * ids.length + 1
    const [occurrences, commitments] = await Promise.all([
      tx.query.customerIssueOccurrenceModel.findMany({
        where: { workspaceId, issueId: { in: ids } },
        orderBy: { id: "asc" },
        limit,
      }),
      tx.query.customerCommitmentModel.findMany({
        where: { workspaceId, issueId: { in: ids } },
        orderBy: { id: "desc" },
        limit,
      }),
    ])
    return { occurrences, commitments }
  },
  verifications(workspaceId: string, ids: string[], tx: DatabaseClient = db) {
    return tx
      .selectDistinctOn([event.commitmentId])
      .from(event)
      .where(
        and(
          eq(event.workspaceId, workspaceId),
          eq(event.type, "VERIFY"),
          inArray(event.commitmentId, ids),
        ),
      )
      .orderBy(event.commitmentId, desc(event.id))
  },
  analyses(
    workspaceId: string,
    ids: string[],
    scope?: SQL,
    tx: DatabaseClient = db,
  ) {
    return tx
      .select({ analysis, episode })
      .from(analysis)
      .innerJoin(
        episode,
        and(
          eq(episode.id, analysis.episodeId),
          eq(episode.workspaceId, workspaceId),
        ),
      )
      .innerJoin(
        conversation,
        and(
          eq(conversation.id, episode.conversationId),
          eq(conversation.workspaceId, workspaceId),
        ),
      )
      .where(
        and(
          eq(analysis.workspaceId, workspaceId),
          inArray(analysis.id, ids),
          scope,
        ),
      )
  },
  async redirectAliases(
    workspaceId: string,
    sourceId: string,
    targetId: string,
    tx: DatabaseClient,
  ) {
    const aliases = await tx.query.customerIssueModel.findMany({
      where: { workspaceId, canonicalId: sourceId },
      columns: { id: true },
      limit: 501,
    })
    if (aliases.length > 500) {
      throw new Error("Issue alias limit exceeded")
    }
    if (aliases.length) {
      await tx
        .update(issue)
        .set({ canonicalId: targetId })
        .where(
          and(
            eq(issue.workspaceId, workspaceId),
            inArray(
              issue.id,
              aliases.map((item) => item.id),
            ),
          ),
        )
    }
  },
  async removeDetections(
    workspaceId: string,
    analysisIds: string[],
    tx: DatabaseClient,
  ) {
    const affected = await tx
      .select({ issueId: occurrence.issueId })
      .from(occurrence)
      .where(
        and(
          eq(occurrence.workspaceId, workspaceId),
          inArray(occurrence.analysisId, analysisIds),
        ),
      )
    // Reanalysis may have replaced the original occurrence. Search only
    // issues for contacts covered by these analyses, including merged issues.
    const contacts = tx
      .select({ id: episode.contactId })
      .from(analysis)
      .innerJoin(episode, eq(episode.id, analysis.episodeId))
      .where(
        and(
          eq(analysis.workspaceId, workspaceId),
          eq(episode.workspaceId, workspaceId),
          inArray(analysis.id, analysisIds),
        ),
      )
    const candidates = tx
      .select({ id: issue.id })
      .from(issue)
      .where(
        and(
          eq(issue.workspaceId, workspaceId),
          inArray(issue.contactId, contacts),
        ),
      )
    const removed = await tx
      .delete(event)
      .where(
        and(
          eq(event.workspaceId, workspaceId),
          eq(event.type, "DETECTED"),
          inArray(event.issueId, candidates),
          inArray(sql<string>`${event.payload}->>'analysisId'`, analysisIds),
        ),
      )
      .returning({ issueId: event.issueId })
    return new Set(
      [...affected, ...removed].flatMap((row) =>
        row.issueId ? [row.issueId] : [],
      ),
    )
  },
  /** When the issue first moved into RESOLVED, from the recorded transitions. */
  async firstResolution(
    workspaceId: string,
    issueId: string,
    tx: DatabaseClient,
  ) {
    const [first] = await tx
      .select({ at: event.createdAt })
      .from(event)
      .where(
        and(
          eq(event.workspaceId, workspaceId),
          eq(event.issueId, issueId),
          sql`${event.payload}->>'outcomeAfter' = 'RESOLVED'`,
          sql`${event.payload}->>'outcomeBefore' IS DISTINCT FROM 'RESOLVED'`,
        ),
      )
      .orderBy(event.createdAt, event.id)
      .limit(1)
    return first?.at ?? null
  },
  /** The issues among `ids` a person acted on (any event not written by the analysis). */
  async staffHandled(workspaceId: string, ids: string[], tx: DatabaseClient) {
    if (!ids.length) {
      return new Set<string>()
    }
    const rows = await tx
      .selectDistinct({ issueId: event.issueId })
      .from(event)
      .where(
        and(
          eq(event.workspaceId, workspaceId),
          inArray(event.issueId, ids),
          ne(event.actor, "analysis"),
        ),
      )
    return new Set(rows.flatMap((row) => (row.issueId ? [row.issueId] : [])))
  },
  /** Removes source-less issues. One a person acted on keeps its history. */
  async pruneOrphans(workspaceId: string, tx: DatabaseClient) {
    await tx.execute(sql`DELETE FROM ${issue} WHERE ${issue.id} IN (
      SELECT i.id FROM "CustomerIssue" i WHERE i."workspaceId" = ${workspaceId} AND i."canonicalId" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "CustomerIssueOccurrence" o WHERE o."issueId" = i.id)
      AND NOT EXISTS (SELECT 1 FROM "CustomerCommitment" c WHERE c."issueId" = i.id)
      AND NOT EXISTS (SELECT 1 FROM "CustomerIssueEvent" e WHERE e."workspaceId" = ${workspaceId} AND e."issueId" = i.id AND e.actor <> 'analysis')
      LIMIT 100)`)
  },
  /**
   * Before analyses are deleted: a pending commitment exists only as AI
   * evidence and goes with them; a handled one survives (its FK sets null).
   */
  async removePendingCommitments(
    workspaceId: string,
    analysisIds: string[],
    tx: DatabaseClient,
  ) {
    await tx
      .delete(commitment)
      .where(
        and(
          eq(commitment.workspaceId, workspaceId),
          eq(commitment.state, "PENDING"),
          inArray(commitment.analysisId, analysisIds),
        ),
      )
  },
  /** Conversation of each episode the caller may read, for sources without an analysis. */
  readableEpisodes(
    workspaceId: string,
    ids: string[],
    scope?: SQL,
    tx: DatabaseClient = db,
  ) {
    return tx
      .select({ id: episode.id, conversationId: episode.conversationId })
      .from(episode)
      .innerJoin(
        conversation,
        and(
          eq(conversation.id, episode.conversationId),
          eq(conversation.workspaceId, workspaceId),
        ),
      )
      .where(
        and(
          eq(episode.workspaceId, workspaceId),
          inArray(episode.id, ids),
          scope,
        ),
      )
  },
  list(
    workspaceId: string,
    contactId: string,
    inboxId: string,
    before?: string,
    tx: DatabaseClient = db,
    sort?: "priority",
  ) {
    if (sort === "priority") {
      // The enum is declared URGENT through NONE. Resolve the tie-breaker
      // within the same contact and Inbox, without exposing hidden priorities.
      const cursor = before
        ? sql`(
        SELECT p.priority FROM "CustomerIssue" p
        WHERE p."workspaceId" = ${workspaceId} AND p."contactId" = ${contactId}
          AND p."inboxId" = ${inboxId} AND p.id = ${before}
      )`
        : undefined
      return tx
        .select()
        .from(issue)
        .where(
          and(
            eq(issue.workspaceId, workspaceId),
            eq(issue.contactId, contactId),
            eq(issue.inboxId, inboxId),
            sql`${issue.canonicalId} IS NULL`,
            cursor
              ? sql`(${issue.priority}, -${issue.id}) > (${cursor}, -CAST(${before} AS bigint))`
              : undefined,
          ),
        )
        .orderBy(issue.priority, desc(issue.id))
        .limit(51)
    }
    return tx.query.customerIssueModel.findMany({
      where: {
        workspaceId,
        contactId,
        inboxId,
        canonicalId: { isNull: true },
        ...(before ? { id: { lt: before } } : {}),
      },
      orderBy: { id: "desc" },
      limit: 51,
    })
  },
  get(workspaceId: string, id: string, tx: DatabaseClient = db) {
    return tx.query.customerIssueModel.findFirst({ where: { workspaceId, id } })
  },
  /**
   * `holders`: issues of the contact that stand for the business key (order ID),
   * two at most, enough to tell a unique match from an ambiguous one. An issue
   * merged into another keeps its key there, so a later mention of that order
   * finds the issue it was merged into. An issue's own key wins over a merged
   * one: a split may give the order its own issue again.
   * `proposal`: an open issue a person should compare.
   */
  async matching(
    workspaceId: string,
    contactId: string,
    inboxId: string,
    intent: string,
    businessKey: string | null,
    tx: DatabaseClient,
  ) {
    const scope = and(
      eq(issue.workspaceId, workspaceId),
      eq(issue.contactId, contactId),
      eq(issue.inboxId, inboxId),
      sql`${issue.canonicalId} IS NULL`,
    )
    // The business key identifies the problem; the intent label may be reworded.
    const holding = (key: SQL) =>
      tx
        .select()
        .from(issue)
        .where(and(scope, key))
        .orderBy(desc(issue.id))
        .limit(2)
    let holders: (typeof issue.$inferSelect)[] = []
    if (businessKey) {
      holders = await holding(eq(issue.businessKey, businessKey))
      if (!holders.length) {
        holders = await holding(sql`${issue.id} IN (
          SELECT a."canonicalId" FROM "CustomerIssue" a
          WHERE a."workspaceId" = ${workspaceId} AND a."contactId" = ${contactId}
            AND a."inboxId" = ${inboxId} AND a."canonicalId" IS NOT NULL
            AND a."businessKey" = ${businessKey}
        )`)
      }
    }
    if (holders.length === 1) {
      return { holders, proposal: null }
    }
    const [proposal] = await tx
      .select()
      .from(issue)
      .where(
        and(
          scope,
          eq(issue.state, "OPEN"),
          sql`${issue.outcome} <> 'RESOLVED'`,
          businessKey
            ? sql`((${issue.intent} = ${intent} AND ${issue.businessKey} IS NULL) OR ${issue.businessKey} = ${businessKey})`
            : eq(issue.intent, intent),
        ),
      )
      .orderBy(desc(issue.id))
      .limit(1)
    return { holders, proposal: proposal ?? null }
  },
  occurrences(workspaceId: string, issueId: string, tx: DatabaseClient = db) {
    return tx.query.customerIssueOccurrenceModel.findMany({
      where: { workspaceId, issueId },
      orderBy: { id: "asc" },
      limit: 501,
    })
  },
  outcomeSources(workspaceId: string, issueId: string, tx: DatabaseClient) {
    return tx
      .select({
        id: occurrence.id,
        episodeId: occurrence.episodeId,
        analysisId: occurrence.analysisId,
        candidateKey: occurrence.candidateKey,
        priority: occurrence.priority,
        outcome: occurrence.outcome,
        customerConfirmed: occurrence.customerConfirmed,
        // Send time of the newest message the occurrence cites (refs are "m<n>").
        // Epoch milliseconds, so no driver timestamp format is parsed.
        evidenceAt: sql<number | null>`(
          SELECT extract(epoch FROM max((s."sources" -> (substr(r.ref, 2)::int - 1) ->> 'createdAt')::timestamptz)) * 1000
          FROM "ConversationAnalysis" s, jsonb_array_elements_text(${occurrence.refs}) AS r(ref)
          WHERE s.id = ${occurrence.analysisId} AND s."workspaceId" = ${workspaceId}
        )`.mapWith(Number),
      })
      .from(occurrence)
      .where(
        and(
          eq(occurrence.workspaceId, workspaceId),
          eq(occurrence.issueId, issueId),
        ),
      )
      .orderBy(occurrence.id)
      .limit(501)
  },
  async episodeOccurrence(
    workspaceId: string,
    episodeId: string,
    candidateKey: string,
    tx: DatabaseClient,
  ) {
    const [row] = await tx
      .select({
        id: occurrence.id,
        issueId: occurrence.issueId,
        analysisId: occurrence.analysisId,
        candidateKey: occurrence.candidateKey,
      })
      .from(occurrence)
      .where(
        and(
          eq(occurrence.workspaceId, workspaceId),
          eq(occurrence.episodeId, episodeId),
          eq(occurrence.candidateKey, candidateKey),
        ),
      )
      .limit(1)
    return row
  },
  /** Issues already recorded for an episode, newest first, for key reuse. */
  /** Every occurrence of one episode, with what a retraction check needs. */
  episodeOccurrences(
    workspaceId: string,
    episodeId: string,
    tx: DatabaseClient,
  ) {
    return tx
      .select({
        id: occurrence.id,
        issueId: occurrence.issueId,
        analysisId: occurrence.analysisId,
        candidateKey: occurrence.candidateKey,
        refs: occurrence.refs,
        reviewVersion: occurrence.reviewVersion,
      })
      .from(occurrence)
      .where(
        and(
          eq(occurrence.workspaceId, workspaceId),
          eq(occurrence.episodeId, episodeId),
        ),
      )
      .limit(501)
  },
  /** Deletes occurrences a reanalysis withdrew; returns the issues to recompute. */
  async removeOccurrences(
    workspaceId: string,
    ids: string[],
    tx: DatabaseClient,
  ) {
    const removed = await tx
      .delete(occurrence)
      .where(
        and(
          eq(occurrence.workspaceId, workspaceId),
          inArray(occurrence.id, ids),
        ),
      )
      .returning({ issueId: occurrence.issueId })
    return new Set(removed.map((row) => row.issueId))
  },
  /** Deletes withdrawn commitments that nobody handled (still PENDING). */
  async removeWithdrawnCommitments(
    workspaceId: string,
    ids: string[],
    tx: DatabaseClient,
  ) {
    await tx
      .delete(commitment)
      .where(
        and(
          eq(commitment.workspaceId, workspaceId),
          eq(commitment.state, "PENDING"),
          inArray(commitment.id, ids),
        ),
      )
  },
  knownIssues(workspaceId: string, episodeId: string, tx: DatabaseClient) {
    return tx
      .select({
        candidateKey: occurrence.candidateKey,
        outcome: occurrence.outcome,
        title: issue.title,
        intent: issue.intent,
        businessKey: issue.businessKey,
      })
      .from(occurrence)
      .innerJoin(
        issue,
        and(
          eq(issue.workspaceId, workspaceId),
          eq(issue.id, occurrence.issueId),
        ),
      )
      .where(
        and(
          eq(occurrence.workspaceId, workspaceId),
          eq(occurrence.episodeId, episodeId),
        ),
      )
      .orderBy(desc(occurrence.id))
      .limit(50)
  },
  commitments(workspaceId: string, episodeId: string, tx: DatabaseClient = db) {
    return tx.query.customerCommitmentModel.findMany({
      where: { workspaceId, episodeId },
      orderBy: { id: "desc" },
      limit: 501,
    })
  },
  standaloneCommitments(
    workspaceId: string,
    contactId: string,
    inboxId: string,
    before?: string,
  ) {
    return db
      .select({ commitment, conversationId: episode.conversationId })
      .from(commitment)
      .innerJoin(
        episode,
        and(
          eq(episode.id, commitment.episodeId),
          eq(episode.workspaceId, commitment.workspaceId),
        ),
      )
      .where(
        and(
          eq(commitment.workspaceId, workspaceId),
          eq(episode.contactId, contactId),
          eq(episode.inboxId, inboxId),
          sql`${commitment.issueId} IS NULL`,
          before ? lt(commitment.id, before) : undefined,
        ),
      )
      .orderBy(desc(commitment.id))
      .limit(501)
  },
  issueCommitments(
    workspaceId: string,
    issueId: string,
    tx: DatabaseClient = db,
  ) {
    return tx.query.customerCommitmentModel.findMany({
      where: { workspaceId, issueId },
      orderBy: { id: "desc" },
      limit: 501,
    })
  },
  commitment(workspaceId: string, id: string, tx: DatabaseClient = db) {
    return tx.query.customerCommitmentModel.findFirst({
      where: { workspaceId, id },
    })
  },
  events(workspaceId: string, issueId: string, before?: string) {
    return db
      .select()
      .from(event)
      .where(
        and(
          eq(event.workspaceId, workspaceId),
          sql`(${event.issueId} = ${issueId} OR ${event.issueId} IN (SELECT id FROM "CustomerIssue" WHERE "workspaceId" = ${workspaceId} AND "canonicalId" = ${issueId}))`,
          before ? lt(event.id, before) : undefined,
        ),
      )
      .orderBy(desc(event.id))
      .limit(51)
  },
  /** Display names of the staff members who recorded events. */
  actorNames(userIds: string[]) {
    if (!userIds.length) {
      return Promise.resolve([])
    }
    return db
      .select({ id: user.id, name: user.name })
      .from(user)
      .where(inArray(user.id, userIds))
  },
  operation(workspaceId: string, operationId: string, tx: DatabaseClient) {
    return tx.query.customerIssueEventModel.findFirst({
      where: { workspaceId, operationId },
    })
  },
  async insert(data: typeof issue.$inferInsert, tx: DatabaseClient) {
    return first(await tx.insert(issue).values(data).returning())
  },
  async update(
    workspaceId: string,
    id: string,
    data: Partial<typeof issue.$inferInsert>,
    tx: DatabaseClient,
  ) {
    return first(
      await tx
        .update(issue)
        .set(data)
        .where(and(eq(issue.workspaceId, workspaceId), eq(issue.id, id)))
        .returning(),
    )
  },
  async moveSources(
    workspaceId: string,
    sourceId: string,
    targetId: string,
    occurrenceIds: string[],
    commitmentIds: string[],
    tx: DatabaseClient,
  ) {
    const moved = await tx
      .update(occurrence)
      .set({
        issueId: targetId,
        proposedIssueId: null,
        reviewVersion: sql`${occurrence.reviewVersion} + 1`,
      })
      .where(
        and(
          eq(occurrence.workspaceId, workspaceId),
          eq(occurrence.issueId, sourceId),
          inArray(occurrence.id, occurrenceIds),
        ),
      )
      .returning({ id: occurrence.id })
    if (moved.length !== occurrenceIds.length) {
      return false
    }
    if (!commitmentIds.length) {
      return true
    }
    const linked = await tx
      .update(commitment)
      .set({
        issueId: targetId,
        version: sql`${commitment.version} + 1`,
      })
      .where(
        and(
          eq(commitment.workspaceId, workspaceId),
          eq(commitment.issueId, sourceId),
          inArray(commitment.id, commitmentIds),
        ),
      )
      .returning({ id: commitment.id })
    return linked.length === commitmentIds.length
  },
  async insertOccurrence(
    data: typeof occurrence.$inferInsert,
    tx: DatabaseClient,
  ) {
    return first(await tx.insert(occurrence).values(data).returning())
  },
  async updateOccurrence(
    workspaceId: string,
    id: string,
    data: Partial<typeof occurrence.$inferInsert>,
    tx: DatabaseClient,
  ) {
    return first(
      await tx
        .update(occurrence)
        .set(data)
        .where(
          and(eq(occurrence.workspaceId, workspaceId), eq(occurrence.id, id)),
        )
        .returning(),
    )
  },
  async insertCommitment(
    data: typeof commitment.$inferInsert,
    tx: DatabaseClient,
  ) {
    return first(await tx.insert(commitment).values(data).returning())
  },
  async updateCommitment(
    workspaceId: string,
    id: string,
    data: Partial<typeof commitment.$inferInsert>,
    tx: DatabaseClient,
  ) {
    return first(
      await tx
        .update(commitment)
        .set(data)
        .where(
          and(eq(commitment.workspaceId, workspaceId), eq(commitment.id, id)),
        )
        .returning(),
    )
  },
  async event(data: typeof event.$inferInsert, tx: DatabaseClient) {
    return first(await tx.insert(event).values(data).returning())
  },
}
