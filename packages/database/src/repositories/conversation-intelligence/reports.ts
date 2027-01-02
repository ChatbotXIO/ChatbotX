import { and, db, eq, inArray, type SQL, sql } from "../../client"
import {
  conversationAnalysisModel as analysis,
  customerCommitmentModel as commitment,
  contactModel as contact,
  conversationModel as conversation,
  conversationEpisodeModel as episode,
  customerIssueEventModel as event,
  inboxModel as inbox,
  customerIssueModel as issue,
  customerIssueOccurrenceModel as occurrence,
} from "../../schema"

type ReportWindow = {
  workspaceId: string
  previousFrom: Date
  /** Start of the current period; [previousFrom, from) is the previous one. */
  from: Date
  to: Date
  /** IANA timezone that defines report days. */
  timezone: string
  scope?: SQL
  inboxIds?: string[]
  channels?: string[]
}

function visibleEpisodes(
  input: Pick<ReportWindow, "workspaceId" | "scope" | "inboxIds" | "channels"> &
    Partial<ReportWindow>,
) {
  return db
    .select({
      id: episode.id,
      conversationId: episode.conversationId,
      contactId: episode.contactId,
      startedAt: episode.startedAt,
      jobState: episode.jobState,
    })
    .from(episode)
    .innerJoin(
      conversation,
      and(
        eq(conversation.id, episode.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    )
    .innerJoin(
      inbox,
      and(
        eq(inbox.id, episode.inboxId),
        eq(inbox.workspaceId, input.workspaceId),
      ),
    )
    .where(
      and(
        eq(episode.workspaceId, input.workspaceId),
        input.scope,
        input.inboxIds?.length
          ? inArray(episode.inboxId, input.inboxIds)
          : undefined,
        input.channels?.length
          ? inArray(inbox.channel, input.channels)
          : undefined,
      ),
    )
}

export type IntelligenceMetric = {
  metric: string
  current: boolean
  label: string | null
  series: string | null
  value: number
  denominator: number | null
}

function periods({ previousFrom, from, to }: ReportWindow) {
  return sql`periods(current, start_at, end_at) AS (VALUES
    (true, ${from}::timestamptz, ${to}::timestamptz),
    (false, ${previousFrom}::timestamptz, ${from}::timestamptz))`
}

// One assessment per episode and period. Coverage is dated by start, not completion.
function episodeMetrics(input: ReportWindow, now: Date) {
  return sql`WITH ${periods(input)}, visible AS (${visibleEpisodes(input)}),
    latest AS (
      SELECT DISTINCT ON (p.current,a."episodeId") p.current, a."episodeId",
        a.output->>'outcome' AS outcome, coalesce(a.details->>'sentiment','UNKNOWN') AS sentiment,
        (a."analyzedAt" AT TIME ZONE ${input.timezone})::date::text AS day
      FROM ${analysis} a JOIN visible v ON v.id=a."episodeId"
      JOIN periods p ON a."analyzedAt" >= p.start_at AND a."analyzedAt" < p.end_at
      WHERE a."workspaceId"=${input.workspaceId}
      ORDER BY p.current,a."episodeId",a."versionNo" DESC
    )
    SELECT 'O6' AS metric,current,outcome AS label,null::text AS series,count(*)::int AS value,null::int AS denominator
      FROM latest GROUP BY current,outcome
    UNION ALL SELECT 'B2',current,day,sentiment,count(*)::int,null FROM latest GROUP BY current,day,sentiment
    UNION ALL SELECT 'O7',p.current,
      CASE WHEN p.end_at > ${now} THEN v."jobState"::text WHEN l."episodeId" IS NULL THEN 'UNKNOWN' ELSE 'completed' END,
      null,count(*)::int,null
      FROM visible v JOIN periods p ON v."startedAt" >= p.start_at AND v."startedAt" < p.end_at
      LEFT JOIN latest l ON l."episodeId"=v.id AND l.current=p.current GROUP BY 2,3`
}

/** Every source of an issue must be readable. A handled commitment survives removal of its analysis. */
function issueCohort(input: ReportWindow) {
  const { workspaceId, channels, inboxIds } = input
  const filtered = db
    .select({ id: issue.id })
    .from(issue)
    .innerJoin(inbox, eq(inbox.id, issue.inboxId))
    .where(
      and(
        eq(issue.workspaceId, workspaceId),
        eq(inbox.workspaceId, workspaceId),
        inboxIds?.length ? inArray(issue.inboxId, inboxIds) : undefined,
        channels?.length ? inArray(inbox.channel, channels) : undefined,
      ),
    )
  return sql`visible AS (${visibleEpisodes(input)}),
    evidence AS NOT MATERIALIZED (
      SELECT a.id, v."conversationId", jsonb_array_length(a.sources) AS n
      FROM ${analysis} a JOIN visible v ON v.id=a."episodeId"
      WHERE a."workspaceId"=${workspaceId}
    ),
    verification AS (
      SELECT DISTINCT ON ("commitmentId") "commitmentId", payload->>'conversationId' AS chat,
        payload#>>'{request,evidence,analysisId}' AS cited, payload#>>'{request,evidence,referenceId}' AS ref
      FROM ${event} WHERE "workspaceId"=${workspaceId} AND type='VERIFY'
      ORDER BY "commitmentId",id DESC
    ),
    promises AS (
      SELECT c.id,c."issueId",c.state,c."createdAt",c."dueAt",c."responsibleParty",
        v.id IS NOT NULL AND CASE
          WHEN c."analysisId" IS NULL THEN c.state <> 'PENDING'
          WHEN a.id IS NULL THEN false
          WHEN c.state <> 'VERIFIED' THEN true
          WHEN proof."conversationId"::text = e.chat AND e.ref ~ '^m[1-9][0-9]{0,8}$'
            THEN substring(e.ref from 2)::int <= proof.n
          ELSE false END AS valid
      FROM ${commitment} c
      LEFT JOIN visible v ON v.id=c."episodeId"
      LEFT JOIN evidence a ON a.id=c."analysisId"
      LEFT JOIN verification e ON e."commitmentId"=c.id
      LEFT JOIN evidence proof ON proof.id::text=e.cited
      WHERE c."workspaceId"=${workspaceId}
    ),
    links AS (
      SELECT o."issueId", v.id IS NOT NULL AND a.id IS NOT NULL AS valid
        FROM ${occurrence} o LEFT JOIN visible v ON v.id=o."episodeId"
        LEFT JOIN evidence a ON a.id=o."analysisId" WHERE o."workspaceId"=${workspaceId}
      UNION ALL SELECT "issueId",valid FROM promises WHERE "issueId" IS NOT NULL
    ),
    allowed AS (
      SELECT "issueId" AS id FROM links WHERE "issueId" IN (${filtered})
      GROUP BY "issueId" HAVING bool_and(valid)
    ),
    readable AS (
      SELECT i.id,i."canonicalId",i."firstReportedAt",i."firstResolvedAt",i.intent,i.priority,
        i."contactId",i.state,i.outcome
      FROM ${issue} i WHERE i."workspaceId"=${workspaceId} AND i.id IN (${filtered})
        AND (i.id IN (SELECT id FROM allowed) OR
          (i."canonicalId" IN (SELECT id FROM allowed) AND NOT EXISTS (
            SELECT 1 FROM links l WHERE l."issueId"=i.id AND NOT l.valid)))
    ),
    valid_promises AS (
      SELECT * FROM promises WHERE valid AND ("issueId" IS NULL OR "issueId" IN (SELECT id FROM allowed))
    )`
}

/** Resolve original merge edges as of each period end, before rolling up transitions. */
function issueMetrics(input: ReportWindow, now: Date) {
  const { workspaceId, timezone } = input
  return sql`WITH RECURSIVE ${periods(input)}, ${issueCohort(input)},
    redirects AS (
      SELECT DISTINCT ON (payload->>'sourceId') payload->>'sourceId' AS source, "issueId" AS target, "createdAt" AS at
      FROM ${event}
      WHERE "workspaceId"=${workspaceId} AND (type='MERGE' OR payload->>'redirected'='true')
        AND "issueId" IS NOT NULL AND payload ? 'sourceId'
      ORDER BY payload->>'sourceId',"createdAt",id
    ),
    edges AS (
      SELECT p.current,i.id,CASE WHEN r.source IS NULL THEN i."canonicalId"
        WHEN r.at < p.end_at THEN r.target END AS target
      FROM readable i CROSS JOIN periods p LEFT JOIN redirects r ON r.source=i.id::text
    ),
    -- Walk back from readable roots. Cyclic or inaccessible chains have no root.
    canonical(current,id,root) AS (
      SELECT current,id,id FROM edges WHERE target IS NULL
      UNION ALL
      SELECT e.current,e.id,c.root FROM canonical c JOIN edges e ON e.current=c.current AND e.target=c.id
    ),
    observations AS (
      SELECT p.current,c.root,e.id,e."createdAt" AS at,(e."createdAt" AT TIME ZONE ${timezone})::date::text AS day,
        e.payload->>'outcomeAfter' AS outcome,e.payload->>'outcomeBefore' IS DISTINCT FROM 'RESOLVED' AS changed
      FROM ${event} e JOIN periods p ON e."createdAt" >= p.start_at AND e."createdAt" < p.end_at
      JOIN canonical c ON c.current=p.current AND c.id=e."issueId"
      WHERE e."workspaceId"=${workspaceId}
        AND (e.type <> 'DETECTED' OR e.payload->>'analysisId' IN (SELECT id::text FROM evidence))
        AND e.payload->>'outcomeAfter' IN ('RESOLVED','PARTIALLY_RESOLVED','UNRESOLVED','WAITING_CUSTOMER','WAITING_BUSINESS','ABANDONED','UNKNOWN')
    ),
    states AS (
      SELECT *,row_number() OVER (PARTITION BY current,root ORDER BY at DESC,id DESC) AS last_period,
        row_number() OVER (PARTITION BY current,root,day ORDER BY at DESC,id DESC) AS last_day
        FROM observations
    ),
    roots AS (
      SELECT i.*,p.* FROM readable i JOIN canonical c ON c.id=i.id AND c.root=i.id
      JOIN periods p ON p.current=c.current
    ),
    opened AS (
      SELECT *, extract(epoch FROM (${now}::timestamptz-"firstReportedAt")) / 86400 AS age
      FROM readable WHERE "canonicalId" IS NULL AND state='OPEN' AND outcome <> 'RESOLVED'
    ),
    pending AS (
      SELECT *, ("dueAt" AT TIME ZONE ${timezone})::date - (${now}::timestamptz AT TIME ZONE ${timezone})::date AS days
      FROM valid_promises WHERE state='PENDING'
    ),
    completions AS (
      SELECT p.current,e."commitmentId",min(e."createdAt") AS at
      FROM ${event} e JOIN periods p ON e."createdAt" >= p.start_at AND e."createdAt" < p.end_at
      JOIN valid_promises c ON c.id=e."commitmentId"
      WHERE e."workspaceId"=${workspaceId} AND e.type='VERIFY' GROUP BY 1,2
    )
    SELECT 'O2' AS metric,current,null::text AS label,null::text AS series,
      (count(*) FILTER (WHERE outcome='RESOLVED'))::float8 AS value,count(*)::int AS denominator
      FROM states WHERE last_period=1 AND outcome <> 'UNKNOWN' GROUP BY current
    UNION ALL SELECT 'O5',current,day,null,count(*) FILTER (WHERE outcome='RESOLVED'),count(*)::int
      FROM states WHERE last_day=1 AND outcome <> 'UNKNOWN' GROUP BY current,day
    UNION ALL SELECT 'O3',current,null,null,count(distinct root),null
      FROM states WHERE changed AND outcome='RESOLVED' GROUP BY current
    UNION ALL SELECT 'I7',current,day,'resolved',count(distinct root),null
      FROM states WHERE changed AND outcome='RESOLVED' GROUP BY current,day
    UNION ALL SELECT 'O4',current,null,null,avg(extract(epoch FROM ("firstResolvedAt"-"firstReportedAt"))/3600),null
      FROM roots WHERE "firstResolvedAt">=start_at AND "firstResolvedAt"<end_at GROUP BY current
    UNION ALL SELECT 'I7',current,("firstReportedAt" AT TIME ZONE ${timezone})::date::text,'new',count(*),null
      FROM roots WHERE "firstReportedAt">=start_at AND "firstReportedAt"<end_at GROUP BY 2,3
    UNION ALL SELECT 'B3',current,intent,null,count(*),null
      FROM roots WHERE "firstReportedAt">=start_at AND "firstReportedAt"<end_at GROUP BY current,intent
    UNION ALL SELECT 'I8',true,priority::text,null,count(*),null FROM opened GROUP BY priority
    UNION ALL SELECT 'I4',true,null,null,count(distinct "contactId"),null FROM opened
    UNION ALL SELECT 'I9',true,CASE WHEN age<1 THEN '<1d' WHEN age<3 THEN '1–<3d' WHEN age<7 THEN '3–<7d' ELSE '7d+' END,
      null,count(*),null FROM opened GROUP BY 3
    UNION ALL SELECT 'C5',p.current,(c."createdAt" AT TIME ZONE ${timezone})::date::text,'new',count(*),null
      FROM valid_promises c JOIN periods p ON c."createdAt">=p.start_at AND c."createdAt"<p.end_at GROUP BY 2,3
    UNION ALL SELECT 'C5',current,(at AT TIME ZONE ${timezone})::date::text,'verified',count(*),null FROM completions GROUP BY 2,3
    UNION ALL SELECT 'C6',true,coalesce("responsibleParty",'UNKNOWN'),null,count(*),null FROM pending GROUP BY 3
    UNION ALL SELECT 'C4',true,null,null,count(*),null FROM pending WHERE "dueAt"<${now}
    UNION ALL SELECT 'C7',true,null,null,count(*),null FROM pending WHERE days=0
    UNION ALL SELECT 'C8',true,null,null,count(*),null FROM pending WHERE days BETWEEN 0 AND 6`
}

export type FindingOrder =
  | "latest"
  | "contactId"
  | "findingTitle"
  | "label"
  | "series"
export type FindingPosition = { id: string; ordinal: number }

// A code is new in a period unless it was present immediately before the
// period and in every assessment since. Multiple problems can share a code.
function findingRuns(input: ReportWindow, now: Date, both: boolean) {
  return sql`${periods(input)},
    versions AS NOT MATERIALIZED (
      SELECT a.id,a."analyzedAt",v."conversationId",v."contactId",a.details->'findings' AS findings
      FROM ${analysis} a JOIN (${visibleEpisodes(input)}) v ON a."episodeId"=v.id
      WHERE a."workspaceId"=${input.workspaceId} AND a."analyzedAt" < ${input.to}
        AND a."analyzedAt" <= ${now}
    ),
    assessments AS (
      SELECT p.current,p.start_at,a.*,
        row_number() OVER (PARTITION BY p.current,a."conversationId" ORDER BY a."analyzedAt" DESC,a.id DESC) AS rank
      FROM versions a JOIN periods p ON a."analyzedAt" >= p.start_at AND a."analyzedAt" < p.end_at
      WHERE ${both} OR p.current
    ),
    newest AS (
      SELECT * FROM assessments WHERE rank=1 AND jsonb_array_length(findings)>0
    ),
    baseline AS (
      SELECT DISTINCT ON (n.current,n."conversationId") n.current,n."conversationId",v.findings
      FROM newest n JOIN versions v ON v."conversationId"=n."conversationId" AND v."analyzedAt" < n.start_at
      ORDER BY n.current,n."conversationId",v."analyzedAt" DESC,v.id DESC
    ),
    continuous AS (
      SELECT b.current,b."conversationId",code
      FROM baseline b CROSS JOIN LATERAL (
        SELECT DISTINCT item->>'code' AS code FROM jsonb_array_elements(b.findings) item
      ) prior
      JOIN assessments a ON a.current=b.current AND a."conversationId"=b."conversationId"
      GROUP BY b.current,b."conversationId",code
      HAVING bool_and(coalesce(a.findings @> jsonb_build_array(jsonb_build_object('code',code)),false))
    ),
    active AS (
      SELECT n.current,n.id,n."contactId",f.ordinal::int, f.item
      FROM newest n CROSS JOIN LATERAL jsonb_array_elements(n.findings) WITH ORDINALITY f(item,ordinal)
      LEFT JOIN continuous c ON c.current=n.current AND c."conversationId"=n."conversationId" AND c.code=f.item->>'code'
      WHERE c.code IS NULL AND f.item->>'status' IS DISTINCT FROM 'CLOSED'
    )`
}

function findingPage(
  input: ReportWindow,
  now: Date,
  page: {
    after?: FindingPosition
    limit: number
    sort: FindingOrder
    ascending: boolean
  },
) {
  const { after, sort, ascending, limit } = page
  const keys = {
    latest: sql`a.id`,
    contactId: sql`coalesce(nullif(c."fullName",''),a."contactId"::text)`,
    findingTitle: sql`a.item->>'title'`,
    label: sql`a.item->>'reason'`,
    series: sql`a.item->>'suggestedAction'`,
  }
  const key = sort === "latest" ? keys.latest : sql`coalesce(${keys[sort]},'')`
  const join =
    sort === "contactId"
      ? sql`LEFT JOIN ${contact} c ON c.id=a."contactId" AND c."workspaceId"=${input.workspaceId}`
      : sql``
  const direction = ascending ? sql`ASC` : sql`DESC`
  const operator = ascending ? sql`>` : sql`<`
  // Text ordering needs the anchor's sort value. Include the anchor so
  // the caller can distinguish a removed row from the end of the list.
  const includeAnchor = after && sort !== "latest"
  let filter = sql``
  if (after) {
    filter =
      sort === "latest"
        ? sql`WHERE (id,ordinal) ${operator} (${after.id}::bigint,${after.ordinal}::int)`
        : sql`WHERE (sort_key,id,ordinal) ${ascending ? sql`>=` : sql`<=`}
      (SELECT sort_key,id,ordinal FROM ordered WHERE id=${after.id} AND ordinal=${after.ordinal})`
  }
  return sql`WITH ${findingRuns(input, now, false)}, ordered AS (
    SELECT a.id,a.ordinal,${key} AS sort_key FROM active a ${join}
  )
  SELECT id::text AS id,ordinal FROM ordered ${filter}
  ORDER BY sort_key ${direction},ordered.id ${direction},ordinal ${direction} LIMIT ${limit + (includeAnchor ? 2 : 1)}`
}

export const intelligenceReportRepository = {
  visibleEpisodes,
  async aggregate(input: ReportWindow, now: Date) {
    const rows: IntelligenceMetric[] = []
    for (const query of [
      episodeMetrics(input, now),
      issueMetrics(input, now),
      sql`WITH ${findingRuns(input, now, true)}
        SELECT 'B4' AS metric,current,null AS label,null AS series,count(*)::int AS value,null AS denominator
        FROM active GROUP BY current`,
    ]) {
      rows.push(...(await db.execute<IntelligenceMetric>(query)).rows)
    }
    return rows
  },
  async findings(
    input: ReportWindow,
    now: Date,
    page: Parameters<typeof findingPage>[2],
  ) {
    return (await db.execute<FindingPosition>(findingPage(input, now, page)))
      .rows
  },
  // Page caches contain only positions. Check visibility again even on a hit.
  analysisSources(input: ReportWindow, ids: string[]) {
    const visible = visibleEpisodes(input).as("visible")
    return db
      .select({
        id: analysis.id,
        workspaceId: analysis.workspaceId,
        conversationId: visible.conversationId,
        contactId: visible.contactId,
        contactName: contact.fullName,
        sources: analysis.sources,
        findings: sql<
          NonNullable<typeof analysis.$inferSelect.details>["findings"]
        >`${analysis.details}->'findings'`,
      })
      .from(analysis)
      .innerJoin(visible, eq(analysis.episodeId, visible.id))
      .leftJoin(
        contact,
        and(
          eq(contact.workspaceId, input.workspaceId),
          eq(contact.id, visible.contactId),
        ),
      )
      .where(
        and(
          eq(analysis.workspaceId, input.workspaceId),
          sql`${analysis.id} = ANY(${sql.param(ids)}::bigint[])`,
        ),
      )
  },
}
