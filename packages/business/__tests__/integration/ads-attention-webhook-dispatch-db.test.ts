// @vitest-environment node
/**
 * Attention transitions handed to webhooks, against a real Postgres and the
 * production paths: transitions written by the attention writer under the
 * account gate (`writeSubjectVerdicts`), handed off by the dispatcher
 * (`dispatchAdsAttentionWebhooks`) into `WebhookDelivery` rows and storm
 * summaries. Commits for real; every test deletes its workspace afterwards.
 * The delivery queue and Redis are stubbed (the rows are the source of
 * truth); the frozen-owner guard is stubbed so one test can freeze a
 * workspace.
 */
import { and, db, eq, sql } from "@chatbotx.io/database/client"
import {
  type AdsAttentionAccountKey,
  adsAttentionGateRepository,
} from "@chatbotx.io/database/repositories"
import {
  adsAttentionEventModel,
  adsAttentionWebhookSummaryMemberModel,
  adsAttentionWebhookSummaryModel,
  conditionModel,
  userModel,
  webhookDeliveryModel,
  webhookModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

const enqueued = vi.hoisted(() => ({ deliveries: [] as unknown[] }))
const frozen = vi.hoisted(() => ({ workspaceIds: new Set<string>() }))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  enqueueWebhookDeliveries: (deliveries: unknown[]) => {
    enqueued.deliveries.push(...deliveries)
    return Promise.resolve()
  },
}))
vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  cacheConnections: {
    useExisting: () => Promise.reject(new Error("no redis in this test")),
  },
}))
vi.mock("../../src/workspace-lifecycle/with-blocked-owner-guard", () => ({
  withBlockedOwnerGuard: async <T>(
    workspaceId: string | undefined,
    fn: () => Promise<T>,
  ): Promise<T | undefined> =>
    workspaceId && frozen.workspaceIds.has(workspaceId)
      ? undefined
      : await fn(),
}))

const { writeSubjectVerdicts } = await import("../../src/ads-attention/writer")
const { dispatchAdsAttentionWebhooks } = await import(
  "../../src/ads-attention/webhook-dispatch"
)
const { listAttentionSummaryEvents } = await import(
  "../../src/webhook/ads-attention-summary"
)
const { maintainAdsAttention } = await import(
  "../../src/ads-attention/maintenance"
)

const createdWorkspaces: { workspaceId: string; ownerId: string }[] = []

async function seedWorkspace(): Promise<string> {
  const suffix = crypto.randomUUID()
  const [owner] = await db
    .insert(userModel)
    .values({ email: `ads-attention-webhook-${suffix}@example.test` })
    .returning({ id: userModel.id })
  const [workspace] = await db
    .insert(workspaceModel)
    .values({
      name: `ads-attention-webhook-${suffix}`,
      ownerId: owner?.id ?? "",
    })
    .returning({ id: workspaceModel.id })
  const seeded = { workspaceId: workspace?.id ?? "", ownerId: owner?.id ?? "" }
  createdWorkspaces.push(seeded)
  return seeded.workspaceId
}

const ALL_SCOPES = {
  networkScope: "all",
  networks: [],
  accountScope: "all",
  accounts: [],
  kindScope: "all",
  kinds: [],
}

/** A webhook with one adsAttention condition (setup data: the API path is tested in the builder). */
async function seedWebhook(
  workspaceId: string,
  value: Record<string, unknown> = {
    events: ["opened", "resolved"],
    ...ALL_SCOPES,
  },
): Promise<string> {
  const [webhook] = await db
    .insert(webhookModel)
    .values({
      workspaceId,
      name: "attention",
      url: "https://example.test/hook",
    })
    .returning({ id: webhookModel.id })
  await db.insert(conditionModel).values({
    webhookId: webhook?.id ?? "",
    type: "adsAttention",
    value,
  })
  return webhook?.id ?? ""
}

const accountKeyFor = (workspaceId: string): AdsAttentionAccountKey => ({
  workspaceId,
  network: "meta",
  adAccountKey: "act_100",
})

