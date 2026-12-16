import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  clearDefault: vi.fn(),
  countByWorkspace: vi.fn(),
  findDefault: vi.fn(),
  delete: vi.fn(),
  findById: vi.fn(),
  insert: vi.fn(),
  isUniqueViolationError: vi.fn(() => false),
  list: vi.fn(),
  lockWorkspaceSnippets: vi.fn(),
  nextPosition: vi.fn(),
  setDefault: vi.fn(),
  update: vi.fn(),
}))

const tx = { kind: "tx" }

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    transaction: async (run: (client: typeof tx) => Promise<unknown>) =>
      await run(tx),
  },
  isUniqueViolationError: mocks.isUniqueViolationError,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  socialPostSnippetRepository: {
    clearDefault: mocks.clearDefault,
    countByWorkspace: mocks.countByWorkspace,
    findDefault: mocks.findDefault,
    delete: mocks.delete,
    findById: mocks.findById,
    insert: mocks.insert,
    list: mocks.list,
    lockWorkspaceSnippets: mocks.lockWorkspaceSnippets,
    nextPosition: mocks.nextPosition,
    setDefault: mocks.setDefault,
    update: mocks.update,
  },
}))
vi.mock("@chatbotx.io/redis", () => ({ invalidateCacheByTags: vi.fn() }))

const {
  MAX_POST_SNIPPETS_PER_WORKSPACE,
  composeSignedText,
  socialPostSnippetService,
} = await import("../src/social-post-snippet/service")

const snippet = {
  content: "— The Acme team",
  id: "1",
  isDefault: false,
  kind: "signature" as const,
  name: "Sign-off",
  position: 0,
}

