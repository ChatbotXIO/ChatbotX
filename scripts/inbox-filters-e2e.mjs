#!/usr/bin/env node
/**
 * End-to-end regression run of the inbox conversation list through the public
 * API only (no database access), so it works against any environment. Steps are
 * an ordered list: later delivery phases append theirs to STEPS.
 *
 * Required env (a missing one exits 2; a credential that fails its probe
 * aborts the run before any data is created):
 *   CHATBOTX_API_URL          e.g. https://localhost:3123/api
 *   INBOX_E2E_TOKEN           full workspace token (not read_only) whose scopes are
 *                             unrestricted or include `inbox` and `contacts`
 *   INBOX_E2E_CHANNEL_TOKEN   token of a disposable API-channel inbox in that same
 *                             workspace (inbound messages: POST /v1/channels/api/messages)
 *   INBOX_E2E_MEMBER_TOKEN    mobile access token of a member of that workspace (the
 *                             request is sent with `x-workspace-id`)
 * Optional:
 *   INBOX_E2E_MEMBER_ONLY_ASSIGNED=1  the member only sees assigned contacts: asserts the
 *                                     member's list is exactly the conversation assigned to them
 *   INBOX_E2E_MEMBER_MASKED=1         the member lacks the email/phone permission: asserts masking
 *   INBOX_E2E_COMMENT_CONVERSATION_ID  a disposable comment conversation of that workspace (needs a
 *                                     provider fixture): enables the mark / unmark order steps
 *   INBOX_E2E_KEEP=1          keep the created contacts afterwards
 *   NODE_EXTRA_CA_CERTS=<path> to trust a local development certificate
 *
 * The worker must be running: inbound messages are processed by it.
 * Steps (request validation, ingest, state routes):
 *   1 request validation   malformed tags/contactFilter/status -> 422, bad cursor -> invalidCursor
 *   2 ingest               3 contacts + inbound messages through the API channel
 *   3 array forms          JSON string, `tags[0]=x` and the CLI's `tags[0]=["x"]` return the same ids;
 *                          the ignored `status` and an empty `contactFilter` change nothing
 *   4 noAdminReply         never-replied conversations are listed
 *   5 cursor walk          perPage=1 visits each created conversation once
 *   6 state routes         read/unread, follow, archive, assign move conversations between filters
 *   7 reply                a reply through the public API leaves `noAdminReply`
 *   8 member               the same list as a mobile member: scope and email/phone masking
 *   9 CLI                  `chatbotx conversations list` with repeated --tags returns the same ids
 * Steps (filters on existing data), run after step 7 on the same conversations:
 *  10 kind                kind=direct lists every API-channel conversation, kind=comment none
 *  11 reply state         replyState unreplied / readNoReply, and its 422 and cursor-order rules
 *  12 waitingLongest      order=waitingLongest walks every unreplied row once, oldest message first
 *  13 resolution          closed / open / all around an archive
 *  14 tags                tagIds all / any, excludeTagIds, untagged (a tag created for the run)
 *  15 assignees           assignedIds user / unassigned, and ids outside the workspace -> 422
 *  16 CLI                 `chatbotx conversations list` with the new repeated flags
 *  SKIPPED (reported, never passed): hasOrder / order statuses (an order needs a store with
 *  products) and postIds / excludePostIds (a comment conversation needs a provider fixture);
 *  both are covered by packages/business/__tests__/integration/inbox-list-filters-db.test.ts.
 *  Order mark: a direct conversation refuses mark-order (422 orderMarkNotSupported), the
 *  response carries orderMarkedAt and botPauseReason; with INBOX_E2E_COMMENT_CONVERSATION_ID (a
 *  disposable comment conversation) mark / unmark are idempotent and the orderMarked filter lists it;
 *  its original state is restored in cleanup. Without it the comment half is reported as skipped.
 * Steps (markers and dates), after the filters-on-existing-data steps:
 *  - markers   aiState turnedOff by a member / handling again, botPauseReason in the response, the 422
 *              combinations, comment-only filters list no direct conversation, hasPhone and hasEmail
 *              true / false (the contact's own phone and email fields, set and cleared through
 *              contacts.update) and their being ignored for a member without the email/phone
 *              permission (INBOX_E2E_MEMBER_MASKED=1)
 *  - dates     dateField created / updated around now, an empty past range, a whole-day and an empty
 *              hour window, and the 422 rules (from alone, from >= to, hours without timezone,
 *              overnight, hour > 24, invalid timezone, hours over a range longer than 92 days)
 *  SKIPPED: the comment-only filters on a real comment thread (privateReplyStatus, postLiveState,
 *  orderMarked) and "updated" through a tag change alone: both are covered by
 *  packages/business/__tests__/integration/inbox-list-marker-filters-db.test.ts.
 * Steps (source filters on the list): adIds, adProviders, websiteUrls, websiteParams and
 *  postSourceMode=privateReplyDm list none of the run's conversations (nothing they recorded names an
 *  ad, page or post), a spelling of a page URL that canonicalises the same gives the same result, an
 *  ad id nobody came from or a page never recorded is an empty list, not an error, a cursor walk
 *  over a source filter ends, and the 422 rules (adIds with adProviders, match / relation modes
 *  without values, an all match over 10 values, privateReplyDm without postIds or with excludePostIds, a bad ad id, platform,
 *  page or parameter, a source filter with kind=comment or a comment-only filter).
 *  SKIPPED: contacts that really came from an ad, a page or a post (they need an ad referral, a
 *  webchat page or a private reply from a provider fixture); covered by
 *  packages/business/__tests__/integration/inbox-list-source-filters-db.test.ts.
 * Steps (filter value listings), read-only: conversations.listWebsiteSources (both reference
 *  types, a keyset walk without repeats, a search with LIKE wildcards read literally, its 422 and
 *  invalidCursor rules) and ads.listReferralAds with its `provider` field and filter (skipped when
 *  the token has no `ads` scope). The values are whatever the workspace recorded, so an empty
 *  workspace passes with empty lists.
 * Steps (reopening and MCP):
 *  - reopen   one of the run's conversations is archived, then the same contact sends a new inbound
 *             message through the API channel (a contact-authored message, no provider needed): it is
 *             listed under resolution=open again and no longer under resolution=closed
 *  - MCP      the `conversations_list` tool, driven over stdio as JSON-RPC (the server is started with
 *             `pnpm --filter chatbotx-mcp exec tsx src/index.ts`, no extra dependency), called with
 *             `tagIds` and `assignedIds` arrays returns the same rows as the HTTP call
 * Steps (reviews): GET /v1/reviews/{id} unknown -> 404, the list's 422 and invalidCursor rules, reply with no
 *  text or image -> 422, a limit=1 cursor walk ends without repeats; with the fixture rows of
 *  `ensureReviewThreads` (names in REVIEW_FIXTURE_NAMES): kind=review, recommendation, kind=review with
 *  replyState=unreplied, reply on the "details only" review -> 409 reviewUnavailable (rootNotFound),
 *  a message without the reply target -> 422, with another inbox -> 422 reviewInboxMismatch, a
 *  WhatsApp template -> 422. Without the fixture rows the data steps are reported skipped.
 * Not here yet: provider-fixture steps.
 *
 * Every created contact is named `e2einbox<run id>`; the run deletes them, found by that
 * name, even when creation failed half way.
 */
import { execFile, spawn } from "node:child_process"
import { promisify } from "node:util"

const env = (name) => {
  const value = process.env[name]
  if (!value) {
    console.error(
      `Missing ${name}; see the header of scripts/inbox-filters-e2e.mjs`,
    )
    process.exit(2)
  }
  return value
}

const API = env("CHATBOTX_API_URL").replace(/\/$/, "")
const TOKENS = {
  admin: env("INBOX_E2E_TOKEN"),
  channel: env("INBOX_E2E_CHANNEL_TOKEN"),
  member: env("INBOX_E2E_MEMBER_TOKEN"),
}
// One word, so the conversation `keyword` filter matches it as a single token.
const RUN = `e2einbox${Date.now().toString(36)}`
const POLL_MS = 1500
const POLL_LIMIT_MS = 60_000
const CONTACT_COUNT = 3
const ROOT = new URL("..", import.meta.url).pathname
const run = promisify(execFile)

const results = []