/** Writes verdicts through the attention writer under the account's gate, as the writers do. */
async function observe(
  key: AdsAttentionAccountKey,
  verdicts: {
    subjectKey: string
    kind: "rejected" | "deliveryIssue" | "reconnect" | "syncFailing"
    state: "failing" | "healthy"
  }[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await adsAttentionGateRepository.lockAccountGates([key], tx)
    await writeSubjectVerdicts(
      tx,
      key,
      verdicts.map(({ subjectKey, kind, state }) => ({
        subjectKey,
        kind,
        verdict:
          state === "failing"
            ? { state: "failing", reasonCode: "code_1" }
            : { state: "healthy" },
      })),
      { observedAt: new Date(), source: "inventory" },
    )
  })
}

const deliveriesOf = async (workspaceId: string) =>
  await db
    .select({
      webhookId: webhookDeliveryModel.webhookId,
      eventType: webhookDeliveryModel.eventType,
      eventId: webhookDeliveryModel.eventId,
      payload: webhookDeliveryModel.payload,
    })
    .from(webhookDeliveryModel)
    .where(eq(webhookDeliveryModel.workspaceId, workspaceId))

const eventsOf = async (workspaceId: string) =>
  await db
    .select()
    .from(adsAttentionEventModel)
    .where(eq(adsAttentionEventModel.workspaceId, workspaceId))

/** Moves the workspace's windows into the past, as if 5 minutes had passed. */
const endWindows = async (workspaceId: string) => {
  await db
    .update(adsAttentionWebhookSummaryModel)
    .set({
      windowStart: sql`"windowStart" - interval '10 minutes'`,
      windowEnd: sql`"windowEnd" - interval '10 minutes'`,
    })
    .where(eq(adsAttentionWebhookSummaryModel.workspaceId, workspaceId))
}

beforeEach(() => {
  enqueued.deliveries.length = 0
  frozen.workspaceIds.clear()
})

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const { workspaceId, ownerId } of createdWorkspaces.splice(0)) {
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  }
})

