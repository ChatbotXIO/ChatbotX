import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// packages/business/src/contact/profile-refresh — channel-agnostic module
// that decides whether a contact's profile name is missing, whether a
// channel may supply one, maps a fetched profile onto contact columns, rate
// limits channel-API attempts, applies the write with avatar compensation,
// and records non-fatal errors. See
// .superpowers/sdd/2026-08-31-messenger-ctm-profile-backfill/task-1-brief.md
// ---------------------------------------------------------------------------

const warnMock = vi.fn()
const errorMock = vi.fn()
vi.mock("../src/logger", () => ({
  logger: { warn: warnMock, error: errorMock, info: vi.fn(), debug: vi.fn() },
}))

const existsMock = vi.fn(async () => false)
const setNumberMock = vi.fn(async () => undefined)
const setNumberIfNotExistsMock = vi.fn(async () => true)
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    exists: existsMock,
    setNumber: setNumberMock,
    setNumberIfNotExists: setNumberIfNotExistsMock,
  },
}))

const findByIdOrFailMock = vi.fn()
const findByIdMock = vi.fn()
const updateMock = vi.fn()
const updateIfProfileNameEmptyMock = vi.fn()
const fillEmptyProfileDetailsMock = vi.fn()
const updateProfileUnlessNamesEditedMock = vi.fn()
vi.mock("../src/contact/service", () => ({
  contactService: {
    findByIdOrFail: findByIdOrFailMock,
    findById: findByIdMock,
    update: updateMock,
    updateIfProfileNameEmpty: updateIfProfileNameEmptyMock,
    fillEmptyProfileDetails: fillEmptyProfileDetailsMock,
    updateProfileUnlessNamesEdited: updateProfileUnlessNamesEditedMock,
  },
}))

const updateLanguageIfEmptyMock = vi.fn(async () => undefined)
vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: { updateLanguageIfEmpty: updateLanguageIfEmptyMock },
}))

const logProviderErrorForChannelMock = vi.fn(async () => undefined)
vi.mock("../src/error-log/service", () => ({
  logProviderErrorForChannel: logProviderErrorForChannelMock,
}))

const deleteObjectMock = vi.fn(async () => undefined)
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: { deleteObject: deleteObjectMock },
}))

const {
  applyContactProfile,
  applyContactProfileIfNameEmpty,
  buildContactProfileUpdate,
  contactProfileNameCapabilities,
  contactProfileRefreshService,
  COOLDOWN_BY_PROFILE_SOURCE,
  hasEmptyProfileName,
  hasOnDemandProfileApi,
  hasProfileName,
  claimFullNameLookup,
  isContactProfileRefreshCoolingDown,
  isHandSetAvatar,
  isMissingChannelFullName,
  newestOnDemandInboxes,
  PROFILE_NAME_BLANK_CHARACTERS,
  PROFILE_REFRESH_COOLDOWN_SECONDS,
  resolveInboundProfileNameSource,
  startContactProfileRefreshCooldown,
} = await import("../src/contact/profile-refresh")

const { hasGuessedNames } = await import(
  "../src/contact/profile-refresh/name-guard"
)
const { channelTypes } = await import("@chatbotx.io/database/partials")

const NAMELESS_CONTACT = { firstName: null, lastName: null, fullName: null }
const CONTACT_INBOX = {
  id: "inbox-1",
  channel: "messenger",
  contactId: "contact-1",
  language: null,
}

function refreshInput(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: "ws-1",
    contactId: "contact-1",
    contactInbox: CONTACT_INBOX,
    source: "channelApi" as const,
    fetchProfile: vi.fn(async () => ({ firstName: "Jane" })),
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  existsMock.mockResolvedValue(false)
  setNumberMock.mockResolvedValue(undefined)
  setNumberIfNotExistsMock.mockResolvedValue(true)
  findByIdOrFailMock.mockResolvedValue({ ...NAMELESS_CONTACT })
  findByIdMock.mockResolvedValue(undefined)
  updateMock.mockImplementation(async (ctx, data) => ({
    id: ctx.id,
    workspaceId: ctx.workspaceId,
    ...data,
  }))
  updateIfProfileNameEmptyMock.mockImplementation(async (ctx, data) => ({
    id: ctx.id,
    workspaceId: ctx.workspaceId,
    ...data,
  }))
  logProviderErrorForChannelMock.mockResolvedValue(undefined)
  deleteObjectMock.mockResolvedValue(undefined)
  updateLanguageIfEmptyMock.mockResolvedValue({
    id: "inbox-1",
    language: "vi",
  })
})

// ─── rules.ts ────────────────────────────────────────────────────────────

describe("PROFILE_NAME_BLANK_CHARACTERS", () => {
  // The single source of truth ContactService.updateIfProfileNameEmpty
  // binds into Postgres' btrim(text, characters) so the SQL predicate can
  // never drift from what hasEmptyProfileName/hasProfileName (below) treat
  // as blank via JS's own String.prototype.trim().
  test("every character in the set is blank per String.prototype.trim() — agrees with hasEmptyProfileName's definition of blank", () => {
    expect(PROFILE_NAME_BLANK_CHARACTERS.length).toBeGreaterThan(0)
    for (const ch of PROFILE_NAME_BLANK_CHARACTERS) {
      expect(ch.trim()).toBe("")
      expect(`x${ch}`.trim()).toBe("x")
    }
  })

  test("a non-whitespace character is not blank and is not in the set", () => {
    expect("x".trim()).toBe("x")
    expect(PROFILE_NAME_BLANK_CHARACTERS.includes("x")).toBe(false)
  })

  test("contains the ECMAScript WhiteSpace + LineTerminator code points the finding named (tab, newline, NBSP, ideographic space, BOM)", () => {
    expect(PROFILE_NAME_BLANK_CHARACTERS.length).toBe(25)
    expect(PROFILE_NAME_BLANK_CHARACTERS).toContain("\t")
    expect(PROFILE_NAME_BLANK_CHARACTERS).toContain("\n")
    expect(PROFILE_NAME_BLANK_CHARACTERS).toContain("\u00A0") // NBSP
    expect(PROFILE_NAME_BLANK_CHARACTERS).toContain("\u3000") // ideographic space (U+3000)
    expect(PROFILE_NAME_BLANK_CHARACTERS).toContain("\uFEFF") // BOM / ZWNBSP
  })
})

describe("hasEmptyProfileName", () => {
  // `fullName` is what the triggers compute from displayName, else first + last,
  // so it is blank exactly when every name is.
  test.each([
    ["null", null],
    ["whitespace-only", "   "],
    ["tab and newline", "\t\n"],
    ["NBSP and ideographic space", "\u00A0\u3000"],
  ])("a %s full name → true", (_label, fullName) => {
    expect(hasEmptyProfileName({ fullName })).toBe(true)
  })

  test("a full name → false, whether it came from the parts or from displayName", () => {
    expect(hasEmptyProfileName({ fullName: "Jane" })).toBe(false)
    expect(hasEmptyProfileName({ fullName: "Nagy Laszlo Bence" })).toBe(false)
  })
})

describe("hasProfileName", () => {
  test("both blank → false", () => {
    expect(hasProfileName({})).toBe(false)
  })

  test("both whitespace-only → false", () => {
    expect(hasProfileName({ firstName: "   ", lastName: "  " })).toBe(false)
  })

  test("tab-only firstName and NBSP-only lastName → false", () => {
    expect(hasProfileName({ firstName: "\t", lastName: "\u00A0" })).toBe(false)
  })

  test("firstName only → true", () => {
    expect(hasProfileName({ firstName: "Jane" })).toBe(true)
  })

  test("lastName only → true", () => {
    expect(hasProfileName({ lastName: "Doe" })).toBe(true)
  })

  test("displayName only → true", () => {
    expect(hasProfileName({ displayName: "Nagy Laszlo Bence" })).toBe(true)
  })
})

