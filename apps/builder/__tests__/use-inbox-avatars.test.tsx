// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { InboxAvatarResource } from "@/features/inboxes/schema/action"

type AvatarQuery = { input: { inboxIds: string[]; workspaceId: string } }
type AvatarResult = { data?: { data: InboxAvatarResource[] } }

const queriesSeen: AvatarQuery[][] = []
const results: { current: AvatarResult[] } = { current: [] }

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    inboxesAPI: {
      listInboxAvatarsAuthenticatedAPI: {
        queryOptions: (options: AvatarQuery) => options,
      },
    },
  },
}))

vi.mock("@tanstack/react-query", () => ({
  useQueries: ({
    combine,
    queries,
  }: {
    combine: (results: AvatarResult[]) => unknown
    queries: AvatarQuery[]
  }) => {
    queriesSeen.push(queries)
    return combine(results.current)
  },
}))

const { useInboxAvatars } = await import(
  "@/features/inboxes/hooks/use-inbox-avatars"
)

let root: Root | undefined
let container: HTMLDivElement | undefined
let avatars: Map<string, InboxAvatarResource> | undefined

function Probe({ inboxIds }: { inboxIds: string[] }) {
  avatars = useInboxAvatars("w1", inboxIds)
  return null
}

const render = (inboxIds: string[]) => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root?.render(<Probe inboxIds={inboxIds} />)
  })
}

const avatar = (inboxId: string): InboxAvatarResource => ({
  avatar: `https://cdn.example/${inboxId}.jpg`,
  inboxId,
  profileUrl: null,
  provider: "facebook",
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  queriesSeen.length = 0
  results.current = []
})

describe("useInboxAvatars", () => {
  test("asks once per distinct page, sorted, whatever order the rows come in", () => {
    render(["3", "1", "3", "2"])

    expect(queriesSeen.at(-1)?.map((query) => query.input)).toEqual([
      { inboxIds: ["1", "2", "3"], workspaceId: "w1" },
    ])
  })

  test("splits more pages than one request reads into several requests", () => {
    const inboxIds = Array.from({ length: 51 }, (_, index) =>
      String(1000 + index),
    )
    render(inboxIds)

    const sizes = queriesSeen
      .at(-1)
      ?.map((query) => query.input.inboxIds.length)
    expect(sizes).toEqual([50, 1])
  })

  test("asks nothing when there is no page", () => {
    render([])

    expect(queriesSeen.at(-1)).toEqual([])
    expect(avatars?.size).toBe(0)
  })

  test("merges every request's pictures by inbox id", () => {
    results.current = [
      { data: { data: [avatar("1")] } },
      { data: undefined },
      { data: { data: [avatar("2")] } },
    ]
    render(["1", "2"])

    expect(avatars?.get("1")?.avatar).toBe("https://cdn.example/1.jpg")
    expect(avatars?.get("2")?.avatar).toBe("https://cdn.example/2.jpg")
    expect(avatars?.has("3")).toBe(false)
  })
})
