import { describe, expect, test } from "vitest"
import { DEFAULT_EXPORT_COLUMNS } from "../src/channel-post/export-columns"
import {
  CHANNEL_POST_EXPORT_KINDS,
  type ChannelPostCommentExportKind,
  channelPostCommentExportKinds,
  channelPostExportKinds,
  isChannelPostCommentExportKind,
  mayExportKind,
} from "../src/channel-post/export-kinds"
import {
  createChannelRowBuilder,
  type ExportRow,
  keepEarliestRow,
} from "../src/channel-post/export-rows"

const comment = (overrides: Record<string, unknown> = {}) => ({
  author: { id: "a1", name: "An" },
  createdAt: new Date("2026-11-22T10:00:00.000Z"),
  fromOwner: false,
  hidden: false,
  id: "c1",
  parentId: null,
  text: "hello",
  ...overrides,
})

const rowBuilder = (kind: ChannelPostCommentExportKind) =>
  createChannelRowBuilder(kind, DEFAULT_EXPORT_COLUMNS[kind])

const context = { canViewEmailAndPhone: true, postLabel: "Flash sale" }

describe("export kinds config", () => {
  test("every kind has a header, in the stored comments CSV's column order", () => {
    expect(channelPostExportKinds).toEqual([
      "comments",
      "phones",
      "emails",
      "rows",
    ])
    expect(CHANNEL_POST_EXPORT_KINDS.comments.header).toEqual([
      "createdAt",
      "post",
      "customer",
      "phone",
      "text",
      "hidden",
    ])
    expect(CHANNEL_POST_EXPORT_KINDS.phones.header).toEqual([
      "customer",
      "phone",
      "firstCommentAt",
      "post",
    ])
    expect(CHANNEL_POST_EXPORT_KINDS.emails.header).toEqual([
      "customer",
      "email",
      "firstCommentAt",
      "post",
    ])
    expect(CHANNEL_POST_EXPORT_KINDS.rows.header).toHaveLength(13)
  })

  test("the comment-kind guard follows the shared list: every comment kind, never rows or junk", () => {
    expect(
      channelPostCommentExportKinds.every(isChannelPostCommentExportKind),
    ).toBe(true)
    expect(isChannelPostCommentExportKind("rows")).toBe(false)
    expect(isChannelPostCommentExportKind("other")).toBe(false)
    expect(isChannelPostCommentExportKind(undefined)).toBe(false)
  })

  test("only the contact-data kinds need the email-and-phone permission", () => {
    expect(
      channelPostExportKinds.filter((kind) => !mayExportKind(kind, false)),
    ).toEqual(["phones", "emails"])
    expect(
      channelPostExportKinds.every((kind) => mayExportKind(kind, true)),
    ).toBe(true)
  })
})

