import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test } from "vitest"
import { buildCtwaSegmentPredicate } from "../src/queries/contact-filter"
import { buildSummaryEventPredicate } from "../src/queries/contact-filter/ctwa-retarget"

const since = new Date("2026-08-01T00:00:00.000Z")
const until = new Date("2026-08-10T23:59:59.999Z")

const render = (predicate: ReturnType<typeof buildCtwaSegmentPredicate>) =>
  new PgDialect().sqlToQuery(predicate)

describe("buildCtwaSegmentPredicate — conversations segment channel scoping", () => {
  test("messenger without an integration id still excludes instagram-channel ContactInbox rows", () => {
    const query = render(
      buildCtwaSegmentPredicate({
        segment: "conversations",
        channel: "messenger",
        since,
        until,
      }),
    )

    expect(query.sql).toContain('"ContactInbox"."channel" =')
    expect(query.params).toContain("messenger")
    expect(query.params).not.toContain("instagram")
  })

  test("instagram without an integration id still excludes messenger-channel ContactInbox rows", () => {
    const query = render(
      buildCtwaSegmentPredicate({
        segment: "conversations",
        channel: "instagram",
        since,
        until,
      }),
    )

    expect(query.sql).toContain('"ContactInbox"."channel" =')
    expect(query.params).toContain("instagram")
    expect(query.params).not.toContain("messenger")
  })

  test("messenger WITH an integration id keeps the channel scope alongside the EXISTS scope", () => {
    const query = render(
      buildCtwaSegmentPredicate({
        segment: "conversations",
        channel: "messenger",
        integrationMessengerId: "im-1",
        workspaceId: "ws-1",
        since,
        until,
      }),
    )

    expect(query.sql).toContain('"ContactInbox"."channel" =')
    expect(query.sql).toContain("EXISTS")
    expect(query.params).toContain("messenger")
    expect(query.params).toContain("im-1")
  })

  test("instagram WITH an integration id keeps the channel scope alongside the EXISTS scope", () => {
    const query = render(
      buildCtwaSegmentPredicate({
        segment: "conversations",
        channel: "instagram",
        integrationInstagramId: "ig-1",
        workspaceId: "ws-1",
        since,
        until,
      }),
    )

    expect(query.sql).toContain('"ContactInbox"."channel" =')
    expect(query.sql).toContain("EXISTS")
    expect(query.params).toContain("instagram")
    expect(query.params).toContain("ig-1")
  })

  test("whatsapp (channel omitted) keeps the original ctwaClid predicate with no ContactInbox.channel scope", () => {
    const query = render(
      buildCtwaSegmentPredicate({
        segment: "conversations",
        since,
        until,
      }),
    )

    expect(query.sql).toContain("ctwaClid")
    expect(query.sql).not.toContain('"ContactInbox"."channel" =')
  })

  test("whatsapp (channel explicit) keeps the ctwaClid predicate with no ContactInbox.channel scope", () => {
    const query = render(
      buildCtwaSegmentPredicate({
        segment: "conversations",
        channel: "whatsapp",
        since,
        until,
      }),
    )

    expect(query.sql).toContain("ctwaClid")
    expect(query.sql).not.toContain('"ContactInbox"."channel" =')
  })

  test("integrationMessengerId alone (no channel) still scopes to messenger — the legacy-caller fallback", () => {
    const query = render(
      buildCtwaSegmentPredicate({
        segment: "conversations",
        integrationMessengerId: "im-1",
        workspaceId: "ws-1",
        since,
        until,
      }),
    )

    expect(query.sql).toContain('"ContactInbox"."channel" =')
    expect(query.sql).toContain("EXISTS")
    expect(query.params).toContain("messenger")
    expect(query.params).toContain("im-1")
    expect(query.params).not.toContain("instagram")
  })

  test("integrationInstagramId alone (no channel) still scopes to instagram — the legacy-caller fallback", () => {
    const query = render(
      buildCtwaSegmentPredicate({
        segment: "conversations",
        integrationInstagramId: "ig-1",
        workspaceId: "ws-1",
        since,
        until,
      }),
    )

    expect(query.sql).toContain('"ContactInbox"."channel" =')
    expect(query.sql).toContain("EXISTS")
    expect(query.params).toContain("instagram")
    expect(query.params).toContain("ig-1")
    expect(query.params).not.toContain("messenger")
  })

  test("facebook (workspace-wide Lead Ads) produces an always-false predicate, never the any-channel fallback", () => {
    const query = render(
      buildCtwaSegmentPredicate({
        segment: "conversations",
        channel: "facebook",
        since,
        until,
      }),
    )

    expect(query.sql.trim()).toBe("FALSE")
    expect(query.params).toEqual([])
    // Never the any-channel fallback (ctwaClid OR ad-referral for
    // messenger/instagram) — facebook has no contact-scoped ad conversation.
    expect(query.sql).not.toContain("ctwaClid")
    expect(query.sql).not.toContain("referral")
  })
})

describe("buildCtwaSegmentPredicate — leads/purchases segment channel scoping", () => {
  test("integrationMessengerId alone (no channel) scopes AdsConversionEvent.channel to messenger", () => {
    const query = render(
      buildCtwaSegmentPredicate({
        segment: "leads",
        integrationMessengerId: "im-1",
        workspaceId: "ws-1",
        since,
        until,
      }),
    )

    expect(query.sql).toContain('"AdsConversionEvent"."channel" =')
    expect(query.params).toContain("messenger")
    expect(query.params).not.toContain("instagram")
  })

  test("integrationInstagramId alone (no channel) scopes AdsConversionEvent.channel to instagram", () => {
    const query = render(
      buildCtwaSegmentPredicate({
        segment: "purchases",
        integrationInstagramId: "ig-1",
        workspaceId: "ws-1",
        since,
        until,
      }),
    )

    expect(query.sql).toContain('"AdsConversionEvent"."channel" =')
    expect(query.params).toContain("instagram")
    expect(query.params).not.toContain("messenger")
  })
})

describe("leads/purchases read only ad-caused rows", () => {
  test("working table: a click-id channel or an ad id", () => {
    const query = render(
      buildCtwaSegmentPredicate({ segment: "leads", since, until }),
    )

    expect(query.sql).toContain(
      '("AdsConversionEvent"."channel" in ($1) OR NULLIF("AdsConversionEvent"."adId", \'\') IS NOT NULL)',
    )
    expect(query.params[0]).toBe("whatsapp")
  })

  test("summary: a click-id channel or a non-empty ad id", () => {
    const query = render(
      buildSummaryEventPredicate({ segment: "leads", since, until }),
    )

    expect(query.sql).toContain(
      '("ContactConversion"."channel" in ($1) OR NULLIF("ContactConversion"."adId", \'\') IS NOT NULL)',
    )
    expect(query.params[0]).toBe("whatsapp")
  })
})