const call = async (who, method, path, body, headers = {}) => {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${TOKENS[who]}`,
      "content-type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let json
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = text
  }
  return { status: response.status, json }
}

const check = (id, ok, detail) => {
  results.push({ id, ok })
  console.log(`${ok ? "PASS" : "FAIL"} ${id} ${detail}`)
}

const skipped = []

/** A case this environment cannot exercise: reported, counted separately, never a pass. */
const skip = (id, reason) => {
  skipped.push(id)
  console.log(`SKIP ${id} ${reason}`)
}

/** Ends the run (after cleanup) as failed: a layer that could not run is never a pass. */
class RunAbort extends Error {}

const abort = (message) => {
  throw new RunAbort(message)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const poll = async (read, done) => {
  const started = Date.now()
  for (;;) {
    const value = await read()
    if (done(value) || Date.now() - started > POLL_LIMIT_MS) {
      return value
    }
    await sleep(POLL_MS)
  }
}

const query = (pairs) => new URLSearchParams(pairs).toString()
const asList = (params) => Object.entries(params)

const list = (who, params, headers) =>
  call(
    who,
    "GET",
    `/v1/conversations?${query(asList(params))}`,
    undefined,
    headers,
  )

const listRun = (params = {}) =>
  list("admin", { keyword: RUN, perPage: "50", ...params })

const idsOf = (response) =>
  (response.json?.data ?? []).map((row) => row.id).sort()
const sameIds = (left, right) => JSON.stringify(left) === JSON.stringify(right)
const tagsJson = (...tags) => JSON.stringify(tags)

const state = {
  tagIds: [],
  workspaceId: "",
  memberId: "",
  conversations: [],
  accepted: 0,
}

/** Verifies every credential before data is created; any failure aborts the run. */
const probeCredentials = async () => {
  const token = await call("admin", "GET", "/v1/token")
  if (token.status !== 200) {
    abort(
      `INBOX_E2E_TOKEN rejected by GET /v1/token: ${token.status} ${JSON.stringify(token.json)}`,
    )
  }
  const { workspaceId, permission, scopes } = token.json
  if (permission === "read_only") {
    abort(
      "INBOX_E2E_TOKEN is read_only; the run sends replies and changes conversations",
    )
  }
  if (
    scopes !== null &&
    !(scopes.includes("inbox") && scopes.includes("contacts"))
  ) {
    abort(
      `INBOX_E2E_TOKEN scopes ${JSON.stringify(scopes)} lack inbox and contacts`,
    )
  }

  const channel = await call("channel", "GET", "/v1/channels/api/me")
  if (channel.status !== 200) {
    abort(
      `INBOX_E2E_CHANNEL_TOKEN rejected by GET /v1/channels/api/me: ${channel.status} ${JSON.stringify(channel.json)}`,
    )
  }
  if (channel.json.workspaceId !== workspaceId) {
    abort(
      `channel token belongs to workspace ${channel.json.workspaceId}, the workspace token to ${workspaceId}`,
    )
  }

  // A mobile principal may only call allowlisted routes (member-route-allowlist.ts):
  // a conversation list proves it is a member of this workspace.
  const member = await list(
    "member",
    { perPage: "1" },
    { "x-workspace-id": workspaceId },
  )
  if (member.status !== 200) {
    abort(
      `INBOX_E2E_MEMBER_TOKEN cannot list conversations of ${workspaceId}: ${member.status} ${JSON.stringify(member.json)}`,
    )
  }
  const me = await call("member", "GET", "/v1/me")
  if (me.status !== 200) {
    abort(`GET /v1/me as the member: ${me.status} ${JSON.stringify(me.json)}`)
  }
  state.workspaceId = workspaceId
  state.memberId = me.json.id
  console.log(
    `Credentials ok: workspace ${workspaceId}, channel ${channel.json.inboxName}, member ${me.json.id}`,
  )
}

const REQUEST_VALIDATION = [
  ["TAGS-MALFORMED", { tags: "[not json" }],
  ["TAGS-WRONG-SHAPE", { tags: '{"a":1}' }],
  ["CONTACT-FILTER-MALFORMED", { contactFilter: "{not json" }],
  ["STATUS-MALFORMED", { status: "[not json" }],
]

const checkRequestValidation = async () => {
  for (const [id, params] of REQUEST_VALIDATION) {
    const response = await list("admin", params)
    check(id, response.status === 422, `status ${response.status}`)
  }
  const cursor = await list("admin", { cursor: "not-a-cursor" })
  check(
    "CURSOR-MALFORMED",
    cursor.status === 400 && cursor.json?.code === "invalidCursor",
    `status ${cursor.status} code ${cursor.json?.code}`,
  )
}

const sendInbound = (index) =>
  call("channel", "POST", "/v1/channels/api/messages", {
    contact: {
      sourceId: `${RUN}-${index}`,
      firstName: RUN,
      lastName: `n${index}`,
      email: `${RUN}-${index}@example.com`,
    },
    message: { sourceId: `${RUN}-msg-${index}`, text: `hello ${RUN} ${index}` },
  })

const ingest = async () => {
  for (let index = 0; index < CONTACT_COUNT; index++) {
    const sent = await sendInbound(index)
    if (sent.status !== 202) {
      abort(
        `inbound message ${index}: ${sent.status} ${JSON.stringify(sent.json)}`,
      )
    }
    state.accepted += 1
  }
  const found = await poll(
    listRun,
    (response) => idsOf(response).length >= CONTACT_COUNT,
  )
  state.conversations = found.json?.data ?? []
  const ok = state.conversations.length === CONTACT_COUNT
  check(
    "INGEST",
    ok,
    `${state.conversations.length}/${CONTACT_COUNT} conversations (the worker must be running)`,
  )
  if (!ok) {
    abort("ingest incomplete; later steps need the created conversations")
  }
}

/** The list a client gets for the same tags in each accepted query form. */
const checkArrayForms = async () => {
  const [first] = state.conversations
  const expected = idsOf(await listRun({ tags: tagsJson("noAdminReply") }))
  const bracket = idsOf(await listRun({ "tags[0]": "noAdminReply" }))
  const cliForm = idsOf(await listRun({ "tags[0]": tagsJson("noAdminReply") }))
  check(
    "TAGS-JSON-STRING",
    expected.includes(first.id),
    `${expected.length} ids`,
  )
  check(
    "TAGS-BRACKET-FORM",
    sameIds(bracket, expected),
    `${bracket.length} ids vs ${expected.length}`,
  )
  check(
    "TAGS-CLI-FORM",
    sameIds(cliForm, expected),
    `${cliForm.length} ids vs ${expected.length}`,
  )

  const everything = idsOf(await listRun())
  const ignored = idsOf(
    await listRun({
      status: tagsJson("archived"),
      contactFilter: JSON.stringify({ operator: "and", conditions: [] }),
    }),
  )
  check(
    "STATUS-AND-EMPTY-FILTER-IGNORED",
    sameIds(ignored, everything),
    `${ignored.length} ids vs ${everything.length}`,
  )
}

const checkNeverRepliedFilter = async () => {
  const listed = idsOf(await listRun({ tags: tagsJson("noAdminReply") }))
  const created = state.conversations.map((row) => row.id).sort()
  check(
    "NO-ADMIN-REPLY-NEVER-REPLIED",
    sameIds(listed, created),
    `${listed.length}/${created.length} never-replied conversations listed`,
  )
}

const checkCursorWalk = async () => {
  const visited = []
  let cursor
  for (let page = 0; page < CONTACT_COUNT + 2; page++) {
    const response = await listRun({ perPage: "1", ...(cursor && { cursor }) })
    visited.push(...idsOf(response))
    cursor = response.json?.nextCursor
    if (!cursor) {
      break
    }
  }
  const expected = state.conversations.map((row) => row.id).sort()
  check(
    "CURSOR-WALK",
    sameIds([...visited].sort(), expected),
    `visited ${visited.length}, unique ${new Set(visited).size}, expected ${expected.length}`,
  )
}

const act = (conversation, action, body) =>
  call("admin", "POST", `/v1/conversations/${conversation.id}/${action}`, body)

const inFilter = async (conversation, params) =>
  idsOf(await listRun(params)).includes(conversation.id)

/** Each change moves the conversation in and out of its filter; everything is restored. */
const checkStateRoutes = async () => {
  const [, target, archivable] = state.conversations
  const memberRef = `u_${state.memberId}`

  check(
    "UNREAD-INITIAL",
    await inFilter(target, { tags: tagsJson("unread") }),
    "new inbound conversation is unread",
  )
  await act(target, "read")
  check(
    "READ-LEAVES-UNREAD",
    !(await inFilter(target, { tags: tagsJson("unread") })),
    "after read",
  )
  await act(target, "unread")
  check(
    "UNREAD-AGAIN",
    await inFilter(target, { tags: tagsJson("unread") }),
    "after mark unread",
  )

  await act(target, "follow")
  check(
    "FOLLOW-ENTERS-FOLLOW-UP",
    await inFilter(target, { tags: tagsJson("followUp") }),
    "after follow",
  )
  await act(target, "unfollow")
  check(
    "UNFOLLOW-LEAVES-FOLLOW-UP",
    !(await inFilter(target, { tags: tagsJson("followUp") })),
    "after unfollow",
  )

  await act(archivable, "archive")
  check(
    "ARCHIVE-ENTERS-ARCHIVED",
    await inFilter(archivable, { tags: tagsJson("archived") }),
    "after archive",
  )
  await act(archivable, "unarchive")
  check(
    "UNARCHIVE-LEAVES-ARCHIVED",
    !(await inFilter(archivable, { tags: tagsJson("archived") })),
    "after unarchive",
  )

  await act(target, "assign", { assignedId: memberRef })
  const assigned = idsOf(await listRun({ assignedId: memberRef }))
  check(
    "ASSIGN-FILTER",
    sameIds(assigned, [target.id]),
    `assigned to the member: ${assigned.length} ids`,
  )
}

const checkReplyLeavesFilter = async () => {
  const [conversation] = state.conversations
  const reply = await call(
    "admin",
    "POST",
    `/v1/contacts/id:${conversation.contactId}/messages`,
    { text: `reply ${RUN}` },
  )
  const remaining = await poll(
    () => listRun({ tags: tagsJson("noAdminReply") }),
    (response) => !idsOf(response).includes(conversation.id),
  )
  const stillListed = idsOf(remaining).includes(conversation.id)
  check(
    "NO-ADMIN-REPLY-AFTER-REPLY",
    reply.status === 204 && !stillListed,
    `reply ${reply.status}, still listed ${stillListed}`,
  )
}

const checkMember = async () => {
  const asMember = { "x-workspace-id": state.workspaceId }
  const [, assignedToMember] = state.conversations
  const adminRows = new Map(
    (await listRun()).json.data.map((row) => [row.id, row]),
  )
  const response = await list(
    "member",
    { keyword: RUN, perPage: "50" },
    asMember,
  )
  const memberRows = response.json?.data ?? []
  const sentEmails = new Set(
    state.conversations.map((_, index) => `${RUN}-${index}@example.com`),
  )
  const adminSawSentEmails = [...adminRows.values()].every((row) =>
    sentEmails.has(row.contact?.email),
  )
  check(
    "MEMBER-BASELINE-EMAIL",
    adminSawSentEmails,
    "the admin list returns the email sent at ingest, so masking can be told from absence",
  )
  const memberIds = idsOf(response)
  const known = memberIds.every((id) => adminRows.has(id))
  check(
    "MEMBER-LIST",
    response.status === 200 && known,
    `status ${response.status}, ${memberIds.length} rows, all created by this run: ${known}`,
  )
  check(
    "MEMBER-SEES-ASSIGNED",
    memberIds.includes(assignedToMember.id),
    "the conversation assigned to the member is listed",
  )
  if (process.env.INBOX_E2E_MEMBER_ONLY_ASSIGNED === "1") {
    check(
      "MEMBER-SCOPE",
      sameIds(memberIds, [assignedToMember.id]),
      `${memberIds.length} rows, expected only the assigned one`,
    )
  }
  const leaked = memberRows.filter((row) => {
    const email = row.contact?.email
    return email && email !== adminRows.get(row.id)?.contact?.email
  })
  const masked = memberRows.every((row) => row.contact?.email == null)
  check(
    "MEMBER-EMAIL",
    leaked.length === 0 &&
      (process.env.INBOX_E2E_MEMBER_MASKED !== "1" || masked),
    `rows with a different email ${leaked.length}, all masked ${masked}`,
  )
}

const checkCli = async () => {
  const expected = idsOf(
    await listRun({ tags: tagsJson("noAdminReply", "unread") }),
  )
  const { stdout } = await run(
    "pnpm",
    [
      "--filter",
      "chatbotx",
      "dev:cli",
      "conversations",
      "list",
      "--keyword",
      RUN,
      "--tags",
      "noAdminReply",
      "--tags",
      "unread",
      "--perPage",
      "50",
    ],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        CHATBOTX_API_KEY: TOKENS.admin,
        CHATBOTX_API_URL: API,
      },
    },
  )
  const output = JSON.parse(stdout.slice(stdout.indexOf("{")))
  const ids = (output.data ?? []).map((row) => row.id).sort()
  check(
    "CLI-REPEATED-TAGS",
    expected.length > 0 && Array.isArray(output.data) && sameIds(ids, expected),
    `${ids.length} ids vs ${expected.length}`,
  )
}

/** Rows of the run's conversations, oldest customer message first as the API reports it. */
const rowsOf = (response) => response.json?.data ?? []

/** Walks the whole list `perPage` rows at a time and returns the ids in the order they came. */
const walk = async (params) => {
  const visited = []
  let cursor
  for (let page = 0; page < CONTACT_COUNT + 3; page++) {
    const response = await listRun({
      perPage: "1",
      ...params,
      ...(cursor && { cursor }),
    })
    visited.push(...rowsOf(response).map((row) => row.id))
    cursor = response.json?.nextCursor
    if (!cursor) {
      break
    }
  }
  return visited
}

const checkKind = async () => {
  const all = state.conversations.map((row) => row.id).sort()
  const direct = idsOf(await listRun({ kind: "direct" }))
  const comment = idsOf(await listRun({ kind: "comment" }))
  check(
    "KIND-DIRECT",
    sameIds(direct, all),
    `${direct.length}/${all.length} API-channel conversations are direct`,
  )
  check("KIND-COMMENT-EMPTY", comment.length === 0, `${comment.length} ids`)
  const unknown = await list("admin", { kind: "review" })
  check(
    "KIND-REVIEW-REJECTED",
    unknown.status === 422,
    `status ${unknown.status}`,
  )
}

const checkReplyState = async () => {
  const [replied, assignedToMember, plain] = state.conversations
  const unreplied = idsOf(await listRun({ replyState: "unreplied" }))
  check(
    "REPLY-STATE-UNREPLIED",
    sameIds(unreplied, [assignedToMember.id, plain.id].sort()),
    `${unreplied.length} unreplied, the replied one (${replied.id}) is absent: ${!unreplied.includes(replied.id)}`,
  )
  const legacy = idsOf(await listRun({ tags: tagsJson("noAdminReply") }))
  check(
    "REPLY-STATE-EQUALS-NO-ADMIN-REPLY",
    sameIds(legacy, unreplied),
    `${legacy.length} vs ${unreplied.length}`,
  )

  await act(plain, "read")
  const readNoReply = idsOf(await listRun({ replyState: "readNoReply" }))
  check(
    "REPLY-STATE-READ-NO-REPLY",
    readNoReply.includes(plain.id) && !readNoReply.includes(replied.id),
    `${readNoReply.length} ids after reading one`,
  )
  await act(plain, "unread")

  const needsState = await list("admin", { order: "waitingLongest" })
  check(
    "ORDER-NEEDS-REPLY-STATE",
    needsState.status === 422,
    `status ${needsState.status}`,
  )
}

const checkWaitingLongest = async () => {
  const params = { replyState: "unreplied", order: "waitingLongest" }
  const expected = idsOf(await listRun({ replyState: "unreplied" }))
  const visited = await walk(params)
  check(
    "WAITING-LONGEST-WALK",
    sameIds([...visited].sort(), expected) &&
      new Set(visited).size === visited.length,
    `visited ${visited.length}, unique ${new Set(visited).size}, expected ${expected.length}`,
  )
  const times = rowsOf(await listRun(params)).map((row) =>
    Date.parse(row.contactRepliedAt),
  )
  check(
    "WAITING-LONGEST-OLDEST-FIRST",
    times.every((time, index) => index === 0 || times[index - 1] <= time),
    `contactRepliedAt ascending: ${times.join(", ")}`,
  )

  const first = await listRun({ perPage: "1" })
  const foreign = await listRun({
    ...params,
    perPage: "1",
    cursor: first.json?.nextCursor ?? "",
  })
  check(
    "CURSOR-OF-OTHER-ORDER-REJECTED",
    first.json?.nextCursor
      ? foreign.status === 400 && foreign.json?.code === "invalidCursor"
      : false,
    `status ${foreign.status} code ${foreign.json?.code}`,
  )
}

const checkResolution = async () => {
  const [, , archivable] = state.conversations
  await act(archivable, "archive")
  const closed = idsOf(await listRun({ resolution: "closed" }))
  const open = idsOf(await listRun({ resolution: "open" }))
  const all = idsOf(await listRun({ resolution: "all" }))
  check(
    "RESOLUTION-CLOSED",
    sameIds(closed, [archivable.id]),
    `${closed.length} ids`,
  )
  check(
    "RESOLUTION-OPEN",
    !open.includes(archivable.id) && open.length === CONTACT_COUNT - 1,
    `${open.length} ids`,
  )
  check("RESOLUTION-ALL", all.length === CONTACT_COUNT, `${all.length} ids`)
  const conflict = await list("admin", {
    resolution: "open",
    tags: tagsJson("archived"),
  })
  check(
    "RESOLUTION-VS-ARCHIVED-TAG-REJECTED",
    conflict.status === 422,
    `status ${conflict.status}`,
  )
  await act(archivable, "unarchive")
}

/** A new customer message on an archived conversation reopens it (contact-authored, through the API channel). */
const checkReopenOnNewMessage = async () => {
  const [, , archivable] = state.conversations
  const index = state.conversations.indexOf(archivable)
  await act(archivable, "archive")
  const archived = idsOf(await listRun({ resolution: "closed" }))
  if (!archived.includes(archivable.id)) {
    check("REOPEN-ARCHIVED", false, "the conversation did not archive")
    return
  }
  const sent = await call("channel", "POST", "/v1/channels/api/messages", {
    contact: {
      sourceId: `${RUN}-${index}`,
      firstName: RUN,
      lastName: `n${index}`,
      email: `${RUN}-${index}@example.com`,
    },
    message: {
      sourceId: `${RUN}-reopen-${index}`,
      text: `reopen ${RUN} ${index}`,
    },
  })
  check("REOPEN-INBOUND-ACCEPTED", sent.status === 202, `status ${sent.status}`)
  const open = await poll(
    () => listRun({ resolution: "open" }),
    (response) => idsOf(response).includes(archivable.id),
  )
  const closed = idsOf(await listRun({ resolution: "closed" }))
  check(
    "REOPEN-ON-NEW-MESSAGE",
    idsOf(open).includes(archivable.id) && !closed.includes(archivable.id),
    `open ${idsOf(open).includes(archivable.id)}, closed ${closed.includes(archivable.id)}`,
  )
  if (closed.includes(archivable.id)) {
    await act(archivable, "unarchive")
  }
}

const MCP_TIMEOUT_MS = 90_000

/** Calls one tool of the MCP server over stdio (newline-delimited JSON-RPC) and returns its parsed text result. */
const callMcpTool = (name, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(
      "pnpm",
      ["--filter", "chatbotx-mcp", "exec", "tsx", "src/index.ts"],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          CHATBOTX_MCP_TRANSPORT: "stdio",
          CHATBOTX_API_KEY: TOKENS.admin,
          CHATBOTX_API_URL: API,
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    )
    const send = (message) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
    const finish = (settle, value) => {
      clearTimeout(timer)
      child.kill()
      settle(value)
    }
    const timer = setTimeout(
      () => finish(reject, new Error(`MCP ${name} timed out`)),
      MCP_TIMEOUT_MS,
    )
    let buffer = ""
    child.stdout.on("data", (chunk) => {
      buffer += chunk
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      for (const line of lines.filter(Boolean)) {
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        if (message.id === 1) {
          send({ method: "notifications/initialized" })
          send({
            id: 2,
            method: "tools/call",
            params: { name, arguments: args },
          })
        } else if (message.id === 2) {
          const text = message.result?.content?.[0]?.text
          try {
            finish(resolve, {
              isError: message.result?.isError,
              json: JSON.parse(text),
            })
          } catch {
            finish(reject, new Error(`MCP ${name}: ${JSON.stringify(message)}`))
          }
        }
      }
    })
    child.on("error", (error) => finish(reject, error))
    send({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "inbox-filters-e2e", version: "0" },
      },
    })
  })

/** `conversations_list` with real array params returns the HTTP call's rows (run after the tag and assignee steps). */
const checkMcpArrays = async () => {
  const [tagA, tagB] = state.tagIds
  const memberRef = `u_${state.memberId}`
  const cases = [
    ["MCP-TAG-IDS", { tagIds: [tagA, tagB] }, true],
    ["MCP-ASSIGNED-IDS", { assignedIds: [memberRef] }, true],
    [
      "MCP-TAG-IDS-AND-ASSIGNED-IDS",
      { tagIds: [tagA], assignedIds: [memberRef] },
      false,
    ],
  ]
  for (const [id, arrays, mustFindRows] of cases) {
    const expected = idsOf(
      await listRun(
        Object.assign(
          {},
          ...Object.entries(arrays).map(([key, values]) =>
            bracketArray(key, values),
          ),
        ),
      ),
    )
    const tool = await callMcpTool("conversations_list", {
      keyword: RUN,
      perPage: 50,
      ...arrays,
    })
    const ids = (tool.json?.data ?? []).map((row) => row.id).sort()
    check(
      id,
      !tool.isError &&
        sameIds(ids, expected) &&
        (!mustFindRows || ids.length > 0),
      `${ids.length} ids vs ${expected.length}`,
    )
  }
}

const createTag = async (suffix) => {
  const created = await call("admin", "POST", "/v1/tags", {
    name: `${RUN}-${suffix}`,
  })
  if (created.status !== 201) {
    abort(`tag ${suffix}: ${created.status} ${JSON.stringify(created.json)}`)
  }
  state.tagIds.push(created.json.id)
  return created.json.id
}

const attachTags = (conversation, tagIds) =>
  call("admin", "POST", `/v1/contacts/id:${conversation.contactId}/tags`, {
    tagIds,
  })

const bracketArray = (key, ids) =>
  Object.fromEntries(ids.map((id, index) => [`${key}[${index}]`, id]))

const checkTags = async () => {
  const [first, second, third] = state.conversations
  const [a, b] = [await createTag("a"), await createTag("b")]
  await attachTags(first, [a, b])
  await attachTags(second, [a])
  const ids = async (params) => idsOf(await listRun(params))

  check(
    "TAGS-ALL",
    sameIds(await ids(bracketArray("tagIds", [a, b])), [first.id]),
    "tagIds a+b",
  )
  check(
    "TAGS-ANY",
    sameIds(
      await ids({ ...bracketArray("tagIds", [a, b]), tagMatch: "any" }),
      [first.id, second.id].sort(),
    ),
    "tagIds a+b, tagMatch=any",
  )
  check(
    "TAGS-DUPLICATE-IDS-IGNORED",
    sameIds(await ids(bracketArray("tagIds", [a, a, b])), [first.id]),
    "tagIds a+a+b counts distinct tags",
  )
  check(
    "TAGS-EXCLUDE",
    sameIds(await ids(bracketArray("excludeTagIds", [a])), [third.id]),
    "excludeTagIds a",
  )
  check(
    "TAGS-UNTAGGED",
    sameIds(await ids({ untagged: "true" }), [third.id]),
    "untagged",
  )
  const overlap = await list("admin", {
    ...bracketArray("tagIds", [a]),
    ...bracketArray("excludeTagIds", [a]),
  })
  check(
    "TAGS-OVERLAP-REJECTED",
    overlap.status === 422,
    `status ${overlap.status}`,
  )
  const unknown = await list("admin", bracketArray("tagIds", ["1"]))
  check(
    "TAGS-UNKNOWN-ID-REJECTED",
    unknown.status === 422,
    `status ${unknown.status}`,
  )
}

const checkAssignees = async () => {
  const [, assignedToMember, plain] = state.conversations
  const memberRef = `u_${state.memberId}`
  await act(assignedToMember, "assign", { assignedId: memberRef })
  const ids = async (params) => idsOf(await listRun(params))
  check(
    "ASSIGNED-IDS-USER",
    sameIds(await ids(bracketArray("assignedIds", [memberRef])), [
      assignedToMember.id,
    ]),
    memberRef,
  )
  const unassigned = await ids(bracketArray("assignedIds", ["unassigned"]))
  check(
    "ASSIGNED-IDS-UNASSIGNED",
    !unassigned.includes(assignedToMember.id) && unassigned.includes(plain.id),
    `${unassigned.length} ids`,
  )
  const both = await list("admin", {
    assignedId: memberRef,
    "assignedIds[0]": memberRef,
  })
  check(
    "ASSIGNED-ID-WITH-ASSIGNED-IDS-REJECTED",
    both.status === 422,
    `status ${both.status}`,
  )
  const foreign = await list("admin", bracketArray("assignedIds", ["u_1"]))
  check(
    "ASSIGNED-IDS-UNKNOWN-REJECTED",
    foreign.status === 422,
    `status ${foreign.status}`,
  )
  skip(
    "HAS-ORDER",
    "an order needs a store with products; covered by the DB integration test",
  )
  skip(
    "POST-IDS",
    "a comment conversation needs a provider fixture; covered by the DB integration test",
  )
}

/** The comment conversation's order-mark state before the run; set once the fixture was read. */
let orderMarkRestore = null

/** Puts a comment fixture back to the order-mark state it had before the run. */
const restoreOrderMark = async () => {
  if (!orderMarkRestore) {
    return
  }
  const { id, wasMarked } = orderMarkRestore
  const response = await call(
    "admin",
    "POST",
    `/v1/conversations/${id}/${wasMarked ? "mark-order" : "unmark-order"}`,
  )
  if (response.status >= 300) {
    console.error(
      `CLEANUP order mark of ${id} not restored: ${response.status}`,
    )
    results.push({ id: "CLEANUP-ORDER-MARK", ok: false })
  }
}

const SOURCE_UNKNOWN_FILTERS = [
  ["SOURCE-AD-ID", { "adIds[0]": "999999999999999" }],
  [
    "SOURCE-AD-ID-ORIGIN",
    { "adIds[0]": "999999999999999", adRelation: "origin" },
  ],
  [
    "SOURCE-AD-ALL",
    {
      "adIds[0]": "999999999999998",
      "adIds[1]": "999999999999999",
      adMatch: "all",
    },
  ],
  [
    "SOURCE-AD-PROVIDER",
    { "adProviders[0]": "meta", "adProviders[1]": "google" },
  ],
  [
    "SOURCE-WEBSITE-URL",
    { "websiteUrls[0]": "https://e2e-never-recorded.example.test/page" },
  ],
  [
    "SOURCE-WEBSITE-PARAM",
    { "websiteParams[0]": "utm_campaign=e2e-never-recorded" },
  ],
  [
    "SOURCE-WEBSITE-ALL",
    {
      "websiteUrls[0]": "https://e2e-never-recorded.example.test/page",
      "websiteParams[0]": "utm_campaign=e2e-never-recorded",
      websiteMatch: "all",
    },
  ],
]

const SOURCE_REJECTED = [
  [
    "SOURCE-AD-IDS-WITH-PROVIDERS",
    { "adIds[0]": "7", "adProviders[0]": "meta" },
  ],
  ["SOURCE-AD-MATCH-WITHOUT-VALUES", { adMatch: "all" }],
  ["SOURCE-AD-RELATION-WITHOUT-VALUES", { adRelation: "origin" }],
  ["SOURCE-WEBSITE-MATCH-WITHOUT-VALUES", { websiteMatch: "all" }],
  ["SOURCE-WEBSITE-RELATION-WITHOUT-VALUES", { websiteRelation: "origin" }],
  ["SOURCE-PRIVATE-REPLY-WITHOUT-POSTS", { postSourceMode: "privateReplyDm" }],
  [
    "SOURCE-PRIVATE-REPLY-WITH-EXCLUDE",
    {
      postSourceMode: "privateReplyDm",
      "postIds[0]": "5",
      "excludePostIds[0]": "6",
    },
  ],
  [
    "SOURCE-AD-MATCH-ALL-OVER-10-VALUES",
    {
      adMatch: "all",
      ...Object.fromEntries(
        Array.from({ length: 11 }, (_, i) => [`adIds[${i}]`, String(i + 1)]),
      ),
    },
  ],
  ["SOURCE-AD-ID-NOT-A-NUMBER", { "adIds[0]": "not-an-ad" }],
  ["SOURCE-AD-PROVIDER-UNKNOWN", { "adProviders[0]": "tiktok" }],
  [
    "SOURCE-WEBSITE-URL-NOT-A-PAGE",
    { "websiteUrls[0]": "ftp://example.test/page" },
  ],
  ["SOURCE-WEBSITE-PARAM-NOT-ALLOWED", { "websiteParams[0]": "gclid=abc" }],
  ["SOURCE-WITH-KIND-COMMENT", { "adIds[0]": "7", kind: "comment" }],
  ["SOURCE-WITH-COMMENT-ONLY-FILTER", { "adIds[0]": "7", orderMarked: "true" }],
]

const checkSourceFilters = async () => {
  for (const [id, params] of SOURCE_UNKNOWN_FILTERS) {
    const response = await listRun(params)
    check(
      `${id}-LISTS-NONE-OF-THE-RUN`,
      response.status === 200 && idsOf(response).length === 0,
      `status ${response.status}, ${idsOf(response).length} ids`,
    )
  }

  // Two spellings of one page are one canonical value, so they answer alike.
  const spellings = await Promise.all(
    [
      "https://E2E-never-recorded.example.test:443/page?utm_source=x#top",
      "https://e2e-never-recorded.example.test/page",
    ].map((url) => listRun({ "websiteUrls[0]": url })),
  )
  check(
    "SOURCE-WEBSITE-URL-SPELLINGS-ANSWER-ALIKE",
    spellings.every((response) => response.status === 200) &&
      sameIds(idsOf(spellings[0]), idsOf(spellings[1])),
    spellings.map((response) => response.status).join(","),
  )

  // A source filter pages like any other: the walk ends and visits nothing twice.
  let cursor
  let visited = 0
  for (let page = 0; page < 3; page++) {
    const response = await listRun({
      "adIds[0]": "999999999999999",
      perPage: "1",
      ...(cursor ? { cursor } : {}),
    })
    visited += (response.json?.data ?? []).length
    cursor = response.json?.nextCursor
    if (!cursor) {
      break
    }
  }
  check(
    "SOURCE-CURSOR-WALK-ENDS",
    !cursor && visited === 0,
    `visited ${visited}`,
  )

  // A source filter and the other filters are AND-ed: still none, whatever else is asked.
  const combined = await listRun({
    "adProviders[0]": "meta",
    kind: "direct",
    resolution: "all",
    replyState: "unreplied",
  })
  check(
    "SOURCE-COMBINED-WITH-OTHER-FILTERS",
    combined.status === 200 && idsOf(combined).length === 0,
    `status ${combined.status}, ${idsOf(combined).length} ids`,
  )

  for (const [id, params] of SOURCE_REJECTED) {
    const response = await listRun(params)
    check(
      `${id}-REJECTED`,
      response.status === 422,
      `status ${response.status}`,
    )
  }

  skip(
    "SOURCE-REAL-ATTRIBUTION",
    "contacts that came from an ad, a page or a post need a provider fixture; covered by the DB integration test",
  )
}

const checkOrderMark = async () => {
  const [direct] = state.conversations
  const refused = await call(
    "admin",
    "POST",
    `/v1/conversations/${direct.id}/mark-order`,
  )
  check(
    "ORDER-MARK-DIRECT-REFUSED",
    refused.status === 422 && refused.json?.code === "orderMarkNotSupported",
    `status ${refused.status} code ${refused.json?.code}`,
  )
  const fetched = await call("admin", "GET", `/v1/conversations/${direct.id}`)
  check(
    "ORDER-MARK-RESPONSE-FIELDS",
    fetched.json?.data?.orderMarkedAt === null &&
      "botPauseReason" in (fetched.json?.data ?? {}) &&
      !("firstCustomerMessageAt" in (fetched.json?.data ?? {})),
    `orderMarkedAt ${fetched.json?.data?.orderMarkedAt}`,
  )
  const commentId = process.env.INBOX_E2E_COMMENT_CONVERSATION_ID
  if (!commentId) {
    skip(
      "ORDER-MARK-COMMENT",
      "a comment conversation needs a provider fixture (INBOX_E2E_COMMENT_CONVERSATION_ID); covered by the DB integration test",
    )
    return
  }
  const before = await call("admin", "GET", `/v1/conversations/${commentId}`)
  orderMarkRestore = {
    id: commentId,
    wasMarked: before.json?.data?.orderMarkedAt != null,
  }
  const mark = () =>
    call("admin", "POST", `/v1/conversations/${commentId}/mark-order`)
  const unmark = () =>
    call("admin", "POST", `/v1/conversations/${commentId}/unmark-order`)
  await unmark()
  const first = await mark()
  const second = await mark()
  check(
    "ORDER-MARK-IDEMPOTENT",
    first.status === 200 &&
      first.json?.orderMarkedAt != null &&
      second.json?.orderMarkedAt === first.json.orderMarkedAt,
    `${first.json?.orderMarkedAt} / ${second.json?.orderMarkedAt}`,
  )
  const marked = idsOf(
    await list("admin", {
      kind: "comment",
      orderMarked: "true",
      perPage: "50",
    }),
  )
  check(
    "ORDER-MARKED-FILTER-LISTS-IT",
    marked.includes(commentId),
    `${marked.length} ids`,
  )
  const cleared = await unmark()
  const clearedAgain = await unmark()
  check(
    "ORDER-UNMARK-IDEMPOTENT",
    cleared.json?.orderMarkedAt === null &&
      clearedAgain.json?.orderMarkedAt === null,
    `${cleared.status} / ${clearedAgain.status}`,
  )
}

const checkCliFilters = async () => {
  const expected = idsOf(
    await listRun({
      kind: "direct",
      replyState: "unreplied",
      order: "waitingLongest",
    }),
  )
  const { stdout } = await run(
    "pnpm",
    [
      "--filter",
      "chatbotx",
      "dev:cli",
      "conversations",
      "list",
      "--keyword",
      RUN,
      "--kind",
      "direct",
      "--replyState",
      "unreplied",
      "--order",
      "waitingLongest",
      "--perPage",
      "50",
    ],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        CHATBOTX_API_KEY: TOKENS.admin,
        CHATBOTX_API_URL: API,
      },
    },
  )
  const output = JSON.parse(stdout.slice(stdout.indexOf("{")))
  const ids = (output.data ?? []).map((row) => row.id).sort()
  check(
    "CLI-FILTER-FLAGS",
    expected.length > 0 && sameIds(ids, expected),
    `${ids.length} ids vs ${expected.length}`,
  )
}

const RUN_PHONE = "+14155552671"

/** Marker filters on the run's direct conversations: AI state, phone and email, and the comment-only ones. */
const checkMarkerFilters = async () => {
  const [phoneOne, target] = state.conversations
  const all = idsOf(await listRun())
  const stateIds = async (aiState) => idsOf(await listRun({ aiState }))

  const handlingBefore = await stateIds("handling")
  check(
    "AI-STATE-HANDLING-DEFAULT",
    all.every((id) => handlingBefore.includes(id)),
    `${handlingBefore.length}/${all.length} run conversations have the bot on`,
  )
  await act(target, "disable-bot")
  const turnedOff = await stateIds("turnedOff")
  const handedOver = await stateIds("handedOver")
  const handling = await stateIds("handling")
  const paused = await stateIds("paused")
  check(
    "AI-STATE-PAUSED-IS-ANY-PAUSE",
    paused.includes(target.id) && !handling.includes(target.id),
    `paused ${paused.length}`,
  )
  check(
    "AI-STATE-TURNED-OFF-BY-MEMBER",
    turnedOff.includes(target.id) &&
      !handedOver.includes(target.id) &&
      !handling.includes(target.id),
    `turnedOff ${turnedOff.length}, handedOver ${handedOver.length}, handling ${handling.length}`,
  )
  const detail = await call("admin", "GET", `/v1/conversations/${target.id}`)
  check(
    "BOT-PAUSE-REASON-IN-RESPONSE",
    detail.json?.data?.botPauseReason === "manual",
    `botPauseReason ${detail.json?.data?.botPauseReason}`,
  )
  await act(target, "enable-bot")
  check(
    "AI-STATE-HANDLING-AFTER-ENABLE",
    (await stateIds("handling")).includes(target.id),
    "bot back on",
  )
  for (const [id, params] of [
    [
      "AI-STATE-WITH-BOT-CATEGORY-REJECTED",
      { aiState: "handling", botCategory: "bot" },
    ],
    [
      "AI-STATE-WITH-KIND-COMMENT-REJECTED",
      { aiState: "handling", kind: "comment" },
    ],
    [
      "AI-STATE-WITH-ORDER-MARKED-REJECTED",
      { aiState: "handling", orderMarked: "true" },
    ],
    [
      "KIND-DIRECT-WITH-PRIVATE-REPLY-REJECTED",
      { kind: "direct", privateReplyStatus: "sent" },
    ],
  ]) {
    const response = await list("admin", params)
    check(id, response.status === 422, `status ${response.status}`)
  }

  // Comment-only filters never list a direct conversation.
  for (const [id, params] of [
    ["ORDER-MARKED-LISTS-NO-DIRECT", { orderMarked: "false" }],
    ["PRIVATE-REPLY-SENT-LISTS-NO-DIRECT", { privateReplyStatus: "sent" }],
    ["POST-LIVE-STATE-LISTS-NO-DIRECT", { postLiveState: "live" }],
  ]) {
    const listed = idsOf(await listRun(params))
    check(id, listed.length === 0, `${listed.length} ids`)
  }

  const patchContact = (conversation, fields) =>
    call("admin", "PATCH", `/v1/contacts/id:${conversation.contactId}`, fields)
  // Nothing has a phone yet: every run contact came in with an email only.
  const phoneBefore = idsOf(await listRun({ hasPhone: "true" }))
  check(
    "HAS-PHONE-TRUE-EMPTY-BEFORE",
    phoneBefore.length === 0,
    `${phoneBefore.length} ids with a phone before any is set`,
  )
  const phoneSet = await patchContact(phoneOne, { phoneNumber: RUN_PHONE })
  if (phoneSet.status !== 204) {
    abort(`set phone: ${phoneSet.status} ${JSON.stringify(phoneSet.json)}`)
  }
  const withPhone = idsOf(await listRun({ hasPhone: "true" }))
  const noPhone = idsOf(await listRun({ hasPhone: "false" }))
  check(
    "HAS-PHONE-TRUE",
    sameIds(withPhone, [phoneOne.id]),
    `${withPhone.length} ids with a phone`,
  )
  // The contact's field, so no unknown state: the other side is exactly the
  // rest of the run.
  check(
    "HAS-PHONE-FALSE-IS-THE-COMPLEMENT",
    sameIds(
      noPhone,
      all.filter((id) => id !== phoneOne.id),
    ),
    `${noPhone.length} ids without a phone`,
  )
  const emailTrue = idsOf(await listRun({ hasEmail: "true" }))
  const emailFalse = idsOf(await listRun({ hasEmail: "false" }))
  check(
    "HAS-EMAIL-TRUE-ALL-RUN-CONTACTS",
    sameIds(emailTrue, all) && emailFalse.length === 0,
    `${emailTrue.length} with, ${emailFalse.length} without an email`,
  )
  const both = idsOf(await listRun({ hasPhone: "true", hasEmail: "true" }))
  check(
    "HAS-PHONE-AND-EMAIL-ANDED",
    sameIds(both, [phoneOne.id]),
    `${both.length} ids with both`,
  )
  const emailCleared = await patchContact(target, { email: "" })
  if (emailCleared.status === 204) {
    const withoutEmail = idsOf(await listRun({ hasEmail: "false" }))
    check(
      "HAS-EMAIL-FALSE-AFTER-CLEAR",
      sameIds(withoutEmail, [target.id]),
      `${withoutEmail.length} ids without an email after clearing one`,
    )
  } else {
    skip(
      "HAS-EMAIL-FALSE-AFTER-CLEAR",
      `contacts.update refused an empty email: ${emailCleared.status}`,
    )
  }
  const phoneCleared = await patchContact(phoneOne, { phoneNumber: "" })
  if (phoneCleared.status === 204) {
    check(
      "HAS-PHONE-TRUE-EMPTY-AFTER-CLEAR",
      idsOf(await listRun({ hasPhone: "true" })).length === 0,
      "a cleared phone leaves the filter",
    )
  } else {
    skip(
      "HAS-PHONE-TRUE-EMPTY-AFTER-CLEAR",
      `contacts.update refused an empty phone: ${phoneCleared.status}`,
    )
  }
  await patchContact(phoneOne, { phoneNumber: RUN_PHONE })
  if (process.env.INBOX_E2E_MEMBER_MASKED === "1") {
    const headers = { "x-workspace-id": state.workspaceId }
    const filtered = await list(
      "member",
      { keyword: RUN, hasPhone: "true", hasEmail: "false", perPage: "50" },
      headers,
    )
    const unfiltered = await list(
      "member",
      { keyword: RUN, perPage: "50" },
      headers,
    )
    check(
      "HAS-PHONE-AND-EMAIL-IGNORED-WITHOUT-PERMISSION",
      sameIds(idsOf(filtered), idsOf(unfiltered)),
      `${idsOf(filtered).length} vs ${idsOf(unfiltered).length}`,
    )
  } else {
    skip(
      "HAS-PHONE-AND-EMAIL-IGNORED-WITHOUT-PERMISSION",
      "needs INBOX_E2E_MEMBER_MASKED=1 (a member without the email/phone permission)",
    )
  }
  skip(
    "COMMENT-MARKER-FILTERS-ON-COMMENT-THREADS",
    "a comment conversation needs a provider fixture; covered by packages/business/__tests__/integration/inbox-list-marker-filters-db.test.ts",
  )
}

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

/** The date filter around "now": the run's conversations were all created just now. */
const checkDateFilters = async () => {
  const all = idsOf(await listRun())
  const now = Date.now()
  const around = {
    from: new Date(now - HOUR_MS).toISOString(),
    to: new Date(now + HOUR_MS).toISOString(),
  }
  const past = {
    from: new Date(now - 400 * DAY_MS).toISOString(),
    to: new Date(now - 399 * DAY_MS).toISOString(),
  }
  for (const dateField of ["created", "updated"]) {
    const inRange = idsOf(await listRun({ dateField, ...around }))
    check(
      `DATE-${dateField.toUpperCase()}-AROUND-NOW`,
      sameIds(inRange, all),
      `${inRange.length}/${all.length} conversations (created needs the first-message writer)`,
    )
    const inPast = idsOf(await listRun({ dateField, ...past }))
    check(
      `DATE-${dateField.toUpperCase()}-IN-THE-PAST-EMPTY`,
      inPast.length === 0,
      `${inPast.length} ids`,
    )
    const wholeDay = idsOf(
      await listRun({
        dateField,
        ...around,
        hourFrom: "0",
        hourTo: "24",
        timezone: "UTC",
      }),
    )
    check(
      `DATE-${dateField.toUpperCase()}-WHOLE-DAY-WINDOW`,
      sameIds(wholeDay, all),
      `${wholeDay.length}/${all.length} conversations`,
    )
    // The hour the run's messages arrived in, UTC; a run that crosses an hour
    // boundary can differ, rerun it.
    const hour = new Date(now).getUTCHours()
    const otherHours =
      hour < 23
        ? { hourFrom: `${hour + 1}`, hourTo: "24" }
        : { hourFrom: "0", hourTo: "23" }
    const outside = idsOf(
      await listRun({ dateField, ...around, ...otherHours, timezone: "UTC" }),
    )
    check(
      `DATE-${dateField.toUpperCase()}-OTHER-HOURS-EMPTY`,
      outside.length === 0,
      `${outside.length} ids in hours ${otherHours.hourFrom}-${otherHours.hourTo} UTC`,
    )
  }
  for (const [id, params] of [
    ["DATE-FROM-WITHOUT-FIELD-REJECTED", { from: around.from }],
    [
      "DATE-FROM-NOT-BEFORE-TO-REJECTED",
      { dateField: "created", from: around.to, to: around.from },
    ],
    [
      "DATE-HOURS-WITHOUT-TIMEZONE-REJECTED",
      { dateField: "created", ...around, hourFrom: "9", hourTo: "17" },
    ],
    [
      "DATE-HOURS-OVERNIGHT-REJECTED",
      {
        dateField: "created",
        ...around,
        hourFrom: "22",
        hourTo: "6",
        timezone: "UTC",
      },
    ],
    [
      "DATE-HOUR-OUT-OF-RANGE-REJECTED",
      {
        dateField: "created",
        ...around,
        hourFrom: "0",
        hourTo: "25",
        timezone: "UTC",
      },
    ],
    [
      "DATE-INVALID-TIMEZONE-REJECTED",
      {
        dateField: "created",
        ...around,
        hourFrom: "9",
        hourTo: "17",
        timezone: "Mars/Base",
      },
    ],
    [
      "DATE-HOURS-OVER-92-DAYS-REJECTED",
      {
        dateField: "created",
        from: new Date(now - 93 * DAY_MS).toISOString(),
        to: around.to,
        hourFrom: "9",
        hourTo: "17",
        timezone: "UTC",
      },
    ],
    [
      "DATE-UPDATED-OVER-92-DAYS-REJECTED",
      {
        dateField: "updated",
        from: new Date(now - 93 * DAY_MS).toISOString(),
        to: around.to,
      },
    ],
    [
      "DATE-WITHOUT-UTC-OFFSET-REJECTED",
      {
        dateField: "created",
        from: around.from.replace("Z", ""),
        to: around.to,
      },
    ],
    [
      "DATE-TIMEZONE-ALONE-REJECTED",
      { dateField: "created", ...around, timezone: "UTC" },
    ],
  ]) {
    const response = await list("admin", params)
    check(id, response.status === 422, `status ${response.status}`)
  }
  // `created` also needs the firstCustomerMessageAt backfill to have completed
  // fleet-wide before it is offered in production (docs/inbox-filters.md).
}

/** The listings behind the website and ad filter values; read-only, nothing is created. */
const checkFilterValueListings = async () => {
  const sources = (query) =>
    call("admin", "GET", `/v1/conversations/website-sources?${query}`)

  for (const referenceType of ["webPage", "webParam"]) {
    const first = await sources(`referenceType=${referenceType}&perPage=2`)
    const rows = first.json?.data ?? []
    check(
      `SOURCES-${referenceType.toUpperCase()}-LISTED`,
      first.status === 200 &&
        Array.isArray(first.json?.data) &&
        rows.every((row) => row.referenceType === referenceType) &&
        "nextCursor" in (first.json ?? {}),
      `status ${first.status}, ${rows.length} rows`,
    )

    const seen = []
    let cursor
    for (let pages = 0; pages < 10; pages += 1) {
      const page = await sources(
        `referenceType=${referenceType}&perPage=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      )
      seen.push(...(page.json?.data ?? []).map((row) => row.id))
      cursor = page.json?.nextCursor
      if (!cursor) {
        break
      }
    }
    check(
      `SOURCES-${referenceType.toUpperCase()}-WALK-NO-REPEAT`,
      new Set(seen).size === seen.length,
      `${seen.length} ids over the walk`,
    )
  }

  // A real workspace may have recorded nothing yet: then there is nothing to search for.
  const known = (await sources("referenceType=webPage&perPage=1")).json
    ?.data?.[0]
  if (known) {
    // The host alone, upper-case, with spaces around it: no scheme, no path.
    const host = ` ${new URL(known.value).host.toUpperCase()} `
    const byBareText = await sources(
      `referenceType=webPage&search=${encodeURIComponent(host)}`,
    )
    check(
      "SOURCES-SEARCH-WITHOUT-SCHEME-FINDS-A-KNOWN-PAGE",
      byBareText.status === 200 &&
        (byBareText.json?.data ?? []).some((row) => row.id === known.id),
      `status ${byBareText.status}, looking for ${known.value}`,
    )
    // Stored values are real pages, so a search of one bare wildcard character
    // finds nothing; if `%` or `_` were read as a wildcard it would find them all.
    for (const [id, search] of [
      ["SOURCES-PERCENT-SEARCH-IS-LITERAL", "%25"],
      ["SOURCES-UNDERSCORE-SEARCH-IS-LITERAL", "_"],
    ]) {
      const wildcard = await sources(`referenceType=webPage&search=${search}`)
      check(
        id,
        wildcard.status === 200 && (wildcard.json?.data ?? []).length === 0,
        `status ${wildcard.status}, ${(wildcard.json?.data ?? []).length} rows`,
      )
    }
  } else {
    skip("SOURCES-SEARCH", "the workspace has recorded no website page")
  }

  for (const [id, query] of [
    ["SOURCES-NO-REFERENCE-TYPE-REJECTED", "perPage=2"],
    ["SOURCES-UNKNOWN-REFERENCE-TYPE-REJECTED", "referenceType=flow"],
    ["SOURCES-PER-PAGE-OVER-MAX-REJECTED", "referenceType=webPage&perPage=101"],
  ]) {
    const response = await sources(query)
    check(id, response.status === 422, `status ${response.status}`)
  }
  const badCursor = await sources("referenceType=webPage&cursor=not-a-cursor")
  check(
    "SOURCES-BAD-CURSOR-IS-INVALID-CURSOR",
    badCursor.status === 400 && badCursor.json?.code === "invalidCursor",
    `status ${badCursor.status}`,
  )

  const ads = await call("admin", "GET", "/v1/ads/referral-ads?limit=100")
  if (ads.status === 403) {
    skip("REFERRAL-ADS", "the token has no `ads` scope")
    return
  }
  const adRows = ads.json?.data ?? []
  check(
    "REFERRAL-ADS-CARRY-PROVIDER",
    ads.status === 200 &&
      adRows.every((ad) => [null, "meta", "google"].includes(ad.provider)),
    `status ${ads.status}, ${adRows.length} ads`,
  )
  for (const provider of ["meta", "google"]) {
    const response = await call(
      "admin",
      "GET",
      `/v1/ads/referral-ads?provider=${provider}&limit=100`,
    )
    check(
      `REFERRAL-ADS-${provider.toUpperCase()}-ONLY`,
      response.status === 200 &&
        (response.json?.data ?? []).every((ad) => ad.provider === provider),
      `status ${response.status}`,
    )
  }
  const unknown = await call(
    "admin",
    "GET",
    "/v1/ads/referral-ads?provider=tiktok",
  )
  check(
    "REFERRAL-ADS-UNKNOWN-PROVIDER-REJECTED",
    unknown.status === 422,
    `status ${unknown.status}`,
  )
}