describe("channel row builders", () => {
  test("comments: one row per comment in the stored column order", () => {
    const entry = rowBuilder("comments")(
      comment({ hidden: true, text: "call 0901234567" }),
      context,
    )

    expect(entry).toMatchObject({
      key: null,
      row: [
        "2026-11-22T10:00:00.000Z",
        "Flash sale",
        "An",
        "0901234567",
        "call 0901234567",
        "true",
      ],
    })
  })

  test("comments: without the permission the text is masked and the phone column blank", () => {
    const entry = rowBuilder("comments")(comment({ text: "call 0901234567" }), {
      ...context,
      canViewEmailAndPhone: false,
    })

    expect(entry?.row[3]).toBe("")
    expect(String(entry?.row[4])).not.toContain("0901234567")
  })

  test("comments: unknown time, name and hidden flag degrade to blanks", () => {
    const entry = rowBuilder("comments")(
      comment({
        author: { id: "a9", name: null },
        createdAt: null,
        hidden: null,
      }),
      context,
    )

    expect(entry?.row[0]).toBe("")
    expect(entry?.row[2]).toBe("a9")
    expect(entry?.row[5]).toBe("")
  })

  test.each([
    [true, "true"],
    [false, "false"],
    [null, ""],
  ] as const)("comments: hidden %s is written as %j", (hidden, cell) => {
    expect(rowBuilder("comments")(comment({ hidden }), context)?.row[5]).toBe(
      cell,
    )
  })

  test("emails: lower-cases the first address in the text and keys on it", () => {
    const entry = rowBuilder("emails")(
      comment({ text: "write Binh@Shop.VN or b@x.io" }),
      context,
    )

    expect(entry).toMatchObject({
      key: "binh@shop.vn",
      row: ["An", "binh@shop.vn", "2026-11-22T10:00:00.000Z", "Flash sale"],
    })
  })

  test("emails: a comment without an address, or from the page itself, adds nothing", () => {
    expect(rowBuilder("emails")(comment(), context)).toBeNull()
    expect(
      rowBuilder("emails")(
        comment({ fromOwner: true, text: "mail shop@x.io" }),
        context,
      ),
    ).toBeNull()
  })

  test("emails: an unknown owner flag still counts as a customer", () => {
    expect(
      rowBuilder("emails")(
        comment({ fromOwner: null, text: "a@x.io" }),
        context,
      ),
    ).not.toBeNull()
  })

  test("phones: the number written in the text, skipping the page's own replies", () => {
    expect(
      rowBuilder("phones")(
        comment({ text: "my number 0912 345 678 ok" }),
        context,
      ),
    ).toMatchObject({ key: "0912 345 678" })
    expect(
      rowBuilder("phones")(
        comment({ fromOwner: true, text: "call 0912345678" }),
        context,
      ),
    ).toBeNull()
    expect(rowBuilder("phones")(comment(), context)).toBeNull()
  })
})

describe("keepEarliestRow", () => {
  const entry = (
    key: string,
    at: string | null,
  ): ExportRow & { key: string } => ({
    at: at ? new Date(at) : null,
    key,
    row: [key, at],
  })

  test("keeps the row of the earliest comment per key", () => {
    const rows = new Map<string, ExportRow>()

    keepEarliestRow(rows, entry("a", "2026-11-22T12:00:00.000Z"))
    keepEarliestRow(rows, entry("a", "2026-11-22T09:00:00.000Z"))
    keepEarliestRow(rows, entry("a", "2026-11-22T11:00:00.000Z"))

    expect(rows.get("a")?.row[1]).toBe("2026-11-22T09:00:00.000Z")
  })

  test("a comment with no time never replaces one that has a time", () => {
    const rows = new Map<string, ExportRow>()
    keepEarliestRow(rows, entry("a", "2026-11-22T09:00:00.000Z"))
    keepEarliestRow(rows, entry("a", null))
    expect(rows.get("a")?.row[1]).toBe("2026-11-22T09:00:00.000Z")

    keepEarliestRow(rows, entry("b", null))
    keepEarliestRow(rows, entry("b", "2026-11-22T09:00:00.000Z"))
    expect(rows.get("b")?.row[1]).toBe("2026-11-22T09:00:00.000Z")
  })
})

