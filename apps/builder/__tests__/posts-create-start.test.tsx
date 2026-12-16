// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { NuqsTestingAdapter } from "nuqs/adapters/testing"
import { act, type ReactNode, Suspense } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...rest
  }: {
    children: ReactNode
    href: string
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))
vi.mock("@/features/social-posts-ai/components/post-prompt-box", () => ({
  PostPromptBox: () => <div data-prompt-box />,
}))
vi.mock("next/dynamic", async () => {
  const { lazy } = await import("react")
  return {
    default: (
      load: () => Promise<React.ComponentType<Record<string, unknown>>>,
    ) => lazy(async () => ({ default: await load() })),
  }
})
vi.mock("@/features/social-posts-ai/components/guided/guided-flow", () => ({
  GuidedFlowPage: (props: { resumeId: string | null }) => (
    <div data-guided data-resume={props.resumeId ?? ""} />
  ),
}))
vi.mock("@/features/social-posts/components/composer-view", () => ({
  ComposerView: () => <div data-composer />,
}))

const { CreateStart } = await import(
  "../src/features/social-posts/components/create-start"
)

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const W = "ws-1"
let container: HTMLDivElement
let root: Root

const updates: { history?: string }[] = []
const render = async (search = "", readOnly = false) => {
  await act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <NuqsTestingAdapter
          hasMemory
          onUrlUpdate={(update) => updates.push(update.options)}
          searchParams={search}
        >
          <Suspense>
            <CreateStart readOnly={readOnly} workspaceId={W} />
          </Suspense>
        </NuqsTestingAdapter>
      </NextIntlClientProvider>,
    )
  })
}
beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
})

describe("CreateStart", () => {
  test("with no time and no mode it shows the title and the AI card, and no breadcrumb", async () => {
    await render()

    expect(container.querySelector("h1")?.textContent).toBe("Create post")
    expect(container.querySelector("nav[aria-label=breadcrumb]")).toBeNull()
    expect(container.querySelector("[data-prompt-box]")).not.toBeNull()
    expect(container.querySelector("[data-composer]")).toBeNull()
    expect(container.innerHTML).not.toContain("max-w-")
  })

  test.each([
    "?mode=write",
    "?at=2030-01-01T09%3A00%3A00.000Z",
    "?fromFeed=1",
    "?fromFeedItem=2",
  ])("%s opens the composer directly", async (search) => {
    await render(search)

    expect(container.querySelector("[data-composer]")).not.toBeNull()
    expect(container.querySelector("[data-prompt-box]")).toBeNull()
  })

  test("?mode=guided opens the guided page, not the card or the composer", async () => {
    await render("?mode=guided")

    const guided = container.querySelector("[data-guided]")
    expect(guided?.getAttribute("data-resume")).toBe("")
    expect(container.querySelector("[data-prompt-box]")).toBeNull()
    expect(container.querySelector("[data-composer]")).toBeNull()
  })

  test("resume=<id> hands the post to the guided page, which reads its state from the server (any device)", async () => {
    await render("?mode=guided&resume=p1")

    expect(
      container.querySelector("[data-guided]")?.getAttribute("data-resume"),
    ).toBe("p1")
  })

  const resumeShown = () =>
    container.querySelector("[data-guided]")?.getAttribute("data-resume")

  test("opening a half-made post from the card (the URL changes on the same page) resumes it, not a fresh flow", async () => {
    await render()
    expect(container.querySelector("[data-prompt-box]")).not.toBeNull()

    await render("?mode=guided&resume=p1")

    expect(resumeShown()).toBe("p1")
  })

  test("leaving a resumed flow for a new one does not keep the old resume entry", async () => {
    await render("?mode=guided&resume=p1")
    expect(resumeShown()).toBe("p1")

    await render("?mode=guided")
    expect(resumeShown()).toBe("")

    await render("")
    expect(container.querySelector("[data-guided]")).toBeNull()
    await render("?mode=guided")
    expect(resumeShown()).toBe("")
  })

  test("a blocked workspace cannot enter the guided way: its entry is disabled and ?mode=guided shows the card", async () => {
    await render("?mode=guided", true)

    expect(container.querySelector("[data-guided]")).toBeNull()
    expect(container.querySelector("[data-prompt-box]")).not.toBeNull()
    expect(switchLinks().map((a) => a.textContent)).toEqual([
      "Quick with AI",
      "Write it myself",
    ])
    const guidedEntry = Array.from(
      container.querySelectorAll<HTMLButtonElement>("nav button"),
    ).find((button) => button.textContent === "Step by step with AI")
    expect(guidedEntry?.disabled).toBe(true)
  })

  const switchLinks = () =>
    Array.from(
      container.querySelectorAll('nav[aria-label="How to create the post"] a'),
    ) as HTMLAnchorElement[]
  const BASE = `/space/${W}/posts/create`

  test.each([
    ["", "Quick with AI"],
    ["?mode=guided", "Step by step with AI"],
    ["?mode=write", "Write it myself"],
  ])("%s shows the same three-way switch with its way marked", async (search, current) => {
    await render(search)

    expect(
      switchLinks().map((a) => [a.textContent, a.getAttribute("href")]),
    ).toEqual([
      ["Quick with AI", BASE],
      ["Step by step with AI", `${BASE}?mode=guided`],
      ["Write it myself", `${BASE}?mode=write`],
    ])
    expect(
      switchLinks()
        .filter((a) => a.getAttribute("aria-current") === "page")
        .map((a) => a.textContent),
    ).toEqual([current])
    expect(container.querySelector("h1")?.textContent).toBe("Create post")
  })

  test("a calendar slot opens the composer without the switch, which would drop the slot", async () => {
    await render("?at=2030-01-01T09%3A00%3A00.000Z")

    expect(container.querySelector("[data-composer]")).not.toBeNull()
    expect(switchLinks()).toHaveLength(0)
  })
})