/**
 * Reviews. The review rows of the Playwright fixture `ensureReviewThreads` are found by the
 * reviewer name they carry; without them the data steps are reported skipped. No step sends a valid
 * reply (that would enqueue a provider send; `review-reply.chain.test.ts` covers it).
 */
const REVIEW_FIXTURE_NAMES = {
  positive: "E2E Review Positive",
  negative: "E2E Review Negative",
  unknown: "E2E Review Unknown",
  commentOnly: "E2E Review Comment Only",
  detailsOnly: "E2E Review Details Only",
}

const walkReviews = async (params = {}) => {
  const rows = []
  let cursor
  for (let page = 0; page < 200; page += 1) {
    const response = await call(
      "admin",
      "GET",
      `/v1/reviews?${query(asList({ limit: "1", ...params, ...(cursor ? { cursor } : {}) }))}`,
    )
    if (response.status !== 200) {
      return { rows, status: response.status, ended: false }
    }
    rows.push(...(response.json?.data ?? []))
    cursor = response.json?.nextCursor
    if (!cursor) {
      return { rows, status: 200, ended: true }
    }
  }
  return { rows, status: 200, ended: false }
}

const checkReviews = async () => {
  const missing = await call("admin", "GET", "/v1/reviews/999999999999999")
  check("REVIEWS-GET-404", missing.status === 404, `status ${missing.status}`)

  const invalid = await Promise.all([
    call("admin", "GET", "/v1/reviews?limit=0"),
    call("admin", "GET", "/v1/reviews?limit=101"),
    call("admin", "GET", "/v1/reviews?recommendation=neutral"),
    call("admin", "GET", "/v1/reviews?from=2026-12-01T00:00:00"),
  ])
  check(
    "REVIEWS-LIST-422",
    invalid.every((response) => response.status === 422),
    invalid.map((response) => response.status).join(","),
  )
  const badCursor = await call("admin", "GET", "/v1/reviews?cursor=garbage")
  check(
    "REVIEWS-LIST-BAD-CURSOR",
    badCursor.status === 400 && badCursor.json?.code === "invalidCursor",
    `status ${badCursor.status} code ${badCursor.json?.code}`,
  )

  const noBody = await call("admin", "POST", "/v1/reviews/1/reply", {})
  check(
    "REVIEWS-REPLY-EMPTY-422",
    noBody.status === 422,
    `status ${noBody.status}`,
  )

  const walked = await walkReviews()
  const ids = walked.rows.map((row) => row.id)
  check(
    "REVIEWS-LIST-CURSOR-WALK",
    walked.status === 200 && walked.ended && new Set(ids).size === ids.length,
    `${ids.length} reviews, ended ${walked.ended}`,
  )

  const byName = (name) =>
    walked.rows.find((row) => row.reviewer?.name === name)
  const fixture = Object.fromEntries(
    Object.entries(REVIEW_FIXTURE_NAMES).map(([key, name]) => [
      key,
      byName(name),
    ]),
  )
  if (
    !(
      fixture.positive &&
      fixture.negative &&
      fixture.unknown &&
      fixture.detailsOnly
    )
  ) {
    skip(
      "REVIEWS-DATA",
      "the review fixture rows (reviewer names in REVIEW_FIXTURE_NAMES, written by `ensureReviewThreads`) are not in this workspace",
    )
    return
  }

  const reviewIds = await call(
    "admin",
    "GET",
    "/v1/conversations?kind=review&resolution=all&perPage=100",
  )
  const listed = new Set(idsOf(reviewIds))
  check(
    "REVIEWS-KIND-REVIEW",
    reviewIds.status === 200 &&
      [fixture.positive, fixture.negative].every((review) =>
        listed.has(review.conversationId),
      ) &&
      !idsOf(await listRun()).some((id) => listed.has(id)),
    `${listed.size} review conversations`,
  )
  const positive = new Set(
    idsOf(
      await call(
        "admin",
        "GET",
        "/v1/conversations?recommendation=positive&resolution=all&perPage=100",
      ),
    ),
  )
  check(
    "REVIEWS-RECOMMENDATION",
    positive.has(fixture.positive.conversationId) &&
      !positive.has(fixture.negative.conversationId),
    `${positive.size} positive`,
  )
  const unreplied = new Set(
    idsOf(
      await call(
        "admin",
        "GET",
        "/v1/conversations?kind=review&replyState=unreplied&resolution=all&perPage=100",
      ),
    ),
  )
  check(
    "REVIEWS-UNREPLIED",
    Boolean(fixture.unknown?.conversationId) &&
      unreplied.has(fixture.positive.conversationId) &&
      unreplied.has(fixture.unknown.conversationId) &&
      !unreplied.has(fixture.negative.conversationId) &&
      [...unreplied].every((id) => listed.has(id)),
    `${unreplied.size} unreplied review threads`,
  )

  const detailsOnly = await call(
    "admin",
    "POST",
    `/v1/reviews/${fixture.detailsOnly.id}/reply`,
    { text: "x" },
  )
  check(
    "REVIEWS-REPLY-ROOT-NOT-FOUND",
    detailsOnly.status === 409 &&
      detailsOnly.json?.code === "reviewUnavailable" &&
      detailsOnly.json?.data?.reason === "rootNotFound",
    `status ${detailsOnly.status} reason ${detailsOnly.json?.data?.reason}`,
  )

  const conversationId = fixture.positive.conversationId
  const withoutTarget = await call(
    "admin",
    "POST",
    `/v1/conversations/${conversationId}/messages`,
    { text: "x" },
  )
  check(
    "REVIEWS-MESSAGE-NEEDS-TARGET",
    withoutTarget.status === 422 &&
      withoutTarget.json?.code === "reviewReplyTargetRequired",
    `status ${withoutTarget.status} code ${withoutTarget.json?.code}`,
  )
  const mismatch = await call(
    "admin",
    "POST",
    `/v1/conversations/${conversationId}/messages`,
    {
      text: "x",
      inboxId: "1",
      replyToMessageId: "1",
      replyToMessageCreatedAt: new Date().toISOString(),
    },
  )
  check(
    "REVIEWS-MESSAGE-INBOX-MISMATCH",
    mismatch.status === 422 && mismatch.json?.code === "reviewInboxMismatch",
    `status ${mismatch.status} code ${mismatch.json?.code}`,
  )
  const template = await call(
    "admin",
    "POST",
    `/v1/conversations/${conversationId}/whatsapp-template`,
    { templateId: "1" },
  )
  check(
    "REVIEWS-TEMPLATE-REFUSED",
    template.status === 422 &&
      template.json?.code === "reviewActionNotSupported",
    `status ${template.status} code ${template.json?.code}`,
  )
}

