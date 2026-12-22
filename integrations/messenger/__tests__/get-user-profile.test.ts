import { beforeEach, describe, expect, test, vi } from "vitest"

const mockGet = vi.hoisted(() => vi.fn())
const mockPutObject = vi.hoisted(() => vi.fn())

vi.mock("../src/exception", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/exception")>()
  return { ...actual, rescue: (_: string, fn: () => Promise<unknown>) => fn() }
})

vi.mock("../src/lib/http-client", () => ({
  facebookGraphClient: { get: mockGet },
}))

vi.mock("@chatbotx.io/utils/media-download", () => ({
  fetchMediaWithLimits: vi.fn(async () => ({
    bytes: new Uint8Array([1, 2, 3]),
    mimeType: "image/jpeg",
  })),
}))

const { HTTPError } = await import("ky")
const { MessengerAPIException } = await import("../src/exception")
const { contactHandlers } = await import("../src/handlers/contact")
const { getUserProfile } = await import("../src/apis/user")

const createProps = (sourceId = "user-123") =>
  ({
    data: { sourceId },
    ctx: {
      auth: {
        tokens: { accessToken: "test-access-token" },
        metadata: {
          version: "v23.0",
        },
      },
      uploader: { putObject: mockPutObject },
      storagePrefix: "workspace-1",
    },
  }) as never

const MIRRORED_AVATAR_PATH = /^public\/space\/workspace-1\/avatars\//

const USER_FIELDS =
  "name,first_name,last_name,profile_pic,locale,timezone,gender"
const PUBLIC_USER_FIELDS =
  "first_name,last_name,name,picture.height(480).width(480){url,is_silhouette}"
const PUBLIC_PAGE_FIELDS =
  "name,picture.height(480).width(480){url,is_silhouette}"

/** A Graph error the way the HTTP client throws it. */
const graphError = (code: number, message: string) =>
  new MessengerAPIException(
    message,
    400,
    code,
    undefined,
    undefined,
    Object.assign(
      new HTTPError(
        new Response(null, { status: 400 }),
        new Request("https://graph.facebook.com/v23.0/user-123"),
        {} as never,
      ),
      { data: { error: { code, message } } },
    ),
  )

const noProfileError = () =>
  graphError(100, "(#100) No profile available for this user.")

const calledFields = () =>
  mockGet.mock.calls.map(
    ([, options]) =>
      (options as { searchParams: { fields: string } }).searchParams.fields,
  )

describe("getUserProfile", () => {
  beforeEach(() => {
    mockGet.mockReset()
    // Public-profile fallback: no picture unless a test says otherwise.
    mockGet.mockResolvedValue({ id: "user-123" })
    mockPutObject.mockReset()
  })

  test("requests all supported profile fields", async () => {
    mockGet.mockResolvedValueOnce({ id: "user-123" })

    await getUserProfile(createProps())

    expect(mockGet).toHaveBeenCalledWith("v23.0/user-123", {
      headers: {
        Authorization: "Bearer test-access-token",
      },
      searchParams: { fields: USER_FIELDS },
      isExpectedError: expect.any(Function),
    })
  })

  test.each([
    [7, "+07:00"],
    [-3.5, "-03:30"],
    [0, "+00:00"],
    [undefined, undefined],
  ])("normalizes timezone %s", async (timezone, expected) => {
    mockGet.mockResolvedValueOnce({
      id: "user-123",
      first_name: "Ada",
      last_name: "Lovelace",
      locale: "en_US",
      timezone,
      gender: "MALE",
    })

    await expect(getUserProfile(createProps())).resolves.toMatchObject({
      sourceId: "user-123",
      firstName: "Ada",
      lastName: "Lovelace",
      locale: "en_US",
      timezone: expected,
      gender: "male",
    })
  })

  test.each([
    ["Vietnamese", "Nagy Laszlo Bence", "Bence", "Nagy"],
    ["Western", "Ada Lovelace", "Ada", "Lovelace"],
    ["Japanese", "山田 太郎", "太郎", "山田"],
    ["Korean", "김민준", "민준", "김"],
    ["one word", "Madonna", "Madonna", undefined],
  ])("returns the %s full name untouched next to the first and last name", async (_label, name, first_name, last_name) => {
    mockGet.mockResolvedValueOnce({
      id: "user-123",
      name,
      first_name,
      last_name,
      profile_pic: "https://cdn.example/avatar.jpg",
    })

    await expect(getUserProfile(createProps())).resolves.toMatchObject({
      firstName: first_name,
      lastName: last_name,
      displayName: name,
    })
    expect(mockGet).toHaveBeenCalledTimes(1)
  })

  test("leaves displayName out when Graph omits name", async () => {
    mockGet.mockResolvedValueOnce({
      id: "user-123",
      first_name: "Ada",
      last_name: "Lovelace",
      profile_pic: "https://cdn.example/avatar.jpg",
    })

    const result = await getUserProfile(createProps())

    expect(result).toMatchObject({ firstName: "Ada", lastName: "Lovelace" })
    expect(result.displayName).toBeUndefined()
  })

  test("drops unsupported gender values", async () => {
    mockGet.mockResolvedValueOnce({
      id: "user-123",
      gender: "custom",
    })

    await expect(getUserProfile(createProps())).resolves.toMatchObject({
      sourceId: "user-123",
      gender: undefined,
    })
  })
})