describe("export options", () => {
  test("the default columns of each kind are its header since before options existed", async () => {
    const { DEFAULT_EXPORT_COLUMNS } = await import(
      "../src/channel-post/export-columns"
    )
    expect(DEFAULT_EXPORT_COLUMNS.comments).toEqual(
      CHANNEL_POST_EXPORT_KINDS.comments.header,
    )
    expect(DEFAULT_EXPORT_COLUMNS.phones).toEqual(
      CHANNEL_POST_EXPORT_KINDS.phones.header,
    )
    expect(DEFAULT_EXPORT_COLUMNS.emails).toEqual(
      CHANNEL_POST_EXPORT_KINDS.emails.header,
    )
  })

  test("every default column is offered for its kind and both sources", async () => {
    const { DEFAULT_EXPORT_COLUMNS, isColumnSupported } = await import(
      "../src/channel-post/export-columns"
    )
    for (const kind of channelPostCommentExportKinds) {
      for (const column of DEFAULT_EXPORT_COLUMNS[kind]) {
        expect(isColumnSupported(column, kind, "stored")).toBe(true)
        expect(isColumnSupported(column, kind, "channel")).toBe(true)
      }
    }
  })

  test("tags, links and assignees are stored-only; every other column reads from the channel", async () => {
    const { channelPostExportColumns, isColumnSupported } = await import(
      "../src/channel-post/export-columns"
    )
    const storedOnly = ["tags", "conversationLink", "assignee"]
    for (const column of channelPostExportColumns) {
      const kind = column === "firstCommentAt" ? "phones" : "comments"
      expect(isColumnSupported(column, kind, "channel")).toBe(
        !storedOnly.includes(column),
      )
    }
  })

  test("no options resolve to the defaults and the unchanged path", async () => {
    const { resolveExportOptions } = await import(
      "../src/channel-post/export-options"
    )
    expect(
      resolveExportOptions({ kind: "phones", source: "channel" }),
    ).toMatchObject({
      columns: ["customer", "phone", "firstCommentAt", "post"],
      dedupe: "kindDefault",
      headerStyle: "keys",
      isDefault: true,
      locale: null,
      selectsColumns: false,
      tagIds: [],
    })
  })

  test("labels without a locale fall back to en; the picked columns are kept in order", async () => {
    const { resolveExportOptions } = await import(
      "../src/channel-post/export-options"
    )
    expect(
      resolveExportOptions({
        kind: "comments",
        options: { columns: ["text", "post"], headerStyle: "labels" },
        source: "stored",
      }),
    ).toMatchObject({
      columns: ["text", "post"],
      isDefault: false,
      locale: "en",
    })
  })

  test("only the picked protected columns need the permission", async () => {
    const { assertMayExportColumns, resolveExportOptions } = await import(
      "../src/channel-post/export-options"
    )
    const defaults = resolveExportOptions({
      kind: "comments",
      source: "stored",
    })
    const protectedPick = resolveExportOptions({
      kind: "comments",
      options: { columns: ["email"] },
      source: "stored",
    })
    expect(() => assertMayExportColumns(defaults, false)).not.toThrow()
    expect(() => assertMayExportColumns(protectedPick, false)).toThrow()
    expect(() => assertMayExportColumns(protectedPick, true)).not.toThrow()
  })

  test("the selection digest ignores the order of posts and tags, not of columns", async () => {
    const { exportSelectionDigest, resolveExportOptions } = await import(
      "../src/channel-post/export-options"
    )
    const digest = (
      columns: ("post" | "customer")[],
      tagIds: string[],
      postIds: string[],
    ) =>
      exportSelectionDigest({
        containsContactData: false,
        options: resolveExportOptions({
          kind: "comments",
          options: { columns, tagIds },
          source: "stored",
        }),
        postIds,
        source: "stored",
      })
    const base = await digest(["post", "customer"], ["1", "2"], ["a", "b"])

    expect(
      await digest(["post", "customer"], ["2", "1", "1"], ["b", "a", "a"]),
    ).toBe(base)
    expect(await digest(["customer", "post"], ["1", "2"], ["a", "b"])).not.toBe(
      base,
    )
  })

  test("a job payload that does not fit its kind throws instead of writing a wrong file", async () => {
    const { resolveChannelExportJobPlan } = await import(
      "../src/channel-post/export-options"
    )
    expect(resolveChannelExportJobPlan({ kind: "comments" }).headerRow).toEqual(
      CHANNEL_POST_EXPORT_KINDS.comments.header,
    )
    expect(() =>
      resolveChannelExportJobPlan({
        kind: "comments",
        options: { columns: ["tags"], dedupe: "kindDefault" },
      }),
    ).toThrow()
    expect(() =>
      resolveChannelExportJobPlan({
        kind: "comments",
        options: { columns: ["post"], dedupe: "byValue" },
      }),
    ).toThrow()
  })

  test("a channel phones row carries the picked columns, deduped by value or not at all", () => {
    const row = createChannelRowBuilder(
      "phones",
      ["phone", "customer"],
      "byValue",
    )(comment({ text: "call 0901234567" }) as never, context)
    expect(row).toMatchObject({ key: "0901234567", row: ["0901234567", "An"] })
    expect(
      createChannelRowBuilder(
        "phones",
        ["phone"],
        "none",
      )(comment({ text: "call 0901234567" }) as never, context)?.key,
    ).toBeNull()
  })
})