describe("buildContactProfileUpdate", () => {
  test("drops undefined fields", () => {
    const update = buildContactProfileUpdate({
      sourceId: "psid-1",
      firstName: "Jane",
    })

    expect(update).toEqual({ firstName: "Jane" })
  })

  test("keeps every field the profile returned", () => {
    const update = buildContactProfileUpdate({
      sourceId: "psid-1",
      firstName: "Jane",
      lastName: "Doe",
      avatar: "public/space/ws-1/avatars/abc",
      locale: "en_US",
      timezone: "+07:00",
      gender: "female",
    })

    expect(update).toEqual({
      firstName: "Jane",
      lastName: "Doe",
      avatar: "public/space/ws-1/avatars/abc",
      locale: "en_US",
      timezone: "+07:00",
      gender: "female",
    })
  })

  test("keeps the channel's full name, trimmed JavaScript-style", () => {
    expect(
      buildContactProfileUpdate({
        sourceId: "psid-1",
        firstName: "Bence",
        lastName: "Nagy",
        displayName: "\u00A0Nagy Laszlo Bence\u3000",
      }),
    ).toEqual({
      firstName: "Bence",
      lastName: "Nagy",
      displayName: "Nagy Laszlo Bence",
    })
  })

  test("a blank full name is dropped like a missing one", () => {
    expect(
      buildContactProfileUpdate({
        sourceId: "psid-1",
        firstName: "Jane",
        displayName: "\u00A0 ",
      }),
    ).toEqual({ firstName: "Jane" })
  })

  test("invalid gender string is dropped", () => {
    const update = buildContactProfileUpdate({
      sourceId: "psid-1",
      firstName: "Jane",
      gender: "not-a-real-gender",
    })

    expect(update).toEqual({ firstName: "Jane" })
    expect(update.gender).toBeUndefined()
  })

  test("never emits fullName (computed by the Contact triggers)", () => {
    const update = buildContactProfileUpdate({
      sourceId: "psid-1",
      firstName: "Jane",
      lastName: "Doe",
    })

    const allowedKeys = [
      "firstName",
      "lastName",
      "displayName",
      "avatar",
      "locale",
      "timezone",
      "gender",
    ]
    expect(Object.keys(update).every((key) => allowedKeys.includes(key))).toBe(
      true,
    )
    expect("fullName" in update).toBe(false)
  })
})

describe("capability table", () => {
  test("resolveInboundProfileNameSource per channel", () => {
    const expected: Record<string, "channelApi" | "payload" | null> = {
      messenger: "channelApi",
      instagram: "channelApi",
      zalo: "channelApi",
      line: "channelApi",
      telegram: "channelApi",
      whatsapp: "payload",
      api: "payload",
      tiktok: null,
      threads: null,
      webchat: null,
      smtp: null,
      omnichannel: null,
    }

    for (const [channel, source] of Object.entries(expected)) {
      expect(resolveInboundProfileNameSource(channel as never)).toBe(source)
    }
  })

  test("hasOnDemandProfileApi is true for exactly messenger/instagram/zalo/zaloPersonal/tiktokPersonal/line/telegram", () => {
    const onDemandChannels = [
      "messenger",
      "instagram",
      "zalo",
      "zaloPersonal",
      "tiktokPersonal",
      "line",
      "telegram",
    ]

    for (const channel of channelTypes.options) {
      expect(hasOnDemandProfileApi(channel)).toBe(
        onDemandChannels.includes(channel),
      )
    }
  })

  test("isMissingChannelFullName: only a channel that gives a full name, for a contact without a stored one", () => {
    const fullNameChannels = [
      "messenger",
      "instagram",
      "zalo",
      "zaloPersonal",
      "tiktokPersonal",
      "line",
    ]
    for (const channel of channelTypes.options) {
      expect(isMissingChannelFullName(channel, { displayName: null })).toBe(
        fullNameChannels.includes(channel),
      )
    }
    expect(isMissingChannelFullName("messenger", { displayName: "  " })).toBe(
      true,
    )
    expect(
      isMissingChannelFullName("messenger", { displayName: "Nagy Laszlo" }),
    ).toBe(false)
    expect(
      isMissingChannelFullName("legacy" as never, { displayName: null }),
    ).toBe(false)
  })

  test("every channelTypes.options value has a capability row", () => {
    for (const channel of channelTypes.options) {
      expect(contactProfileNameCapabilities[channel]).toBeDefined()
    }
  })

  // `Inbox`/`ContactInbox`.`channel` is a plain `text()` column — callers
  // cast `as ChannelType`, so a legacy/unknown row must resolve to "no
  // source" instead of throwing on the missing table row.
  test("resolveInboundProfileNameSource returns null for an unknown channel string, never throws", () => {
    expect(() =>
      resolveInboundProfileNameSource("legacy" as never),
    ).not.toThrow()
    expect(resolveInboundProfileNameSource("legacy" as never)).toBeNull()
  })

  test("hasOnDemandProfileApi returns false for an unknown channel string, never throws", () => {
    expect(() => hasOnDemandProfileApi("legacy" as never)).not.toThrow()
    expect(hasOnDemandProfileApi("legacy" as never)).toBe(false)
  })
})

describe("COOLDOWN_BY_PROFILE_SOURCE", () => {
  test("payload is not rate-limited, channelApi is", () => {
    expect(COOLDOWN_BY_PROFILE_SOURCE).toEqual({
      payload: false,
      channelApi: true,
    })
  })
})

// ─── cooldown.ts ─────────────────────────────────────────────────────────

describe("isContactProfileRefreshCoolingDown", () => {
  test("true while the key exists", async () => {
    existsMock.mockResolvedValueOnce(true)

    await expect(isContactProfileRefreshCoolingDown("inbox-1")).resolves.toBe(
      true,
    )
    expect(existsMock).toHaveBeenCalledWith(
      "contact-profile-refresh:cooldown:inbox-1",
    )
  })

  test("false while the key is absent", async () => {
    existsMock.mockResolvedValueOnce(false)

    await expect(isContactProfileRefreshCoolingDown("inbox-1")).resolves.toBe(
      false,
    )
  })

  test("a Redis error is logged at warn and treated as not cooling down", async () => {
    existsMock.mockRejectedValueOnce(new Error("redis down"))

    await expect(isContactProfileRefreshCoolingDown("inbox-1")).resolves.toBe(
      false,
    )
    expect(warnMock).toHaveBeenCalled()
  })
})

describe("claimFullNameLookup", () => {
  test("takes a separate key atomically for 24 hours; true only for the first claimer", async () => {
    await expect(claimFullNameLookup("inbox-1")).resolves.toBe(true)
    setNumberIfNotExistsMock.mockResolvedValueOnce(false)
    await expect(claimFullNameLookup("inbox-1")).resolves.toBe(false)

    expect(setNumberIfNotExistsMock).toHaveBeenCalledWith(
      "contact-profile-refresh:full-name:inbox-1",
      expect.any(Number),
      24 * 60 * 60,
    )
  })

  test("a Redis error is logged at warn and means no claim", async () => {
    setNumberIfNotExistsMock.mockRejectedValueOnce(new Error("redis down"))

    await expect(claimFullNameLookup("inbox-1")).resolves.toBe(false)
    expect(warnMock).toHaveBeenCalled()
  })
})

describe("startContactProfileRefreshCooldown", () => {
  test("writes the key with a 300s TTL", async () => {
    await startContactProfileRefreshCooldown("inbox-1")

    expect(setNumberMock).toHaveBeenCalledWith(
      "contact-profile-refresh:cooldown:inbox-1",
      expect.any(Number),
      300,
    )
    expect(PROFILE_REFRESH_COOLDOWN_SECONDS).toBe(300)
  })

  test("a Redis write error is logged at warn and swallowed", async () => {
    setNumberMock.mockRejectedValueOnce(new Error("redis down"))

    await expect(
      startContactProfileRefreshCooldown("inbox-1"),
    ).resolves.toBeUndefined()
    expect(warnMock).toHaveBeenCalled()
  })
})

// ─── service.ts: contactProfileRefreshService.refresh ──────────────────