describe("getUserProfile public-profile fallback", () => {
  beforeEach(() => {
    mockGet.mockReset()
    mockPutObject.mockReset()
  })

  test("keeps the Messenger profile and skips the fallback when profile_pic exists", async () => {
    mockGet.mockResolvedValueOnce({
      id: "user-123",
      first_name: "Ada",
      profile_pic: "https://cdn.example/avatar.jpg",
    })

    const result = await getUserProfile(createProps())

    expect(mockGet).toHaveBeenCalledTimes(1)
    expect(result?.avatar).toMatch(MIRRORED_AVATAR_PATH)
  })

  test("uses the public picture for a commenter who never messaged the page", async () => {
    mockGet.mockRejectedValueOnce(noProfileError()).mockResolvedValueOnce({
      id: "user-123",
      first_name: "Ada",
      last_name: "Lovelace",
      name: "Ada Lovelace",
      picture: {
        data: { url: "https://cdn.example/public.jpg", is_silhouette: false },
      },
    })

    const result = await getUserProfile(createProps())

    expect(calledFields()).toEqual([USER_FIELDS, PUBLIC_USER_FIELDS])
    expect(result).toMatchObject({
      sourceId: "user-123",
      firstName: "Ada",
      lastName: "Lovelace",
    })
    expect(result?.avatar).toMatch(MIRRORED_AVATAR_PATH)
    expect(mockPutObject).toHaveBeenCalledTimes(1)
  })

  test("takes the full name from the public profile when Messenger has none", async () => {
    mockGet.mockRejectedValueOnce(noProfileError()).mockResolvedValueOnce({
      id: "user-123",
      first_name: "Bence",
      last_name: "Nagy",
      name: "Nagy Laszlo Bence",
    })

    await expect(getUserProfile(createProps())).resolves.toMatchObject({
      firstName: "Bence",
      lastName: "Nagy",
      displayName: "Nagy Laszlo Bence",
    })
  })

  test("keeps the Messenger full name over the public one", async () => {
    mockGet
      .mockResolvedValueOnce({
        id: "user-123",
        name: "Nagy Laszlo Bence",
        first_name: "Bence",
        last_name: "Nagy",
      })
      .mockResolvedValueOnce({ id: "user-123", name: "Public Name" })

    await expect(getUserProfile(createProps())).resolves.toMatchObject({
      displayName: "Nagy Laszlo Bence",
    })
  })

  test("does not store Facebook's default silhouette", async () => {
    mockGet.mockRejectedValueOnce(noProfileError()).mockResolvedValueOnce({
      id: "user-123",
      first_name: "Ada",
      picture: {
        data: {
          url: "https://cdn.example/silhouette.jpg",
          is_silhouette: true,
        },
      },
    })

    const result = await getUserProfile(createProps())

    expect(result?.avatar).toBeUndefined()
    expect(mockPutObject).not.toHaveBeenCalled()
  })

  test("retries with Page fields when the commenter is a Page", async () => {
    mockGet
      .mockRejectedValueOnce(noProfileError())
      .mockRejectedValueOnce(
        graphError(
          100,
          "(#100) Tried accessing nonexisting field (first_name) on node type (Page)",
        ),
      )
      .mockResolvedValueOnce({
        id: "user-123",
        name: "Some Page",
        picture: {
          data: { url: "https://cdn.example/page.jpg", is_silhouette: false },
        },
      })

    const result = await getUserProfile(createProps())

    expect(calledFields()).toEqual([
      USER_FIELDS,
      PUBLIC_USER_FIELDS,
      PUBLIC_PAGE_FIELDS,
    ])
    expect(result).toMatchObject({
      firstName: "Some Page",
      displayName: "Some Page",
    })
    expect(result?.avatar).toBeDefined()
  })

  test("rethrows the Messenger error when both lookups fail", async () => {
    const messengerError = noProfileError()
    mockGet
      .mockRejectedValueOnce(messengerError)
      .mockRejectedValueOnce(graphError(190, "Invalid token"))

    await expect(getUserProfile(createProps())).rejects.toBe(messengerError)
  })
})

describe("getContactProfilePicUrl", () => {
  beforeEach(() => {
    mockGet.mockReset()
    // Public-profile fallback: no picture unless a test says otherwise.
    mockGet.mockResolvedValue({ id: "user-123" })
    mockPutObject.mockReset()
  })

  test("returns the raw Graph profile picture URL without mirroring it", async () => {
    mockGet.mockResolvedValueOnce({
      id: "user-123",
      profile_pic: "https://cdn.example/avatar.jpg",
    })

    await expect(
      contactHandlers.getContactProfilePicUrl?.(createProps()),
    ).resolves.toBe("https://cdn.example/avatar.jpg")

    expect(mockGet).toHaveBeenCalledWith("v23.0/user-123", {
      headers: {
        Authorization: "Bearer test-access-token",
      },
      searchParams: { fields: USER_FIELDS },
      isExpectedError: expect.any(Function),
    })
    expect(mockPutObject).not.toHaveBeenCalled()
  })

  test("falls back to the public picture when profile_pic is unavailable", async () => {
    mockGet.mockRejectedValueOnce(noProfileError()).mockResolvedValueOnce({
      id: "user-123",
      picture: {
        data: { url: "https://cdn.example/public.jpg", is_silhouette: false },
      },
    })

    await expect(
      contactHandlers.getContactProfilePicUrl?.(createProps()),
    ).resolves.toBe("https://cdn.example/public.jpg")
    expect(mockPutObject).not.toHaveBeenCalled()
  })

  test("returns null when Graph has no profile picture", async () => {
    mockGet.mockResolvedValueOnce({ id: "user-123" })

    await expect(
      contactHandlers.getContactProfilePicUrl?.(createProps()),
    ).resolves.toBeNull()
  })
})
