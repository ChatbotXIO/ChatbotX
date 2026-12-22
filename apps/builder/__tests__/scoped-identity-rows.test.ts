import { describe, expect, test } from "vitest"
import type { ContactInboxResource } from "@/features/contact-inboxes/schema/resource"
import {
  applyContactInboxProfile,
  buildScopedIdentityFields,
  formatCount,
  formatYesNo,
  UNKNOWN_VALUE_PLACEHOLDER,
} from "@/features/contacts/lib/scoped-identity-rows"

const t = (key: string) => key
const formatNumber = (value: number) => `#${value}`
const context = { t, formatNumber }

const buildInbox = (
  overrides: Partial<ContactInboxResource>,
): ContactInboxResource => ({
  id: "ci-1",
  contactId: "c-1",
  inboxId: "i-1",
  channel: "instagram",
  source: "inboundMessage",
  sourceId: "igsid",
  language: null,
  lastIncomingMessageAt: null,
  contactLastReadAt: null,
  inbox: { name: "IG" },
  ...overrides,
})

const valuesByKey = (inbox: ContactInboxResource) =>
  Object.fromEntries(
    buildScopedIdentityFields(inbox, context).map((row) => [
      row.key,
      row.value,
    ]),
  )

describe("formatters", () => {
  test("formatYesNo keeps false as a real answer and null as unknown", () => {
    expect(formatYesNo(true, context)).toBe("fields.channelProfile.yes")
    expect(formatYesNo(false, context)).toBe("fields.channelProfile.no")
    expect(formatYesNo(null, context)).toBeNull()
    expect(formatYesNo(undefined, context)).toBeNull()
  })

  test("formatCount keeps 0 as a real count and null as unknown", () => {
    expect(formatCount(0, context)).toBe("#0")
    expect(formatCount(42, context)).toBe("#42")
    expect(formatCount(1234, context)).toBe("#1234")
    expect(formatCount(null, context)).toBeNull()
    expect(formatCount(undefined, context)).toBeNull()
  })
})