describe("contactProfileRefreshService.refresh", () => {
  test("name present → skipped/profileComplete, no cooldown check, no fetch", async () => {
    findByIdOrFailMock.mockResolvedValueOnce({
      firstName: "Jane",
      lastName: null,
      fullName: "Jane",
      displayName: "Jane",
      gender: "female",
    })
    const fetchProfile = vi.fn()

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result).toEqual({ status: "skipped", reason: "profileComplete" })
    expect(existsMock).not.toHaveBeenCalled()
    expect(fetchProfile).not.toHaveBeenCalled()
  })

  test("payload source: cooldown never checked nor started (unavailable outcome)", async () => {
    const fetchProfile = vi.fn(async () => null)

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ source: "payload", fetchProfile }),
    )

    expect(result).toEqual({ status: "unavailable" })
    expect(existsMock).not.toHaveBeenCalled()
    expect(setNumberMock).not.toHaveBeenCalled()
  })

  test("payload source: cooldown never checked nor started (failed outcome)", async () => {
    const fetchProfile = vi.fn(() =>
      Promise.reject(new Error("resolution failed")),
    )

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ source: "payload", fetchProfile }),
    )

    expect(result).toEqual({ status: "failed" })
    expect(existsMock).not.toHaveBeenCalled()
    expect(setNumberMock).not.toHaveBeenCalled()
  })

  test("cooling down → skipped/coolingDown, no fetch", async () => {
    existsMock.mockResolvedValueOnce(true)
    const fetchProfile = vi.fn()

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result).toEqual({ status: "skipped", reason: "coolingDown" })
    expect(fetchProfile).not.toHaveBeenCalled()
  })

  test("cooldown check throws → warn, fetch still runs", async () => {
    existsMock.mockRejectedValueOnce(new Error("redis down"))
    const fetchProfile = vi.fn(async () => ({ firstName: "Jane" }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(warnMock).toHaveBeenCalled()
    expect(fetchProfile).toHaveBeenCalled()
    expect(result.status).toBe("updated")
  })

  test("cooldown write throws → warn, result unchanged", async () => {
    setNumberMock.mockRejectedValueOnce(new Error("redis down"))
    const fetchProfile = vi.fn(async () => null)

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result).toEqual({ status: "unavailable" })
    expect(warnMock).toHaveBeenCalled()
  })

  test("fetch throws → failed, error recorded, cooldown started, contact untouched", async () => {
    const error = new Error("graph error")
    const fetchProfile = vi.fn(() => Promise.reject(error))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result).toEqual({ status: "failed" })
    expect(logProviderErrorForChannelMock).toHaveBeenCalledWith("messenger", {
      workspaceId: "ws-1",
      contactId: "contact-1",
      error,
    })
    expect(setNumberMock).toHaveBeenCalledWith(
      "contact-profile-refresh:cooldown:inbox-1",
      expect.any(Number),
      300,
    )
    expect(updateIfProfileNameEmptyMock).not.toHaveBeenCalled()
  })

  test("fetch returns null → unavailable, cooldown started, no write", async () => {
    const fetchProfile = vi.fn(async () => null)

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result).toEqual({ status: "unavailable" })
    expect(setNumberMock).toHaveBeenCalled()
    expect(updateIfProfileNameEmptyMock).not.toHaveBeenCalled()
  })

  test("fetch returns undefined → unavailable, cooldown started, no write", async () => {
    const fetchProfile = vi.fn(async () => undefined)

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result).toEqual({ status: "unavailable" })
    expect(setNumberMock).toHaveBeenCalled()
    expect(updateIfProfileNameEmptyMock).not.toHaveBeenCalled()
  })

  test("applyContactProfile throws → failed, cooldown started, new upload deleted (best-effort)", async () => {
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      avatar: "public/space/ws-1/avatars/new",
    }))
    updateIfProfileNameEmptyMock.mockRejectedValueOnce(new Error("db down"))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result).toEqual({ status: "failed" })
    expect(deleteObjectMock).toHaveBeenCalledWith(
      "public/space/ws-1/avatars/new",
    )
    expect(setNumberMock).toHaveBeenCalled()
    expect(logProviderErrorForChannelMock).toHaveBeenCalled()
  })

  test("uploader.deleteObject throws after a write failure → logged, result unchanged", async () => {
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      avatar: "public/space/ws-1/avatars/new",
    }))
    updateIfProfileNameEmptyMock.mockRejectedValueOnce(new Error("db down"))
    deleteObjectMock.mockRejectedValueOnce(new Error("s3 down"))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result).toEqual({ status: "failed" })
    expect(warnMock).toHaveBeenCalled()
  })

  test("Error-Log write throws after a channel error → still failed, no rejection", async () => {
    const fetchProfile = vi.fn(() => Promise.reject(new Error("graph error")))
    logProviderErrorForChannelMock.mockRejectedValueOnce(
      new Error("error-log down"),
    )

    await expect(
      contactProfileRefreshService.refresh(refreshInput({ fetchProfile })),
    ).resolves.toEqual({ status: "failed" })
    expect(warnMock).toHaveBeenCalled()
  })

  test("fetch returns avatar/locale but no name → unavailable, no update, managed avatar deleted, cooldown started", async () => {
    const fetchProfile = vi.fn(async () => ({
      avatar: "public/space/ws-1/avatars/orphan",
      locale: "en_US",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result).toEqual({ status: "unavailable" })
    expect(updateIfProfileNameEmptyMock).not.toHaveBeenCalled()
    expect(deleteObjectMock).toHaveBeenCalledWith(
      "public/space/ws-1/avatars/orphan",
    )
    expect(setNumberMock).toHaveBeenCalled()
  })

  test("no usable name and an external (unmanaged) avatar → left untouched", async () => {
    const fetchProfile = vi.fn(async () => ({
      avatar: "https://cdn.example.com/pic.jpg",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result).toEqual({ status: "unavailable" })
    expect(deleteObjectMock).not.toHaveBeenCalled()
  })

  test("no usable name and no avatar at all → nothing to delete", async () => {
    const fetchProfile = vi.fn(async () => ({ locale: "en_US" }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result).toEqual({ status: "unavailable" })
    expect(deleteObjectMock).not.toHaveBeenCalled()
  })

  test("happy path → updated, contactService.updateIfProfileNameEmpty called once with mapped data, no cooldown started", async () => {
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      lastName: "Doe",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result.status).toBe("updated")
    expect(updateIfProfileNameEmptyMock).toHaveBeenCalledTimes(1)
    expect(updateIfProfileNameEmptyMock).toHaveBeenCalledWith(
      { workspaceId: "ws-1", id: "contact-1", accessScope: undefined },
      { firstName: "Jane", lastName: "Doe" },
    )
    expect(setNumberMock).not.toHaveBeenCalled()
  })

  test("accessScope is forwarded to findByIdOrFail", async () => {
    const accessScope = { restrictToAssignedUserId: "user-1" }

    await contactProfileRefreshService.refresh(refreshInput({ accessScope }))

    expect(findByIdOrFailMock).toHaveBeenCalledWith(
      expect.objectContaining({ accessScope }),
    )
  })

  test("name filled between fetch and write → skipped/profileComplete, no update, uploaded avatar discarded, no cooldown", async () => {
    // findByIdOrFailMock (top-of-function eligibility read) still sees the
    // nameless contact from `beforeEach`. The ATOMIC conditional write
    // (`contactService.updateIfProfileNameEmpty`) is what actually closes
    // this race in production — simulated here by making it match zero
    // rows, exactly as the real UPDATE would if a name landed WHILE
    // `fetchProfile` was in flight (an operator edit, or a concurrent
    // refresh): the WHERE clause's name-empty predicate simply no longer
    // matches, so no row updates and `updateIfProfileNameEmpty` resolves
    // `undefined`.
    updateIfProfileNameEmptyMock.mockResolvedValueOnce(undefined)
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      avatar: "public/space/ws-1/avatars/new",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result).toEqual({ status: "skipped", reason: "profileComplete" })
    expect(updateIfProfileNameEmptyMock).toHaveBeenCalledTimes(1)
    expect(deleteObjectMock).toHaveBeenCalledWith(
      "public/space/ws-1/avatars/new",
    )
    expect(setNumberMock).not.toHaveBeenCalled()
  })
})

// ─── service.ts: channelApi locale/timezone normalization + language write ─
//
// Owner requirement: a channelApi refresh must persist the SAME full field
// set, with the SAME normalization (finalizeContactProfile), as the
// contact-creation path — minus phoneHint/fallbackLocale (the contact
// already exists, so a guess must never overwrite real stored data) — and
// derive ContactInbox.language the same way, writing it only when the
// inbox's current language is empty/null.
// See .superpowers/sdd/2026-08-31-messenger-ctm-profile-backfill/final-fix-report.md
// "Full-profile refresh (owner request)".

describe("contactProfileRefreshService.refresh — channelApi locale/timezone normalization", () => {
  test("fetched locale is written as the finalizeContactProfile-normalized value", async () => {
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      locale: "VI-vn",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result.status).toBe("updated")
    expect(updateIfProfileNameEmptyMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ locale: "vi_VN" }),
    )
  })

  test("fetched timezone is normalized the same way (offset → IANA zone)", async () => {
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      timezone: "+07:00",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result.status).toBe("updated")
    expect(updateIfProfileNameEmptyMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ timezone: "Asia/Bangkok" }),
    )
  })

  test("profile without locale/timezone → those columns are untouched (absent from the update payload)", async () => {
    const fetchProfile = vi.fn(async () => ({ firstName: "Jane" }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result.status).toBe("updated")
    const [, writtenUpdate] = updateIfProfileNameEmptyMock.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
    ]
    expect(writtenUpdate).toEqual({ firstName: "Jane" })
    expect("locale" in writtenUpdate).toBe(false)
    expect("timezone" in writtenUpdate).toBe(false)
  })

  test("no phoneHint/fallback behaviour: a profile with a name but no locale must not invent locale/timezone", async () => {
    // No `sourceId`/phone-derivable field is fed into normalization here —
    // this proves the refresh path never wires a phoneHint or fallbackLocale
    // the way contact-creation does.
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      lastName: "Doe",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result.status).toBe("updated")
    expect(updateIfProfileNameEmptyMock).toHaveBeenCalledWith(
      expect.anything(),
      { firstName: "Jane", lastName: "Doe" },
    )
  })

  test("payload source: finalization never runs — raw locale/timezone are never fed to updateIfProfileNameEmpty", async () => {
    // `payload` always strips locale/timezone/gender before reaching the
    // service (`pickPayloadNameFields`) — this asserts the service itself
    // also never invokes normalization for a payload-sourced update, so
    // even a caller that skipped the worker's picker cannot leak raw values.
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      locale: "VI-vn",
      timezone: "+07:00",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ source: "payload", fetchProfile }),
    )

    expect(result.status).toBe("updated")
    expect(updateIfProfileNameEmptyMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ locale: "VI-vn", timezone: "+07:00" }),
    )
    expect(updateLanguageIfEmptyMock).not.toHaveBeenCalled()
  })

  test("blank channel timezone alongside a locale → locale is written, timezone is NOT (never falls back to a locale-region-derived value)", async () => {
    // `finalizeContactProfile` would derive Asia/Ho_Chi_Minh from the
    // vi_VN region when its own `timezone` input is blank — that fallback
    // is correct at contact-creation time (no timezone at all yet) but
    // wrong here: the channel DID return a `timezone` field, it was just
    // blank, so per the strict "only fields the channel returned" reading
    // nothing should be written for it.
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      locale: "vi_VN",
      timezone: "   ",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result.status).toBe("updated")
    const [, writtenUpdate] = updateIfProfileNameEmptyMock.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
    ]
    expect(writtenUpdate.locale).toBe("vi_VN")
    expect("timezone" in writtenUpdate).toBe(false)
  })

  test("locale present, no timezone key at all → timezone is never persisted", async () => {
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      locale: "vi_VN",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result.status).toBe("updated")
    const [, writtenUpdate] = updateIfProfileNameEmptyMock.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
    ]
    expect(writtenUpdate.locale).toBe("vi_VN")
    expect("timezone" in writtenUpdate).toBe(false)
  })

  test("adversarial: a phone-like sourceId never seeds a phone-derived locale/timezone (no phoneHint wiring exists)", async () => {
    // The profile carries no `locale`/`timezone` at all, but `sourceId`
    // looks exactly like a phone number a `phoneHint` COULD resolve to a
    // real locale/timezone at contact-creation time. The refresh path never
    // threads any field into `finalizeContactProfile`'s `phoneHint` option,
    // so this must come back with nothing invented, regardless of how
    // phone-like the identifier looks.
    const fetchProfile = vi.fn(async () => ({
      sourceId: "+14155552671",
      firstName: "Jane",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }),
    )

    expect(result.status).toBe("updated")
    const [, writtenUpdate] = updateIfProfileNameEmptyMock.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
    ]
    expect(writtenUpdate).toEqual({ firstName: "Jane" })
    expect("locale" in writtenUpdate).toBe(false)
    expect("timezone" in writtenUpdate).toBe(false)
  })
})

