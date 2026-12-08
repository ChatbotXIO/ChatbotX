// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  overview: { value: {} as Record<string, unknown> },
  refetch: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ number: (value: number) => `n${value}` }),
}))
vi.mock("next/link", () => ({
  default: ({ href }: { href: string }) => <a href={href}>link</a>,
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useConversionsOverview: () => mocks.overview.value,
}))

const { OtherSourcesSection } = await import(
  "@/features/conversions/components/other-sources-section"
)

const loaded = (sources: { part: string; status: string }[]) => ({
  isPending: false,
  isError: false,
  isSuccess: true,
  refetch: mocks.refetch,
  data: {
    bySource: [{ source: "flow", counts: { sent: 4 } }],
    sources,
  },
})

describe("OtherSourcesSection", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = () => act(() => root.render(<OtherSourcesSection />))

  test("shows the counts when every part answered", () => {
    mocks.overview.value = loaded([{ part: "history", status: "ok" }])
    render()

    expect(container.textContent).toContain("n4")
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  test("a part that failed makes the counts unknown with a retry, never a zero", () => {
    mocks.overview.value = loaded([{ part: "history", status: "error" }])
    render()

    expect(container.textContent).not.toContain("n0")
    expect(container.textContent).not.toContain("n4")
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[role="alert"] button')
        ?.click(),
    )
    expect(mocks.refetch).toHaveBeenCalledTimes(1)
  })

  test("a failed destinations part does not touch the sent counts", () => {
    mocks.overview.value = loaded([{ part: "destinations", status: "error" }])
    render()

    expect(container.textContent).toContain("n4")
  })
})
