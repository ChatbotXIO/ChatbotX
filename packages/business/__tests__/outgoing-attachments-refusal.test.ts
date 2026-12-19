import { describe, expect, test, vi } from "vitest"

vi.mock("@chatbotx.io/database/repositories", () => ({
  mediaLibraryFileRepository: {},
}))

import { assertChannelAcceptsAttachments } from "../src/message/outgoing-attachments"

const library = (size: number) => ({
  libraryFile: {
    path: "p",
    name: "big.bin",
    mimeType: "application/octet-stream",
    size,
  },
})

describe("assertChannelAcceptsAttachments wording", () => {
  test("names the 50 MiB File Manager limit as 50 MB", () => {
    expect(() =>
      assertChannelAcceptsAttachments({
        channel: "omnichannel",
        kind: "message",
        attachments: [library(50 * 1024 * 1024 + 1)],
      }),
    ).toThrow("over the 50 MB the omnichannel channel takes")
  })
})