describe("contactProfileRefreshService.refresh — ContactInbox.language write", () => {
  test("inbox language empty + fetched locale → updateLanguageIfEmpty called with the derived language", async () => {
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      locale: "vi_VN",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({
        contactInbox: { ...CONTACT_INBOX, language: null },
        fetchProfile,
      }),
    )

    expect(result).toMatchObject({ status: "updated", language: "vi" })
    expect(updateLanguageIfEmptyMock).toHaveBeenCalledTimes(1)
    expect(updateLanguageIfEmptyMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "contact-1",
      contactInboxId: "inbox-1",
      language: "vi",
    })
  })

  test("inbox already has a language → updateLanguageIfEmpty is NOT called (in-memory fast path)", async () => {
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      locale: "vi_VN",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({
        contactInbox: { ...CONTACT_INBOX, language: "en" },
        fetchProfile,
      }),
    )

    expect(result.status).toBe("updated")
    expect(updateLanguageIfEmptyMock).not.toHaveBeenCalled()
  })

  test("updateLanguageIfEmpty rejects → result is still updated, warn logged, never thrown", async () => {
    updateLanguageIfEmptyMock.mockRejectedValueOnce(new Error("db down"))
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      locale: "vi_VN",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({
        contactInbox: { ...CONTACT_INBOX, language: null },
        fetchProfile,
      }),
    )

    expect(result.status).toBe("updated")
    expect(warnMock).toHaveBeenCalled()
  })

  test("updateLanguageIfEmpty resolves undefined (lost the race — a concurrent write already set the language) → no clobber attempted, result stays updated", async () => {
    // The WHERE-clause emptiness predicate inside the real
    // `updateLanguageIfEmpty` is what makes this race-safe — simulated here
    // by making it match zero rows, exactly as it would if an operator or
    // another job set `ContactInbox.language` WHILE this refresh was in
    // flight. There is no unconditional fallback write to reach for: the
    // service only ever calls the conditional method.
    updateLanguageIfEmptyMock.mockResolvedValueOnce(undefined)
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      locale: "vi_VN",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({
        contactInbox: { ...CONTACT_INBOX, language: null },
        fetchProfile,
      }),
    )

    expect(result.status).toBe("updated")
    expect(result).toHaveProperty("language", undefined)
    expect(updateLanguageIfEmptyMock).toHaveBeenCalledTimes(1)
    expect(warnMock).not.toHaveBeenCalled()
  })

  test("no locale/language returned by the channel → nothing derived, updateLanguageIfEmpty not called", async () => {
    const fetchProfile = vi.fn(async () => ({ firstName: "Jane" }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({
        contactInbox: { ...CONTACT_INBOX, language: null },
        fetchProfile,
      }),
    )

    expect(result.status).toBe("updated")
    expect(updateLanguageIfEmptyMock).not.toHaveBeenCalled()
  })

  test("name already present (skipped/profileComplete before any fetch) → updateLanguageIfEmpty never called", async () => {
    findByIdOrFailMock.mockResolvedValueOnce({
      firstName: "Jane",
      lastName: null,
      fullName: "Jane",
      displayName: "Jane",
      gender: "female",
    })
    const fetchProfile = vi.fn()

    const result = await contactProfileRefreshService.refresh(
      refreshInput({
        contactInbox: { ...CONTACT_INBOX, language: null },
        fetchProfile,
      }),
    )

    expect(result).toEqual({ status: "skipped", reason: "profileComplete" })
    expect(fetchProfile).not.toHaveBeenCalled()
    expect(updateLanguageIfEmptyMock).not.toHaveBeenCalled()
  })

  test("cooling down (skipped/coolingDown, no fetch) → updateLanguageIfEmpty never called", async () => {
    existsMock.mockResolvedValueOnce(true)
    const fetchProfile = vi.fn()

    const result = await contactProfileRefreshService.refresh(
      refreshInput({
        contactInbox: { ...CONTACT_INBOX, language: null },
        fetchProfile,
      }),
    )

    expect(result).toEqual({ status: "skipped", reason: "coolingDown" })
    expect(fetchProfile).not.toHaveBeenCalled()
    expect(updateLanguageIfEmptyMock).not.toHaveBeenCalled()
  })

  test("unavailable outcome (no usable name) → updateLanguageIfEmpty never called", async () => {
    const fetchProfile = vi.fn(async () => ({
      locale: "vi_VN",
      avatar: "public/space/ws-1/avatars/orphan",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({
        contactInbox: { ...CONTACT_INBOX, language: null },
        fetchProfile,
      }),
    )

    expect(result).toEqual({ status: "unavailable" })
    expect(updateLanguageIfEmptyMock).not.toHaveBeenCalled()
  })

  test("failed outcome (fetch throws) → updateLanguageIfEmpty never called", async () => {
    const fetchProfile = vi.fn(() => Promise.reject(new Error("graph error")))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({
        contactInbox: { ...CONTACT_INBOX, language: null },
        fetchProfile,
      }),
    )

    expect(result).toEqual({ status: "failed" })
    expect(updateLanguageIfEmptyMock).not.toHaveBeenCalled()
  })

  test("contact write fails (updateIfProfileNameEmpty throws) → failed, updateLanguageIfEmpty never called", async () => {
    updateIfProfileNameEmptyMock.mockRejectedValueOnce(new Error("db down"))
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      locale: "vi_VN",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({
        contactInbox: { ...CONTACT_INBOX, language: null },
        fetchProfile,
      }),
    )

    expect(result).toEqual({ status: "failed" })
    expect(updateLanguageIfEmptyMock).not.toHaveBeenCalled()
  })

  test("raced outcome (name filled concurrently) → updateLanguageIfEmpty never called", async () => {
    updateIfProfileNameEmptyMock.mockResolvedValueOnce(undefined)
    const fetchProfile = vi.fn(async () => ({
      firstName: "Jane",
      locale: "vi_VN",
    }))

    const result = await contactProfileRefreshService.refresh(
      refreshInput({
        contactInbox: { ...CONTACT_INBOX, language: null },
        fetchProfile,
      }),
    )

    expect(result).toEqual({ status: "skipped", reason: "profileComplete" })
    expect(updateLanguageIfEmptyMock).not.toHaveBeenCalled()
  })
})

