import type { EncryptedData } from "@chatbotx.io/encryption"
import { describe, expect, test, vi } from "vitest"
import { rotateConnectLinkBundleTokens } from "../scripts/rotate-connect-link-bundle-tokens"
import { connectLinkBundleTokenAad } from "../src/partials/connect-link"

const blob = (kid: string, text = kid): EncryptedData =>
  ({
    v: 1,
    kid,
    text,
    iv: "0".repeat(24),
    tag: "0".repeat(32),
  }) as unknown as EncryptedData

type Row = { id: string; tokenEncrypted: EncryptedData; workspaceId: string }

const row = (id: string, kid = "old"): Row => ({
  id,
  workspaceId: "ws-1",
  tokenEncrypted: blob(kid),
})

const setup = (rows: Row[]) => {
  const crypto = {
    decrypt: vi.fn(async (value: EncryptedData) => ({ token: value.text })),
    encrypt: vi.fn(async (value: unknown) =>
      blob("new", (value as { token: string }).token),
    ),
  }
  const repository = {
    compareAndSetToken: vi.fn(async () => true),
    listTokenRowsAfter: vi.fn(
      async ({ afterId, limit }: { afterId: string | null; limit: number }) =>
        rows.filter((r) => afterId === null || r.id > afterId).slice(0, limit),
    ),
  }
  return { crypto, repository }
}

describe("rotateConnectLinkBundleTokens", () => {
  test("re-encrypts the token under the AAD of its link and replaces it only while unchanged", async () => {
    const { crypto, repository } = setup([row("1")])

    const result = await rotateConnectLinkBundleTokens({
      activeKid: "new",
      crypto,
      dryRun: false,
      repository,
    })

    expect(result).toMatchObject({ rotated: 1, toRotate: 1, errors: 0 })
    expect(crypto.encrypt).toHaveBeenCalledWith(
      { token: "old" },
      connectLinkBundleTokenAad("ws-1", "1"),
    )
    expect(repository.compareAndSetToken).toHaveBeenCalledWith({
      id: "1",
      workspaceId: "ws-1",
      expected: blob("old"),
      tokenEncrypted: blob("new", "old"),
    })
  })

  test("skips tokens already under the active key", async () => {
    const { crypto, repository } = setup([row("1", "new")])

    const result = await rotateConnectLinkBundleTokens({
      activeKid: "new",
      crypto,
      dryRun: false,
      repository,
    })

    expect(result).toMatchObject({ scanned: 1, toRotate: 0, rotated: 0 })
    expect(repository.compareAndSetToken).not.toHaveBeenCalled()
  })

  test("a dry run counts but writes nothing", async () => {
    const { crypto, repository } = setup([row("1")])

    const result = await rotateConnectLinkBundleTokens({
      activeKid: "new",
      crypto,
      dryRun: true,
      repository,
    })

    expect(result.toRotate).toBe(1)
    expect(crypto.encrypt).not.toHaveBeenCalled()
    expect(repository.compareAndSetToken).not.toHaveBeenCalled()
  })

  test("a token re-keyed or turned off meanwhile is left alone and counted", async () => {
    const { crypto, repository } = setup([row("1")])
    repository.compareAndSetToken.mockResolvedValue(false)

    const result = await rotateConnectLinkBundleTokens({
      activeKid: "new",
      crypto,
      dryRun: false,
      repository,
    })

    expect(result).toMatchObject({ rotated: 0, skippedChanged: 1, errors: 0 })
  })

  test("one undecryptable row is counted and does not stop the rest", async () => {
    const { crypto, repository } = setup([row("1"), row("2")])
    crypto.decrypt.mockRejectedValueOnce(new Error("wrong key"))
    vi.spyOn(console, "error").mockImplementation(() => undefined)

    const result = await rotateConnectLinkBundleTokens({
      activeKid: "new",
      crypto,
      dryRun: false,
      repository,
    })

    expect(result).toMatchObject({ rotated: 1, errors: 1 })
  })

  test("walks every page by keyset", async () => {
    const rows = ["1", "2", "3", "4", "5"].map((id) => row(id))
    const { crypto, repository } = setup(rows)

    const result = await rotateConnectLinkBundleTokens({
      activeKid: "new",
      batchSize: 2,
      crypto,
      dryRun: false,
      repository,
    })

    expect(result.rotated).toBe(5)
    expect(
      repository.listTokenRowsAfter.mock.calls.map(([page]) => page.afterId),
    ).toEqual([null, "2", "4"])
  })
})