const STEPS = [
  checkRequestValidation,
  ingest,
  checkArrayForms,
  checkNeverRepliedFilter,
  checkCursorWalk,
  checkStateRoutes,
  checkReplyLeavesFilter,
  checkMember,
  checkCli,
  checkKind,
  checkReplyState,
  checkWaitingLongest,
  checkResolution,
  checkReopenOnNewMessage,
  checkTags,
  checkAssignees,
  checkMcpArrays,
  checkCliFilters,
  checkMarkerFilters,
  checkDateFilters,
  checkSourceFilters,
  checkOrderMark,
  checkFilterValueListings,
  checkReviews,
]

/** The run's contacts: the default view hides archived rows, so list both views. */
const listRunContacts = async () => {
  const views = await Promise.all([
    listRun(),
    listRun({ tags: tagsJson("archived") }),
  ])
  return new Set(
    views.flatMap((view) =>
      (view.json?.data ?? []).map((row) => row.contactId),
    ),
  )
}

/** Deletes every contact of the run, found by name, whatever creation returned. */
const cleanup = async () => {
  await restoreOrderMark()
  if (!state.workspaceId) {
    return
  }
  // Accepted messages are processed asynchronously: wait for them to
  // materialise, or they would appear after the delete.
  let contactIds = await listRunContacts()
  if (contactIds.size < state.accepted) {
    contactIds = await poll(
      listRunContacts,
      (ids) => ids.size >= state.accepted,
    )
  }
  if (contactIds.size < state.accepted) {
    console.error(
      `CLEANUP only ${contactIds.size}/${state.accepted} accepted contacts appeared; the rest may still be created`,
    )
    results.push({ id: "CLEANUP-COMPLETE", ok: false })
  }
  for (const tagId of state.tagIds) {
    const response = await call("admin", "DELETE", `/v1/tags/${tagId}`)
    if (response.status >= 300) {
      console.error(`CLEANUP tag ${tagId} not deleted: ${response.status}`)
      results.push({ id: "CLEANUP-TAG", ok: false })
    }
  }
  for (const contactId of contactIds) {
    const response = await call(
      "admin",
      "DELETE",
      `/v1/contacts/id:${contactId}`,
    )
    if (response.status !== 204) {
      console.error(
        `CLEANUP contact ${contactId} not deleted: ${response.status}`,
      )
      results.push({ id: "CLEANUP-DELETE", ok: false })
    }
  }
}

const main = async () => {
  console.log(`Run ${RUN} against ${API}`)
  try {
    await probeCredentials()
    for (const step of STEPS) {
      try {
        await step()
      } catch (error) {
        if (error instanceof RunAbort) {
          throw error
        }
        check(step.name, false, `threw ${error?.message ?? error}`)
      }
    }
  } catch (error) {
    if (!(error instanceof RunAbort)) {
      throw error
    }
    console.error(`ABORT ${error.message}`)
    results.push({ id: "ABORT", ok: false })
  } finally {
    if (process.env.INBOX_E2E_KEEP !== "1") {
      await cleanup()
    }
  }
  const failed = results.filter((result) => !result.ok)
  console.log(
    `\n${results.length - failed.length}/${results.length} checks passed, ${skipped.length} skipped (${skipped.join(", ") || "none"})`,
  )
  process.exit(failed.length > 0 ? 1 : 0)
}

await main()