// ─── service.ts: applyContactProfile ────────────────────────────────────

describe("applyContactProfile", () => {
  test("deletes the superseded managed avatar after the write", async () => {
    findByIdMock.mockResolvedValueOnce({
      avatar: "public/space/ws-1/avatars/old",
    })

    await applyContactProfile({
      workspaceId: "ws-1",
      contactId: "contact-1",
      update: { avatar: "public/space/ws-1/avatars/new" },
    })

    expect(updateMock).toHaveBeenCalledTimes(1)
    expect(deleteObjectMock).toHaveBeenCalledWith(
      "public/space/ws-1/avatars/old",
    )
  })

  test("leaves an external (unmanaged) avatar untouched", async () => {
    findByIdMock.mockResolvedValueOnce({
      avatar: "https://cdn.example.com/pic.jpg",
    })

    await applyContactProfile({
      workspaceId: "ws-1",
      contactId: "contact-1",
      update: { avatar: "public/space/ws-1/avatars/new" },
    })

    expect(deleteObjectMock).not.toHaveBeenCalled()
  })

  test("no avatar in the update → previous avatar is never looked up or deleted", async () => {
    await applyContactProfile({
      workspaceId: "ws-1",
      contactId: "contact-1",
      update: { firstName: "Jane" },
    })

    expect(findByIdMock).not.toHaveBeenCalled()
    expect(deleteObjectMock).not.toHaveBeenCalled()
  })

  test("unchanged avatar path → not deleted", async () => {
    findByIdMock.mockResolvedValueOnce({
      avatar: "public/space/ws-1/avatars/same",
    })

    await applyContactProfile({
      workspaceId: "ws-1",
      contactId: "contact-1",
      update: { avatar: "public/space/ws-1/avatars/same" },
    })

    expect(deleteObjectMock).not.toHaveBeenCalled()
  })

  test("no previous avatar → nothing to delete", async () => {
    findByIdMock.mockResolvedValueOnce(undefined)

    await applyContactProfile({
      workspaceId: "ws-1",
      contactId: "contact-1",
      update: { avatar: "public/space/ws-1/avatars/new" },
    })

    expect(deleteObjectMock).not.toHaveBeenCalled()
  })

  test("uploader.deleteObject failure is swallowed and does not throw", async () => {
    findByIdMock.mockResolvedValueOnce({
      avatar: "public/space/ws-1/avatars/old",
    })
    deleteObjectMock.mockRejectedValueOnce(new Error("s3 down"))

    await expect(
      applyContactProfile({
        workspaceId: "ws-1",
        contactId: "contact-1",
        update: { avatar: "public/space/ws-1/avatars/new" },
      }),
    ).resolves.toBeDefined()
    expect(warnMock).toHaveBeenCalled()
  })

  test("forwards accessScope to findById and update", async () => {
    const accessScope = { restrictToAssignedUserId: "user-1" }
    findByIdMock.mockResolvedValueOnce({
      avatar: "public/space/ws-1/avatars/old",
    })

    await applyContactProfile({
      workspaceId: "ws-1",
      contactId: "contact-1",
      accessScope,
      update: { avatar: "public/space/ws-1/avatars/new" },
    })

    expect(findByIdMock).toHaveBeenCalledWith(
      expect.objectContaining({ accessScope }),
    )
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({ accessScope }),
      expect.anything(),
    )
  })

  test("returns the updated contact on a successful unconditional write", async () => {
    const result = await applyContactProfile({
      workspaceId: "ws-1",
      contactId: "contact-1",
      update: { firstName: "Jane" },
    })

    expect(result).toEqual({
      id: "contact-1",
      workspaceId: "ws-1",
      firstName: "Jane",
    })
  })
})

// ─── service.ts: applyContactProfileIfNameEmpty ─────────────────────────

describe("applyContactProfileIfNameEmpty", () => {
  test("routes through contactService.updateIfProfileNameEmpty, not update", async () => {
    await applyContactProfileIfNameEmpty({
      workspaceId: "ws-1",
      contactId: "contact-1",
      update: { firstName: "Jane" },
    })

    expect(updateIfProfileNameEmptyMock).toHaveBeenCalledTimes(1)
    expect(updateMock).not.toHaveBeenCalled()
  })

  test("zero rows matched → undefined, no avatar cleanup (nothing was superseded)", async () => {
    updateIfProfileNameEmptyMock.mockResolvedValueOnce(undefined)
    findByIdMock.mockResolvedValueOnce({
      avatar: "public/space/ws-1/avatars/old",
    })

    const result = await applyContactProfileIfNameEmpty({
      workspaceId: "ws-1",
      contactId: "contact-1",
      update: { avatar: "public/space/ws-1/avatars/new" },
    })

    expect(result).toBeUndefined()
    expect(deleteObjectMock).not.toHaveBeenCalled()
  })
})