describe("buildScopedIdentityFields", () => {
  test("instagram shows a dash for unknown (null) values", () => {
    expect(
      valuesByKey(buildInbox({ followsBusiness: null, followerCount: null })),
    ).toEqual({
      followsBusiness: UNKNOWN_VALUE_PLACEHOLDER,
      followerCount: UNKNOWN_VALUE_PLACEHOLDER,
    })
  })

  test("instagram treats keys missing from an old payload as unknown", () => {
    expect(valuesByKey(buildInbox({}))).toEqual({
      followsBusiness: UNKNOWN_VALUE_PLACEHOLDER,
      followerCount: UNKNOWN_VALUE_PLACEHOLDER,
    })
  })

  test("instagram renders false and 0 instead of a dash", () => {
    expect(
      valuesByKey(buildInbox({ followsBusiness: false, followerCount: 0 })),
    ).toEqual({
      followsBusiness: "fields.channelProfile.no",
      followerCount: "#0",
    })
  })

  test("instagram renders true and a positive count", () => {
    expect(
      valuesByKey(buildInbox({ followsBusiness: true, followerCount: 1500 })),
    ).toEqual({
      followsBusiness: "fields.channelProfile.yes",
      followerCount: "#1500",
    })
  })

  test("rows are read-only and labelled through i18n keys", () => {
    const rows = buildScopedIdentityFields(
      buildInbox({ followsBusiness: true, followerCount: 3 }),
      context,
    )
    expect(rows.map((row) => row.label)).toEqual([
      "fields.channelProfile.followsBusiness",
      "fields.channelProfile.followerCount",
    ])
    expect(rows.every((row) => row.readOnly)).toBe(true)
  })

  test.each([
    ["zalo", "fields.channelProfile.followsOfficialAccount"],
    ["zaloPersonal", "fields.channelProfile.isFriend"],
  ])("%s shows its follow fact under its own label, and no follower count", (channel, label) => {
    const rows = (followsBusiness: boolean | null) =>
      buildScopedIdentityFields(
        buildInbox({ channel, followsBusiness, followerCount: 9 }),
        context,
      ).map((row) => [row.key, row.label, row.value])

    expect(rows(true)).toEqual([
      ["followsBusiness", label, "fields.channelProfile.yes"],
    ])
    expect(rows(false)).toEqual([
      ["followsBusiness", label, "fields.channelProfile.no"],
    ])
    expect(rows(null)).toEqual([
      ["followsBusiness", label, UNKNOWN_VALUE_PLACEHOLDER],
    ])
  })

  // LINE and TikTok learn it from events only: an unknown value is no row, not
  // a "—" that reads as "checked and nothing there".
  test.each([
    ["line", "fields.channelProfile.addedAsFriend"],
    ["tiktok", "fields.channelProfile.followsBusiness"],
  ])("%s shows a known follow fact and hides an unknown one", (channel, label) => {
    const rows = (followsBusiness: boolean | null) =>
      buildScopedIdentityFields(
        buildInbox({ channel, followsBusiness, followerCount: 9 }),
        context,
      ).map((row) => [row.key, row.label, row.value])

    expect(rows(true)).toEqual([
      ["followsBusiness", label, "fields.channelProfile.yes"],
    ])
    expect(rows(false)).toEqual([
      ["followsBusiness", label, "fields.channelProfile.no"],
    ])
    expect(rows(null)).toEqual([])
  })

  test("a non-instagram channel gets no instagram rows", () => {
    expect(
      buildScopedIdentityFields(
        buildInbox({
          channel: "messenger",
          followsBusiness: true,
          followerCount: 9,
        }),
        context,
      ),
    ).toEqual([])
  })

  test("whatsapp still hides unknown values and shows set ones", () => {
    expect(
      valuesByKey(
        buildInbox({
          channel: "whatsapp",
          sourceUserId: "bsuid-1",
          sourceUsername: null,
        }),
      ),
    ).toEqual({ sourceUserId: "bsuid-1" })
  })

  test("the BSUID row carries its meaning for the hover; the username row has none", () => {
    const rows = buildScopedIdentityFields(
      buildInbox({
        channel: "whatsapp",
        sourceUserId: "bsuid-1",
        sourceUsername: "ada",
      }),
      context,
    )
    expect(rows.map(({ key, description }) => ({ key, description }))).toEqual([
      {
        key: "sourceUserId",
        description: t("fields.channelIdentity.hint.bsuid"),
      },
      { key: "sourceUsername", description: undefined },
    ])
  })

  test("an unknown channel or missing inbox yields no rows", () => {
    expect(buildScopedIdentityFields(undefined, context)).toEqual([])
    expect(
      buildScopedIdentityFields(buildInbox({ channel: "bogus" }), context),
    ).toEqual([])
  })
})

describe("applyContactInboxProfile", () => {
  const stored = buildInbox({ followsBusiness: true, followerCount: 5 })
  const profile = (
    overrides: Partial<{
      contactInboxId: string
      followsBusiness: boolean | null
      followerCount: number | null
    }>,
  ) => ({
    contactInboxId: "ci-1",
    followsBusiness: false,
    followerCount: 0,
    ...overrides,
  })

  test("overlays the live facts, false and 0 included", () => {
    expect(applyContactInboxProfile(stored, [profile({})])).toEqual({
      ...stored,
      followsBusiness: false,
      followerCount: 0,
    })
  })

  test("a live null wins over the stored value", () => {
    expect(
      applyContactInboxProfile(stored, [
        profile({ followsBusiness: null, followerCount: null }),
      ]),
    ).toMatchObject({ followsBusiness: null, followerCount: null })
  })

  test("without profiles the contact inbox is unchanged", () => {
    expect(applyContactInboxProfile(stored, undefined)).toBe(stored)
    expect(applyContactInboxProfile(stored, [])).toBe(stored)
  })

  test("an undefined contact inbox stays undefined", () => {
    expect(applyContactInboxProfile(undefined, [profile({})])).toBeUndefined()
  })

  test("a profile of another contact inbox leaves it unchanged", () => {
    expect(
      applyContactInboxProfile(stored, [profile({ contactInboxId: "ci-9" })]),
    ).toBe(stored)
  })
})
