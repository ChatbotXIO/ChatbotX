// @vitest-environment node

import { describe, expect, test, vi } from "vitest"
import { messengerMessageTemplateRepository } from "../src/repositories/messenger-message-template/repository"

describe("messengerMessageTemplateRepository.listOverview", () => {
  test("reads the counts and the page in two statements, whatever the number of templates", async () => {
    const execute = vi.fn(() => Promise.resolve({ rows: [] }))

    await messengerMessageTemplateRepository.listOverview(
      {
        workspaceId: "ws-1",
        integrationMessengerId: "im-1",
        filter: "all",
        searchPattern: "%hi%",
        limit: 10,
        offset: 0,
      },
      { execute } as never,
    )

    expect(execute).toHaveBeenCalledTimes(2)
  })
})