describe("contactProfileRefreshService.refresh: missing details of a named contact", () => {
  const named = {
    firstName: "Jane",
    lastName: null,
    fullName: "Jane",
    displayName: "Jane",
    gender: null,
    locale: null,
    timezone: null,
  }
  const filled = { id: "contact-1", ...named, gender: "female" }

  const refreshNamed = (
    fetchProfile: () => Promise<unknown>,
    overrides: Record<string, unknown> = {},
  ) =>
    contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile, ...overrides }) as never,
    )

  beforeEach(() => {
    findByIdOrFailMock.mockResolvedValue(named)
    fillEmptyProfileDetailsMock.mockResolvedValue(filled)
  })

  test("writes only the normalized details, without the avatar or the name", async () => {
    const fetchProfile = vi.fn(async () => ({
      sourceId: "psid-1",
      firstName: "Other",
      gender: "female",
      locale: "vi_VN",
      timezone: "+07:00",
    }))

    await expect(refreshNamed(fetchProfile)).resolves.toEqual({
      status: "updated",
      contact: filled,
      language: "vi",
    })

    expect(fetchProfile).toHaveBeenCalledWith({ includeAvatar: false })
    expect(fillEmptyProfileDetailsMock).toHaveBeenCalledWith(
      { workspaceId: "ws-1", id: "contact-1", accessScope: undefined },
      { gender: "female", locale: "vi_VN", timezone: "Asia/Bangkok" },
    )
    expect(updateLanguageIfEmptyMock).toHaveBeenCalledWith(
      expect.objectContaining({ contactInboxId: "inbox-1", language: "vi" }),
    )
    expect(updateIfProfileNameEmptyMock).not.toHaveBeenCalled()
  })

  test.each([
    ["gender", { gender: "unknown" }],
    ["locale", { locale: "vi_VN" }],
    ["timezone", { timezone: "Asia/Bangkok" }],
  ])("one known detail (%s) is enough to ask nothing", async (_field, known) => {
    findByIdOrFailMock.mockResolvedValue({ ...named, ...known })
    const fetchProfile = vi.fn()

    await expect(refreshNamed(fetchProfile)).resolves.toEqual({
      status: "skipped",
      reason: "profileComplete",
    })
    expect(fetchProfile).not.toHaveBeenCalled()
  })

  test("another channel is left alone", async () => {
    const fetchProfile = vi.fn()

    await expect(
      refreshNamed(fetchProfile, {
        contactInbox: { ...CONTACT_INBOX, channel: "zalo" },
      }),
    ).resolves.toEqual({ status: "skipped", reason: "profileComplete" })
    expect(fetchProfile).not.toHaveBeenCalled()
  })

  test("writes nothing when the channel still returns only a name", async () => {
    await expect(
      refreshNamed(async () => ({ sourceId: "psid-1", firstName: "Jane" })),
    ).resolves.toEqual({ status: "unavailable" })

    expect(fillEmptyProfileDetailsMock).not.toHaveBeenCalled()
  })

  test("an operator edit during the lookup wins", async () => {
    fillEmptyProfileDetailsMock.mockResolvedValue(undefined)

    await expect(
      refreshNamed(async () => ({ sourceId: "psid-1", gender: "female" })),
    ).resolves.toEqual({ status: "skipped", reason: "profileComplete" })
    expect(updateLanguageIfEmptyMock).not.toHaveBeenCalled()
  })

  test("a failed lookup is only logged: no Error Log row, no cooldown", async () => {
    await expect(
      refreshNamed(() => Promise.reject(new Error("graph down"))),
    ).resolves.toEqual({ status: "failed" })

    expect(warnMock).toHaveBeenCalledTimes(1)
    expect(logProviderErrorForChannelMock).not.toHaveBeenCalled()
    expect(setNumberMock).not.toHaveBeenCalled()
  })
})

describe("contactProfileRefreshService.refresh: guessed names corrected by the lookup that already runs", () => {
  // A coexist import cut "Nagy Laszlo Bence" at the first space; the channel's own
  // parts differ.
  const guessed = {
    firstName: "Nagy",
    lastName: "Laszlo Bence",
    displayName: "Nagy Laszlo Bence",
    fullName: "Nagy Laszlo Bence",
    gender: null,
    locale: null,
    timezone: null,
  }
  const channel = {
    sourceId: "psid-1",
    firstName: "Bence",
    lastName: "Nagy",
    displayName: "Nagy Laszlo Bence",
    gender: "female",
  }
  const corrected = { id: "contact-1", firstName: "Bence", lastName: "Nagy" }

  beforeEach(() => {
    findByIdOrFailMock.mockResolvedValue(guessed)
    fillEmptyProfileDetailsMock.mockResolvedValue({
      ...corrected,
      gender: "female",
    })
    updateProfileUnlessNamesEditedMock.mockResolvedValue(corrected)
  })

  test("writes only the names, guessedOnly, from the one lookup that fills the details", async () => {
    const fetchProfile = vi.fn(async () => channel)

    const result = await contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }) as never,
    )

    expect(fetchProfile).toHaveBeenCalledTimes(1)
    expect(fetchProfile).toHaveBeenCalledWith({ includeAvatar: false })
    expect(updateProfileUnlessNamesEditedMock).toHaveBeenCalledWith(
      { workspaceId: "ws-1", id: "contact-1" },
      {
        update: {
          firstName: "Bence",
          lastName: "Nagy",
          displayName: "Nagy Laszlo Bence",
        },
        mode: "guessedOnly",
        guardInWhere: true,
      },
    )
    expect(result).toMatchObject({ status: "updated" })
    expect(fillEmptyProfileDetailsMock).toHaveBeenCalledTimes(1)
  })

  test("still reports the corrected contact when the channel gave no details", async () => {
    await expect(
      contactProfileRefreshService.refresh(
        refreshInput({
          fetchProfile: async () => ({ ...channel, gender: undefined }),
        }) as never,
      ),
    ).resolves.toEqual({ status: "updated", contact: corrected })
    expect(fillEmptyProfileDetailsMock).not.toHaveBeenCalled()
  })

  test("a contact whose parts are not a guess is not written", async () => {
    findByIdOrFailMock.mockResolvedValue({
      ...guessed,
      firstName: "Bence",
      lastName: "Nagy",
    })

    await contactProfileRefreshService.refresh(
      refreshInput({
        fetchProfile: async () => channel,
      }) as never,
    )

    expect(updateProfileUnlessNamesEditedMock).not.toHaveBeenCalled()
  })

  test("a lost race (the guard no longer matches) leaves the details fill to go on", async () => {
    updateProfileUnlessNamesEditedMock.mockResolvedValue(undefined)

    await expect(
      contactProfileRefreshService.refresh(
        refreshInput({
          fetchProfile: async () => channel,
        }) as never,
      ),
    ).resolves.toMatchObject({ status: "updated" })
    expect(fillEmptyProfileDetailsMock).toHaveBeenCalledTimes(1)
  })
})

