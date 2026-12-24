// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

vi.mock("@/lib/orpc/query", () => ({ orpc: {} }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock(
  "../src/features/social-posts/components/target-schedule-field",
  () => ({ TargetScheduleField: () => null }),
)
vi.mock("../src/features/social-posts/components/media-status-notes", () => ({
  MediaStatusNotes: () => null,
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}))

const { TargetCard } = await import(
  "../src/features/social-posts/components/target-card"
)
const { describePublishingRules } = await import(
  "@chatbotx.io/utils/post-publishing"
)
type Target = React.ComponentProps<typeof TargetCard>["target"]
type Media = NonNullable<Target["media"]>[number]

const facebookRules = describePublishingRules().find(
  (rules) => rules.provider === "facebook",
)?.contentTypes as never
const SHARED_TEXT = "Dalat roses are in, 20 stems for the weekend."
const SHARED_FILE: Media = {
  id: "file-1",
  kind: "image",
  mimeType: "image/png",
  name: "roses.png",
  url: "https://cdn.example.com/roses.png",
}
const blank: Target = {
  contentType: null,
  customised: false,
  destinationId: "d1",
  firstComment: "",
  media: null,
  options: {},
  parts: [],
  scheduledAt: null,
  text: "",
}

let container: HTMLDivElement
let root: Root
let latest: Target = blank

/** The card as the composer runs it: each change is applied to the target. */
const Host = ({ initial }: { initial: Target }) => {
  const [target, setTarget] = useState(initial)
  latest = target
  return (
    <TargetCard
      destination={{
        avatar: null,
        name: "Shop",
        provider: "facebook",
        socialAccountId: null,
        viaFacebook: false,
      }}
      disabled={false}
      hasLink={false}
      issues={[]}
      onChange={(changes) =>
        setTarget((current) => ({ ...current, ...changes }))
      }
      onRemove={vi.fn()}
      partsRule={null}
      preview={undefined}
      rules={facebookRules}
      shared={{ media: [SHARED_FILE], text: SHARED_TEXT }}
      target={target}
      timezone="UTC"
      workspaceId="w1"
    />
  )
}

const mount = async (initial: Target = blank) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <Host initial={initial} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
}
const toggle = (label: string) =>
  Array.from(
    document.body.querySelectorAll<HTMLElement>('[role="switch"]'),
  ).find((element) => element.closest("label")?.textContent?.includes(label))
const press = async (element: HTMLElement | undefined) => {
  await act(() => element?.click())
}
const button = (text: string) =>
  Array.from(document.body.querySelectorAll<HTMLElement>("button")).find(
    (element) => element.textContent?.trim() === text,
  )
const channelText = () =>
  document.body.querySelector<HTMLTextAreaElement>(
    "textarea[aria-label='Text for this channel']",
  )

beforeEach(() => {
  // jsdom has no PointerEvent, which the switch's click handler constructs.
  window.PointerEvent ??= MouseEvent as typeof PointerEvent
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
})

describe("Customise for this channel", () => {
  test("turning it on starts from the shared text, not an empty box", async () => {
    await mount()
    await press(toggle("Customise for this channel"))

    expect(latest.customised).toBe(true)
    expect(channelText()?.value).toBe(SHARED_TEXT)
  })

  test("its own files start from the shared files", async () => {
    await mount()
    await press(toggle("Customise for this channel"))
    await press(toggle("Different files for this channel"))

    expect(latest.media).toEqual([SHARED_FILE])
  })

  test("going back to the shared content after editing asks first, and keeping it changes nothing", async () => {
    await mount({ ...blank, customised: true, text: "Only for this page" })
    await press(toggle("Customise for this channel"))

    expect(document.body.textContent).toContain("shared content")
    expect(latest.customised).toBe(true)
    await press(button("Cancel"))
    expect(latest).toMatchObject({
      customised: true,
      text: "Only for this page",
    })
  })

  test("agreeing drops the channel's own words, so turning it on again starts from the shared text", async () => {
    await mount({ ...blank, customised: true, text: "Only for this page" })
    await press(toggle("Customise for this channel"))
    await press(button("Use the shared content"))

    expect(latest).toMatchObject({ customised: false, text: "" })
    await press(toggle("Customise for this channel"))
    expect(channelText()?.value).toBe(SHARED_TEXT)
  })

  test("words that are still the shared text go back without asking", async () => {
    await mount({ ...blank, customised: true, text: SHARED_TEXT })
    await press(toggle("Customise for this channel"))

    expect(latest.customised).toBe(false)
  })

  test("a channel with files of its own asks first too, even when its words are the shared text", async () => {
    await mount({
      ...blank,
      customised: true,
      media: [SHARED_FILE],
      text: SHARED_TEXT,
    })
    await press(toggle("Customise for this channel"))

    expect(latest.customised).toBe(true)
    await press(button("Use the shared content"))
    expect(latest).toMatchObject({ customised: false, media: null })
  })
})