describe("socialPostSnippetService", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.isUniqueViolationError.mockReturnValue(false)
    mocks.countByWorkspace.mockResolvedValue(0)
    mocks.nextPosition.mockResolvedValue(3)
  })

  test("creates a snippet at the end under the workspace lock", async () => {
    mocks.insert.mockResolvedValue(snippet)

    await socialPostSnippetService.create({
      content: snippet.content,
      kind: "signature",
      name: snippet.name,
      workspaceId: "ws-1",
    })

    expect(mocks.lockWorkspaceSnippets).toHaveBeenCalledWith("ws-1", tx)
    expect(mocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({ position: 3, workspaceId: "ws-1" }),
      tx,
    )
  })

  test("refuses past the cap", async () => {
    mocks.countByWorkspace.mockResolvedValue(MAX_POST_SNIPPETS_PER_WORKSPACE)

    await expect(
      socialPostSnippetService.create({
        content: "x",
        kind: "text",
        name: "n",
        workspaceId: "ws-1",
      }),
    ).rejects.toThrow("at most")
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  test("answers snippetNameTaken for a duplicate name on create and update", async () => {
    mocks.insert.mockResolvedValue(null)
    await expect(
      socialPostSnippetService.create({
        content: "x",
        kind: "text",
        name: "dup",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ code: "snippetNameTaken" })

    mocks.isUniqueViolationError.mockReturnValue(true)
    mocks.update.mockRejectedValue(new Error("duplicate key"))
    await expect(
      socialPostSnippetService.update({
        id: "1",
        name: "dup",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ code: "snippetNameTaken" })
  })

  test("update and delete answer not found for another workspace's id", async () => {
    mocks.update.mockResolvedValue(null)
    mocks.delete.mockResolvedValue(false)

    await expect(
      socialPostSnippetService.update({ id: "9", workspaceId: "ws-1" }),
    ).rejects.toMatchObject({ code: "notFound" })
    await expect(
      socialPostSnippetService.delete({ id: "9", workspaceId: "ws-1" }),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("lists with the workspace cap", async () => {
    mocks.list.mockResolvedValue([])

    await socialPostSnippetService.list({
      kind: "hashtags",
      workspaceId: "ws-1",
    })

    expect(mocks.list).toHaveBeenCalledWith({
      kind: "hashtags",
      limit: MAX_POST_SNIPPETS_PER_WORKSPACE,
      workspaceId: "ws-1",
    })
  })
})

describe("signature append", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("appends the signature once after a blank line", async () => {
    mocks.findById.mockResolvedValue(snippet)

    const signed = await socialPostSnippetService.appendSignature({
      maxLength: 5000,
      signatureId: "1",
      text: "Sale today  ",
      workspaceId: "ws-1",
    })

    expect(signed).toBe("Sale today\n\n— The Acme team")
    expect(signed.match(/The Acme team/g)).toHaveLength(1)
  })

  test("a post with no text becomes the signature alone", () => {
    expect(composeSignedText(null, "sig")).toBe("sig")
    expect(composeSignedText("   ", "sig")).toBe("sig")
  })

  test("refuses a snippet that is not a signature or not in the workspace", async () => {
    mocks.findById.mockResolvedValueOnce({ ...snippet, kind: "hashtags" })
    await expect(
      socialPostSnippetService.appendSignature({
        maxLength: 5000,
        signatureId: "1",
        text: "x",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ field: "signatureId" })

    mocks.findById.mockResolvedValueOnce(null)
    await expect(
      socialPostSnippetService.appendSignature({
        maxLength: 5000,
        signatureId: "2",
        text: "x",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ field: "signatureId" })
  })

  test("refuses text that would pass the limit with the signature", async () => {
    mocks.findById.mockResolvedValue(snippet)

    await expect(
      socialPostSnippetService.appendSignature({
        maxLength: 20,
        signatureId: "1",
        text: "A long text that is already close to it",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ field: "text" })
  })
})

describe("default signature", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("setting a default clears the previous one in one transaction", async () => {
    mocks.setDefault.mockResolvedValue(true)

    await expect(
      socialPostSnippetService.setDefaultSignature({
        snippetId: "1",
        workspaceId: "ws-1",
      }),
    ).resolves.toEqual({ snippetId: "1" })

    expect(mocks.lockWorkspaceSnippets).toHaveBeenCalledWith("ws-1", tx)
    expect(mocks.clearDefault).toHaveBeenCalledWith("ws-1", tx)
    expect(mocks.setDefault).toHaveBeenCalledWith(
      { id: "1", workspaceId: "ws-1" },
      tx,
    )
    expect(mocks.clearDefault.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setDefault.mock.invocationCallOrder[0] ?? 0,
    )
  })

  test("null clears the default and sets none", async () => {
    await socialPostSnippetService.setDefaultSignature({
      snippetId: null,
      workspaceId: "ws-1",
    })

    expect(mocks.clearDefault).toHaveBeenCalledWith("ws-1", tx)
    expect(mocks.setDefault).not.toHaveBeenCalled()
  })

  test("only a signature can be the default", async () => {
    mocks.setDefault.mockResolvedValue(false)
    mocks.findById.mockResolvedValue({ ...snippet, kind: "hashtags" })

    await expect(
      socialPostSnippetService.setDefaultSignature({
        snippetId: "1",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ field: "snippetId", httpStatusCode: 422 })
  })

  test("another workspace's snippet is not found", async () => {
    mocks.setDefault.mockResolvedValue(false)
    mocks.findById.mockResolvedValue(null)

    await expect(
      socialPostSnippetService.setDefaultSignature({
        snippetId: "1",
        workspaceId: "ws-2",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })

  test("a signature changed to another kind stops being the default", async () => {
    mocks.update.mockResolvedValue({ ...snippet, kind: "text" })

    await socialPostSnippetService.update({
      id: "1",
      kind: "text",
      workspaceId: "ws-1",
    })

    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({ isDefault: false, kind: "text" }),
    )
  })

  test("a new AI post gets the default when the caller sent none, and none for null", async () => {
    mocks.findDefault.mockResolvedValue({ ...snippet, isDefault: true })

    await expect(
      socialPostSnippetService.signatureForNewPost({
        signatureId: undefined,
        workspaceId: "ws-1",
      }),
    ).resolves.toBe(snippet.content)
    await expect(
      socialPostSnippetService.signatureForNewPost({
        signatureId: null,
        workspaceId: "ws-1",
      }),
    ).resolves.toBeNull()
    expect(mocks.findDefault).toHaveBeenCalledTimes(1)
  })

  test("deleting the default signature leaves no default", async () => {
    mocks.findDefault.mockResolvedValue(null)

    await expect(
      socialPostSnippetService.signatureForNewPost({
        signatureId: undefined,
        workspaceId: "ws-1",
      }),
    ).resolves.toBeNull()
  })
})