describe("contactProfileRefreshService.refresh: full name of a named contact", () => {
  const withoutFullName = {
    firstName: "Bence",
    lastName: "Nagy",
    fullName: "Bence Nagy",
    displayName: null,
    gender: "female",
    locale: null,
    timezone: null,
  }
  const channelProfile = {
    sourceId: "psid-1",
    firstName: "Bence",
    lastName: "Nagy",
    displayName: "Nagy Laszlo Bence",
  }
  const written = { id: "contact-1", displayName: "Nagy Laszlo Bence" }
  const claimKey = "contact-profile-refresh:full-name:inbox-1"

  const refreshWith = (fetchProfile: () => Promise<unknown>) =>
    contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile }) as never,
    )

  beforeEach(() => {
    findByIdOrFailMock.mockResolvedValue(withoutFullName)
    updateProfileUnlessNamesEditedMock.mockResolvedValue(written)
  })

  test("claim free: one lookup, one notEdited names write, no avatar", async () => {
    const fetchProfile = vi.fn(async () => channelProfile)

    await expect(refreshWith(fetchProfile)).resolves.toEqual({
      status: "updated",
      contact: written,
    })

    expect(setNumberIfNotExistsMock).toHaveBeenCalledWith(
      claimKey,
      expect.any(Number),
      86_400,
    )
    expect(fetchProfile).toHaveBeenCalledTimes(1)
    expect(fetchProfile).toHaveBeenCalledWith({ includeAvatar: false })
    expect(updateProfileUnlessNamesEditedMock).toHaveBeenCalledTimes(1)
    expect(updateProfileUnlessNamesEditedMock).toHaveBeenCalledWith(
      { workspaceId: "ws-1", id: "contact-1" },
      {
        update: {
          firstName: "Bence",
          lastName: "Nagy",
          displayName: "Nagy Laszlo Bence",
        },
        mode: "notEdited",
        guardInWhere: true,
      },
    )
    expect(updateIfProfileNameEmptyMock).not.toHaveBeenCalled()
  })

  test("claim held: skipped without any lookup", async () => {
    setNumberIfNotExistsMock.mockResolvedValue(false)
    const fetchProfile = vi.fn()

    await expect(refreshWith(fetchProfile)).resolves.toEqual({
      status: "skipped",
      reason: "profileComplete",
    })
    expect(fetchProfile).not.toHaveBeenCalled()
  })

  test("Redis error on the claim: skipped without any lookup", async () => {
    setNumberIfNotExistsMock.mockRejectedValue(new Error("redis down"))
    const fetchProfile = vi.fn()

    await expect(refreshWith(fetchProfile)).resolves.toEqual({
      status: "skipped",
      reason: "profileComplete",
    })
    expect(fetchProfile).not.toHaveBeenCalled()
    expect(warnMock).toHaveBeenCalled()
  })

  test("a stored full name: no claim, no lookup", async () => {
    findByIdOrFailMock.mockResolvedValue({
      ...withoutFullName,
      displayName: "Nagy Laszlo Bence",
    })
    const fetchProfile = vi.fn()

    await expect(refreshWith(fetchProfile)).resolves.toEqual({
      status: "skipped",
      reason: "profileComplete",
    })
    expect(setNumberIfNotExistsMock).not.toHaveBeenCalled()
    expect(fetchProfile).not.toHaveBeenCalled()
  })

  test("a channel that gives no full name: no claim, no lookup", async () => {
    const fetchProfile = vi.fn()

    await expect(
      contactProfileRefreshService.refresh(
        refreshInput({
          fetchProfile,
          contactInbox: { ...CONTACT_INBOX, channel: "telegram" },
        }) as never,
      ),
    ).resolves.toMatchObject({ status: "skipped" })
    expect(setNumberIfNotExistsMock).not.toHaveBeenCalled()
    expect(fetchProfile).not.toHaveBeenCalled()
  })

  test("names a member edited are not written: the guarded write matches nothing and the lookup reports no change", async () => {
    updateProfileUnlessNamesEditedMock.mockResolvedValue(undefined)

    await expect(refreshWith(async () => channelProfile)).resolves.toEqual({
      status: "unavailable",
    })
    expect(updateProfileUnlessNamesEditedMock).toHaveBeenCalledTimes(1)
    expect(fillEmptyProfileDetailsMock).not.toHaveBeenCalled()
  })

  test("late details and a missing full name together make one lookup and one names write", async () => {
    findByIdOrFailMock.mockResolvedValue({ ...withoutFullName, gender: null })
    fillEmptyProfileDetailsMock.mockResolvedValue({
      ...written,
      gender: "female",
    })
    const fetchProfile = vi.fn(async () => ({
      ...channelProfile,
      gender: "female",
    }))

    await expect(refreshWith(fetchProfile)).resolves.toMatchObject({
      status: "updated",
    })

    expect(fetchProfile).toHaveBeenCalledTimes(1)
    expect(updateProfileUnlessNamesEditedMock).toHaveBeenCalledTimes(1)
    expect(fillEmptyProfileDetailsMock).toHaveBeenCalledTimes(1)
    // The full-name reason applies, so the daily claim is spent even though
    // late details are missing too.
    expect(setNumberIfNotExistsMock).toHaveBeenCalledWith(
      claimKey,
      expect.any(Number),
      86_400,
    )
  })

  test("late details and a missing full name together, claim held: skipped without any lookup", async () => {
    findByIdOrFailMock.mockResolvedValue({ ...withoutFullName, gender: null })
    setNumberIfNotExistsMock.mockResolvedValue(false)
    const fetchProfile = vi.fn()

    await expect(refreshWith(fetchProfile)).resolves.toEqual({
      status: "skipped",
      reason: "profileComplete",
    })
    expect(fetchProfile).not.toHaveBeenCalled()
  })

  test("late details alone (full name stored) look up without spending the claim", async () => {
    findByIdOrFailMock.mockResolvedValue({
      ...withoutFullName,
      displayName: "Nagy Laszlo Bence",
      gender: null,
    })
    fillEmptyProfileDetailsMock.mockResolvedValue({
      ...written,
      gender: "female",
    })
    const fetchProfile = vi.fn(async () => ({
      ...channelProfile,
      gender: "female",
    }))

    await refreshWith(fetchProfile)

    expect(fetchProfile).toHaveBeenCalledTimes(1)
    expect(setNumberIfNotExistsMock).not.toHaveBeenCalled()
  })

  test("a channel without a full name for the contact writes nothing", async () => {
    const fetchProfile = async () => ({
      sourceId: "psid-1",
      firstName: "Bence",
    })

    await expect(refreshWith(fetchProfile)).resolves.toEqual({
      status: "unavailable",
    })
    expect(updateProfileUnlessNamesEditedMock).not.toHaveBeenCalled()
  })

  test("a failed lookup is only logged: no Error Log row, no cooldown", async () => {
    await expect(
      refreshWith(() => Promise.reject(new Error("graph down"))),
    ).resolves.toEqual({ status: "failed" })

    expect(warnMock).toHaveBeenCalledTimes(1)
    expect(logProviderErrorForChannelMock).not.toHaveBeenCalled()
    expect(setNumberMock).not.toHaveBeenCalled()
  })
})