describe.skipIf(!realDatabaseUrl())("attention webhooks", () => {
  test("one opening and its resolution: exactly one allowlisted delivery each, never twice", async () => {
    const workspaceId = await seedWorkspace()
    const webhookId = await seedWebhook(workspaceId)
    const key = accountKeyFor(workspaceId)

    await observe(key, [
      { subjectKey: "ad:1", kind: "rejected", state: "failing" },
    ])
    await dispatchAdsAttentionWebhooks()
    await dispatchAdsAttentionWebhooks()

    const [opened] = await deliveriesOf(workspaceId)
    expect(await deliveriesOf(workspaceId)).toHaveLength(1)
    expect(opened?.webhookId).toBe(webhookId)
    expect(opened?.eventType).toBe("attention_opened")
    const [openedEvent] = await eventsOf(workspaceId)
    expect(openedEvent?.dispatchOutcome).toBe("recorded")
    expect(opened?.payload).toEqual({
      schema_version: 1,
      event: "attention_opened",
      event_id: `attention_opened-${openedEvent?.id}`,
      occurred_at: openedEvent?.occurredAt.toISOString(),
      workspace_id: workspaceId,
      network: "meta",
      ad_account_id: "act_100",
      attention: {
        id: openedEvent?.attentionItemId,
        episode_id: openedEvent?.episodeId,
        subject_key: "ad:1",
        kind: "rejected",
        reason_code: "code_1",
        item_revision: String(openedEvent?.itemRevision),
      },
    })
    expect(enqueued.deliveries).toHaveLength(1)

    await observe(key, [
      { subjectKey: "ad:1", kind: "rejected", state: "healthy" },
    ])
    await dispatchAdsAttentionWebhooks()
    await dispatchAdsAttentionWebhooks()
    const deliveries = await deliveriesOf(workspaceId)
    expect(deliveries.map((delivery) => delivery.eventType).sort()).toEqual([
      "attention_opened",
      "attention_resolved",
    ])
    const resolved = deliveries.find(
      (delivery) => delivery.eventType === "attention_resolved",
    )
    expect(resolved?.payload).toMatchObject({
      attention: { episode_id: openedEvent?.episodeId, subject_key: "ad:1" },
    })
  })

  test("recipients are the conditions that select the transition when it is written, by every filter", async () => {
    const workspaceId = await seedWorkspace()
    const key = accountKeyFor(workspaceId)
    const everything = await seedWebhook(workspaceId)
    const thisAccount = await seedWebhook(workspaceId, {
      events: ["opened"],
      networkScope: "selected",
      networks: ["meta"],
      accountScope: "selected",
      accounts: [{ network: "meta", adAccountId: "act_100" }],
      kindScope: "selected",
      kinds: ["rejected"],
    })
    await seedWebhook(workspaceId, {
      ...ALL_SCOPES,
      events: ["opened"],
      accountScope: "selected",
      accounts: [{ network: "meta", adAccountId: "act_999" }],
    })
    await seedWebhook(workspaceId, {
      ...ALL_SCOPES,
      events: ["opened"],
      networkScope: "selected",
      networks: ["google"],
    })
    await seedWebhook(workspaceId, {
      ...ALL_SCOPES,
      events: ["opened"],
      kindScope: "selected",
      kinds: ["syncFailing"],
    })
    await seedWebhook(workspaceId, { ...ALL_SCOPES, events: ["resolved"] })

    await observe(key, [
      { subjectKey: "ad:1", kind: "rejected", state: "failing" },
    ])
    const [event] = await eventsOf(workspaceId)
    expect([...(event?.recipientWebhookIds ?? [])].sort()).toEqual(
      [everything, thisAccount].sort(),
    )

    await dispatchAdsAttentionWebhooks()
    expect(
      (await deliveriesOf(workspaceId))
        .map((delivery) => delivery.webhookId)
        .sort(),
    ).toEqual([everything, thisAccount].sort())
  })

  test("a condition created after the transition does not receive it; nobody listening ends as noSubscribers", async () => {
    const workspaceId = await seedWorkspace()
    const key = accountKeyFor(workspaceId)
    await observe(key, [
      { subjectKey: "ad:1", kind: "rejected", state: "failing" },
    ])
    await seedWebhook(workspaceId)

    await dispatchAdsAttentionWebhooks()

    expect(await deliveriesOf(workspaceId)).toHaveLength(0)
    const [event] = await eventsOf(workspaceId)
    expect(event?.dispatchOutcome).toBe("noSubscribers")
    expect(event?.dispatchedAt).not.toBeNull()
  })

  test("edits after the transition never change who receives it: narrowed and removed still get it, widened does not, deleted and turned off are skipped", async () => {
    const workspaceId = await seedWorkspace()
    const key = accountKeyFor(workspaceId)
    const narrowed = await seedWebhook(workspaceId)
    const removed = await seedWebhook(workspaceId)
    const deleted = await seedWebhook(workspaceId)
    const turnedOff = await seedWebhook(workspaceId)
    const widened = await seedWebhook(workspaceId, {
      ...ALL_SCOPES,
      events: ["opened"],
      kindScope: "selected",
      kinds: ["syncFailing"],
    })
    await observe(key, [
      { subjectKey: "ad:1", kind: "rejected", state: "failing" },
    ])

    await db
      .update(conditionModel)
      .set({
        value: {
          ...ALL_SCOPES,
          events: ["opened"],
          kindScope: "selected",
          kinds: ["syncFailing"],
        },
      })
      .where(eq(conditionModel.webhookId, narrowed))
    await db.delete(conditionModel).where(eq(conditionModel.webhookId, removed))
    await db.delete(webhookModel).where(eq(webhookModel.id, deleted))
    await db
      .update(webhookModel)
      .set({ active: false })
      .where(eq(webhookModel.id, turnedOff))
    await db
      .update(conditionModel)
      .set({ value: { events: ["opened", "resolved"], ...ALL_SCOPES } })
      .where(eq(conditionModel.webhookId, widened))

    await dispatchAdsAttentionWebhooks()

    expect(
      (await deliveriesOf(workspaceId))
        .map((delivery) => delivery.webhookId)
        .sort(),
    ).toEqual([narrowed, removed].sort())
  })

  test("a storm: 20 openings go out alone, the rest form one summary whose members are listable; their resolutions follow them", async () => {
    const workspaceId = await seedWorkspace()
    const webhookId = await seedWebhook(workspaceId)
    const key = accountKeyFor(workspaceId)
    const subjects = Array.from({ length: 25 }, (_, index) => `ad:${index}`)

    await observe(
      key,
      subjects.map((subjectKey) => ({
        subjectKey,
        kind: "deliveryIssue" as const,
        state: "failing" as const,
      })),
    )
    await dispatchAdsAttentionWebhooks()

    expect(await deliveriesOf(workspaceId)).toHaveLength(20)
    const [window] = await db
      .select()
      .from(adsAttentionWebhookSummaryModel)
      .where(eq(adsAttentionWebhookSummaryModel.workspaceId, workspaceId))
    expect(window).toMatchObject({
      individualCount: 20,
      memberCount: 5,
      sealedAt: null,
      counts: { "deliveryIssue:opened:limit": 5 },
    })

    // Resolutions: the 20 sent alone resolve alone, the 5 summarized follow into a summary.
    await observe(
      key,
      subjects.map((subjectKey) => ({
        subjectKey,
        kind: "deliveryIssue" as const,
        state: "healthy" as const,
      })),
    )
    await dispatchAdsAttentionWebhooks()
    const afterResolutions = await deliveriesOf(workspaceId)
    expect(
      afterResolutions.filter((d) => d.eventType === "attention_resolved"),
    ).toHaveLength(20)

    await endWindows(workspaceId)
    await dispatchAdsAttentionWebhooks()
    const summaries = (await deliveriesOf(workspaceId)).filter(
      (delivery) => delivery.eventType === "attention_summary",
    )
    expect(summaries).toHaveLength(1)
    expect(summaries[0]?.payload).toMatchObject({
      event: "attention_summary",
      event_id: `attention_summary-${window?.id}`,
      ad_account_id: "act_100",
      summary: {
        id: window?.id,
        member_count: 10,
        counts: [
          {
            kind: "deliveryIssue",
            transition: "opened",
            reason: "limit",
            count: 5,
          },
          {
            kind: "deliveryIssue",
            transition: "resolved",
            reason: "opening",
            count: 5,
          },
        ],
        truncated: false,
      },
    })

    const firstPage = await listAttentionSummaryEvents({
      workspaceId,
      webhookId,
      summaryId: window?.id ?? "",
      limit: 6,
    })
    expect(firstPage.items).toHaveLength(6)
    expect(firstPage.nextCursor).not.toBeNull()
    const secondPage = await listAttentionSummaryEvents({
      workspaceId,
      webhookId,
      summaryId: window?.id ?? "",
      cursor: firstPage.nextCursor ?? undefined,
      limit: 6,
    })
    expect(secondPage.items).toHaveLength(4)
    expect(secondPage.nextCursor).toBeNull()
    const sampleIds = new Set(
      (summaries[0]?.payload as { summary: { sample_event_ids: string[] } })
        .summary.sample_event_ids,
    )
    for (const item of [...firstPage.items, ...secondPage.items]) {
      expect(sampleIds.has((item.event as { event_id: string }).event_id)).toBe(
        true,
      )
    }
    // Sealed once: another run adds nothing.
    await dispatchAdsAttentionWebhooks()
    expect(
      (await deliveriesOf(workspaceId)).filter(
        (delivery) => delivery.eventType === "attention_summary",
      ),
    ).toHaveLength(1)
  })

  test("an open reconnect hides child openings: they are summarized with the parent's episode", async () => {
    const workspaceId = await seedWorkspace()
    const webhookId = await seedWebhook(workspaceId)
    const key = accountKeyFor(workspaceId)

    await observe(key, [
      { subjectKey: "account", kind: "reconnect", state: "failing" },
    ])
    await observe(key, [
      { subjectKey: "ad:7", kind: "rejected", state: "failing" },
    ])
    await dispatchAdsAttentionWebhooks()

    const deliveries = await deliveriesOf(workspaceId)
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0]?.payload).toMatchObject({
      attention: { subject_key: "account", kind: "reconnect" },
    })
    const [member] = await db
      .select()
      .from(adsAttentionWebhookSummaryMemberModel)
      .where(eq(adsAttentionWebhookSummaryMemberModel.webhookId, webhookId))
    const parent = (await eventsOf(workspaceId)).find(
      (event) => event.kind === "reconnect",
    )
    expect(member).toMatchObject({
      reason: "parent",
      kind: "rejected",
      parentEpisodeId: parent?.episodeId,
    })
  })

  test("a resolution waits for its opening to be handed off first", async () => {
    const workspaceId = await seedWorkspace()
    await seedWebhook(workspaceId)
    const key = accountKeyFor(workspaceId)
    await observe(key, [
      { subjectKey: "ad:1", kind: "rejected", state: "failing" },
    ])
    await observe(key, [
      { subjectKey: "ad:1", kind: "rejected", state: "healthy" },
    ])
    // The opening failed once and waits for its retry; the resolution is due now.
    await db
      .update(adsAttentionEventModel)
      .set({ nextAttemptAt: sql`now() + interval '1 hour'` })
      .where(
        and(
          eq(adsAttentionEventModel.workspaceId, workspaceId),
          eq(adsAttentionEventModel.transition, "opened"),
        ),
      )

    await dispatchAdsAttentionWebhooks()

    expect(await deliveriesOf(workspaceId)).toHaveLength(0)
    const resolution = (await eventsOf(workspaceId)).find(
      (event) => event.transition === "resolved",
    )
    expect(resolution?.dispatchedAt).toBeNull()
    expect(resolution?.attempts).toBe(0)
  })

  test("paused, purging or frozen: nothing is handed off and the backlog is kept", async () => {
    const workspaceId = await seedWorkspace()
    await seedWebhook(workspaceId)
    const key = accountKeyFor(workspaceId)
    await observe(key, [
      { subjectKey: "ad:1", kind: "rejected", state: "failing" },
    ])

    vi.stubEnv("ADS_ATTENTION_WEBHOOKS_ENABLED", "false")
    await dispatchAdsAttentionWebhooks()
    expect(await deliveriesOf(workspaceId)).toHaveLength(0)
    vi.unstubAllEnvs()

    frozen.workspaceIds.add(workspaceId)
    await dispatchAdsAttentionWebhooks()
    expect(await deliveriesOf(workspaceId)).toHaveLength(0)
    const [deferred] = await eventsOf(workspaceId)
    expect(deferred?.dispatchedAt).toBeNull()
    expect(deferred?.attempts).toBe(0)
    expect(deferred?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now())
    frozen.workspaceIds.clear()
    await db
      .update(adsAttentionEventModel)
      .set({ nextAttemptAt: sql`now()` })
      .where(eq(adsAttentionEventModel.workspaceId, workspaceId))

    await db
      .update(workspaceModel)
      .set({ purgeStartedAt: new Date() })
      .where(eq(workspaceModel.id, workspaceId))
    await dispatchAdsAttentionWebhooks()
    expect(await deliveriesOf(workspaceId)).toHaveLength(0)
    expect((await eventsOf(workspaceId))[0]?.dispatchedAt).toBeNull()

    await db
      .update(workspaceModel)
      .set({ purgeStartedAt: null })
      .where(eq(workspaceModel.id, workspaceId))
    await dispatchAdsAttentionWebhooks()
    expect(await deliveriesOf(workspaceId)).toHaveLength(1)
  })

  test("retention counts from the seal: a window sealed after a long pause keeps its members 30 days", async () => {
    const workspaceId = await seedWorkspace()
    const webhookId = await seedWebhook(workspaceId)
    const key = accountKeyFor(workspaceId)
    await observe(key, [
      { subjectKey: "account", kind: "reconnect", state: "failing" },
    ])
    await observe(key, [
      { subjectKey: "ad:1", kind: "rejected", state: "failing" },
    ])
    await dispatchAdsAttentionWebhooks()
    // The window ended 40 days ago (a long pause) and is sealed only now.
    await db
      .update(adsAttentionWebhookSummaryModel)
      .set({
        windowStart: sql`now() - interval '40 days 5 minutes'`,
        windowEnd: sql`now() - interval '40 days'`,
      })
      .where(eq(adsAttentionWebhookSummaryModel.webhookId, webhookId))
    await dispatchAdsAttentionWebhooks()

    await maintainAdsAttention()
    const [kept] = await db
      .select({ sealedAt: adsAttentionWebhookSummaryModel.sealedAt })
      .from(adsAttentionWebhookSummaryModel)
      .where(eq(adsAttentionWebhookSummaryModel.webhookId, webhookId))
    expect(kept?.sealedAt).not.toBeNull()

    // 31 days after the seal it goes, members first.
    await db
      .update(adsAttentionWebhookSummaryModel)
      .set({ sealedAt: sql`now() - interval '31 days'` })
      .where(eq(adsAttentionWebhookSummaryModel.webhookId, webhookId))
    await maintainAdsAttention()
    expect(
      await db
        .select()
        .from(adsAttentionWebhookSummaryModel)
        .where(eq(adsAttentionWebhookSummaryModel.webhookId, webhookId)),
    ).toHaveLength(0)
    expect(
      await db
        .select()
        .from(adsAttentionWebhookSummaryMemberModel)
        .where(eq(adsAttentionWebhookSummaryMemberModel.webhookId, webhookId)),
    ).toHaveLength(0)
  })
})
