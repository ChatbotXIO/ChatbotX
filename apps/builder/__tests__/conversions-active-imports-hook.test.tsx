// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

type ListInput = { page: number; status?: string }

const mocks = vi.hoisted(() => ({
  inputs: [] as ListInput[],
  byStatus: {} as Record<string, { id: string }[]>,
}))

vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    conversionsAPI: {
      listImports: {
        queryOptions: (options: { input: ListInput }) => options,
      },
    },
  },
}))
vi.mock("@tanstack/react-query", () => ({
  keepPreviousData: {},
  useQueries: vi.fn(),
  useQuery: (options: { input: ListInput }) => {
    mocks.inputs.push(options.input)
    return {
      isPending: false,
      data: { data: mocks.byStatus[options.input.status ?? "all"] ?? [] },
    }
  },
}))

const { useActiveConversionImports } = await import(
  "@/features/conversions/hooks/use-sources"
)

let container: HTMLDivElement
let root: Root
let seen: ReturnType<typeof useActiveConversionImports> | null = null

function Probe() {
  seen = useActiveConversionImports()
  return null
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  mocks.inputs = []
  seen = null
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("useActiveConversionImports", () => {
  test("it reads the pending and the processing imports by status, never page 1 of the whole list", () => {
    mocks.byStatus = { pending: [{ id: "p" }], processing: [{ id: "r" }] }

    act(() => root.render(<Probe />))

    expect(mocks.inputs.map(({ status }) => status).sort()).toEqual([
      "pending",
      "processing",
    ])
    expect(seen?.imports).toEqual([{ id: "p" }, { id: "r" }])
  })
})