describe("contactProfileRefreshService.refresh: explicit refresh", () => {
  const named = {
    firstName: "Bence",
    lastName: "Nagy",
    displayName: null,
    fullName: "Bence Nagy",
    avatar: "public/space/ws-1/avatars/old",
    gender: "female",
    locale: "vi_VN",
    timezone: null,
  }
  const channel = {
    sourceId: "psid-1",
    firstName: "Bence",
    lastName: "Nagy",
    displayName: "Nagy Laszlo Bence",
    avatar: "public/space/ws-1/avatars/new",
    gender: "male",
    locale: "en_US",
    timezone: "+07:00",
  }
  const written = {
    id: "contact-1",
    fullName: "Nagy Laszlo Bence",
    avatar: "public/space/ws-1/avatars/new",
  }

  const refreshExplicitly = (
    fetchProfile: () => Promise<unknown>,
    overrides: Record<string, unknown> = {},
  ) =>
    contactProfileRefreshService.refresh(
      refreshInput({ fetchProfile, mode: "explicit", ...overrides }) as never,
    )

  beforeEach(() => {
    findByIdOrFailMock.mockResolvedValue(named)
    findByIdMock.mockResolvedValue(named)
    updateProfileUnlessNamesEditedMock.mockResolvedValue(written)
  })

  test("looks a named, complete contact up and writes through the guarded write", async () => {
    const fetchProfile = vi.fn(async () => channel)

    await expect(refreshExplicitly(fetchProfile)).resolves.toEqual({
      status: "updated",
      contact: written,
      language: "vi",
    })

    // The picture is wanted, so the lookup is not the avatar-less one.
    expect(fetchProfile).toHaveBeenCalledWith()
    expect(updateProfileUnlessNamesEditedMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "contact-1" }),
      {
        update: expect.objectContaining({
          firstName: "Bence",
          lastName: "Nagy",
          displayName: "Nagy Laszlo Bence",
        }),
        mode: "notEdited",
        // `seen` was read before the lookup: the write replaces the picture
        // only while it is still the stored one.
        avatar: {
          value: "public/space/ws-1/avatars/new",
          seen: "public/space/ws-1/avatars/old",
        },
      },
    )
    expect(updateIfProfileNameEmptyMock).not.toHaveBeenCalled()
  })

  test("a successful lookup starts the cooldown, so a repeated call does not call the channel again", async () => {
    await refreshExplicitly(async () => channel)

    expect(setNumberMock).toHaveBeenCalledTimes(1)
    expect(setNumberMock).toHaveBeenCalledWith(
      "contact-profile-refresh:cooldown:inbox-1",
      expect.any(Number),
      300,
    )
  })

  test("a write that matched nothing starts no cooldown", async () => {
    updateProfileUnlessNamesEditedMock.mockResolvedValue(undefined)

    await refreshExplicitly(async () => channel)

    expect(setNumberMock).not.toHaveBeenCalled()
  })

  test("deletes the avatar object it superseded", async () => {
    await refreshExplicitly(async () => channel)

    expect(deleteObjectMock).toHaveBeenCalledWith(
      "public/space/ws-1/avatars/old",
    )
  })

  test("keeps the stored avatar object when the profile carries no picture", async () => {
    const { avatar: _omitted, ...withoutAvatar } = channel
    updateProfileUnlessNamesEditedMock.mockResolvedValue({
      ...written,
      avatar: "public/space/ws-1/avatars/old",
    })

    await refreshExplicitly(async () => withoutAvatar)

    expect(deleteObjectMock).not.toHaveBeenCalled()
  })

  test("keeps a picture a member uploaded and discards the one just fetched", async () => {
    const handSet = "public/space/ws-1/contacts/contact-1/avatar/abc"
    findByIdOrFailMock.mockResolvedValue({ ...named, avatar: handSet })

    await refreshExplicitly(async () => channel)

    const [, { avatar }] = updateProfileUnlessNamesEditedMock.mock.calls[0]
    expect(avatar).toBeUndefined()
    expect(deleteObjectMock).toHaveBeenCalledTimes(1)
    expect(deleteObjectMock).toHaveBeenCalledWith(
      "public/space/ws-1/avatars/new",
    )
  })

  test("a picture stored while the lookup ran is kept, and the one just fetched is discarded", async () => {
    updateProfileUnlessNamesEditedMock.mockResolvedValue({
      ...written,
      avatar: "public/space/ws-1/avatars/concurrent",
    })

    await expect(refreshExplicitly(async () => channel)).resolves.toMatchObject(
      { status: "updated" },
    )

    expect(deleteObjectMock).toHaveBeenCalledTimes(1)
    expect(deleteObjectMock).toHaveBeenCalledWith(
      "public/space/ws-1/avatars/new",
    )
  })

  test("discards the fetched avatar when the write does not land", async () => {
    updateProfileUnlessNamesEditedMock.mockResolvedValue(undefined)

    await expect(refreshExplicitly(async () => channel)).resolves.toEqual({
      status: "skipped",
      reason: "profileComplete",
    })
    expect(deleteObjectMock).toHaveBeenCalledWith(
      "public/space/ws-1/avatars/new",
    )
    expect(deleteObjectMock).not.toHaveBeenCalledWith(
      "public/space/ws-1/avatars/old",
    )
  })

  test("a write error is recorded, starts the cooldown and discards the fetched avatar", async () => {
    updateProfileUnlessNamesEditedMock.mockRejectedValue(new Error("db down"))

    await expect(refreshExplicitly(async () => channel)).resolves.toEqual({
      status: "failed",
    })
    expect(logProviderErrorForChannelMock).toHaveBeenCalledTimes(1)
    expect(setNumberMock).toHaveBeenCalledTimes(1)
    expect(deleteObjectMock).toHaveBeenCalledWith(
      "public/space/ws-1/avatars/new",
    )
  })

  test("a failed lookup is recorded in the Error Log and starts the cooldown", async () => {
    await expect(
      refreshExplicitly(() => Promise.reject(new Error("graph down"))),
    ).resolves.toEqual({ status: "failed" })

    expect(logProviderErrorForChannelMock).toHaveBeenCalledTimes(1)
    expect(setNumberMock).toHaveBeenCalledTimes(1)
    expect(updateProfileUnlessNamesEditedMock).not.toHaveBeenCalled()
  })

  test("the cooldown after a failure still applies", async () => {
    existsMock.mockResolvedValue(true)
    const fetchProfile = vi.fn()

    await expect(refreshExplicitly(fetchProfile)).resolves.toEqual({
      status: "skipped",
      reason: "coolingDown",
    })
    expect(fetchProfile).not.toHaveBeenCalled()
  })

  test("a channel without an on-demand profile API is skipped before any read", async () => {
    const fetchProfile = vi.fn()

    await expect(
      refreshExplicitly(fetchProfile, {
        contactInbox: { ...CONTACT_INBOX, channel: "whatsapp" },
      }),
    ).resolves.toEqual({ status: "skipped", reason: "channelNotCapable" })
    expect(fetchProfile).not.toHaveBeenCalled()
    expect(findByIdOrFailMock).not.toHaveBeenCalled()
  })

  test("a profile with no usable name writes nothing, discards the avatar and starts the cooldown", async () => {
    await expect(
      refreshExplicitly(async () => ({
        sourceId: "psid-1",
        avatar: "public/space/ws-1/avatars/new",
      })),
    ).resolves.toEqual({ status: "unavailable" })

    expect(updateProfileUnlessNamesEditedMock).not.toHaveBeenCalled()
    expect(deleteObjectMock).toHaveBeenCalledWith(
      "public/space/ws-1/avatars/new",
    )
    expect(setNumberMock).toHaveBeenCalledTimes(1)
  })

  test("an automatic refresh of the same named contact still stops at profileComplete", async () => {
    findByIdOrFailMock.mockResolvedValue({
      ...named,
      displayName: "Bence Nagy",
      timezone: "+07:00",
    })
    const fetchProfile = vi.fn()

    await expect(
      contactProfileRefreshService.refresh(
        refreshInput({ fetchProfile }) as never,
      ),
    ).resolves.toEqual({ status: "skipped", reason: "profileComplete" })
    expect(fetchProfile).not.toHaveBeenCalled()
  })
})

describe("hasGuessedNames", () => {
  const stored = {
    firstName: "Nagy",
    lastName: "Laszlo Bence",
    displayName: "Nagy Laszlo Bence",
  }
  const channel = {
    firstName: "Bence",
    lastName: "Nagy",
    displayName: "Nagy Laszlo Bence",
  }

  test("a stored split that joins back into the full name, against other channel parts → true", () => {
    expect(hasGuessedNames(stored, channel)).toBe(true)
  })

  test.each([
    ["the channel gives the same parts", { ...channel, ...stored }],
    ["the channel's full name differs", { ...channel, displayName: "Other" }],
    ["the channel has no full name", { firstName: "Bence", lastName: "Nagy" }],
  ])("%s → false", (_label, names) => {
    expect(hasGuessedNames(stored, names)).toBe(false)
  })

  test("a stored split that does not join back into the full name is not a guess", () => {
    expect(hasGuessedNames({ ...stored, firstName: "Bob" }, channel)).toBe(
      false,
    )
  })

  test("a contact without a full name is never a guess", () => {
    expect(hasGuessedNames({ ...stored, displayName: null }, channel)).toBe(
      false,
    )
  })

  test("a channel that gives only one part is compared and written as a pair, so it is a guess", () => {
    expect(
      hasGuessedNames(stored, {
        firstName: "Bence",
        displayName: "Nagy Laszlo Bence",
      }),
    ).toBe(true)
  })

  test("a channel that gives only a full name has no parts to correct with", () => {
    expect(hasGuessedNames(stored, { displayName: "Nagy Laszlo Bence" })).toBe(
      false,
    )
  })

  test("a one-word name joins back into itself", () => {
    expect(
      hasGuessedNames(
        { firstName: "Bence", lastName: null, displayName: "Bence" },
        { firstName: "Tu", lastName: "An", displayName: "Bence" },
      ),
    ).toBe(true)
  })
})

describe("isHandSetAvatar", () => {
  test.each([
    ["an uploaded contact avatar", "public/space/1/contacts/2/avatar/3", true],
    ["a channel avatar object", "public/space/1/avatars/3", false],
    ["a channel URL", "https://cdn.example/contacts/2/avatar/3", false],
    ["no avatar", null, false],
  ])("%s → %s", (_label, avatar, expected) => {
    expect(isHandSetAvatar(avatar)).toBe(expected)
  })
})

describe("newestOnDemandInboxes", () => {
  test("keeps only on-demand-capable inboxes, most recent message first", () => {
    const inboxes = [
      { id: "wa", channel: "whatsapp", lastMessageAt: "2026-12-03" },
      { id: "old", channel: "messenger", lastMessageAt: "2026-12-01" },
      {
        id: "new",
        channel: "instagram",
        lastMessageAt: new Date("2026-12-02"),
      },
      { id: "never", channel: "messenger", lastMessageAt: null },
    ]

    expect(newestOnDemandInboxes(inboxes).map(({ id }) => id)).toEqual([
      "new",
      "old",
      "never",
    ])
  })

  test("leaves out a disconnected inbox, even the newest, and keeps one without inbox data", () => {
    const inboxes = [
      {
        id: "lost",
        channel: "messenger",
        lastMessageAt: "2026-12-03",
        inbox: { status: "disconnected" },
      },
      {
        id: "live",
        channel: "messenger",
        lastMessageAt: "2026-12-01",
        inbox: { status: "connected" },
      },
      { id: "unknown", channel: "instagram", lastMessageAt: "2026-11-01" },
    ]

    expect(newestOnDemandInboxes(inboxes).map(({ id }) => id)).toEqual([
      "live",
      "unknown",
    ])
    expect(newestOnDemandInboxes([inboxes[0]])).toEqual([])
  })

  test("is empty when the contact has no capable inbox", () => {
    expect(
      newestOnDemandInboxes([{ channel: "sms", lastMessageAt: null }]),
    ).toEqual([])
  })
})
