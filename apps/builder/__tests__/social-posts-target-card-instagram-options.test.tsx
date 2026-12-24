// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

vi.mock("@/lib/orpc/query", () => ({ orpc: {} }))
// jsdom cannot open the real popup: a native select stands in for it.
vi.mock("@chatbotx.io/ui/components/ui/select", () => ({
  Select: (props: {
    children: ReactNode
    onValueChange: (value: string) => void
    value: string | null
  }) => (
    <select
      onChange={(event) => props.onValueChange(event.target.value)}
      value={props.value ?? ""}
    >
      {props.children}
    </select>
  ),
  SelectContent: ({ children }: { children: ReactNode }) => children,
  SelectItem: ({ children, value }: { children: ReactNode; value: string }) => (
    <option value={value}>{children}</option>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock(
  "../src/features/social-posts/components/target-schedule-field",
  () => ({ TargetScheduleField: () => null }),
)
vi.mock(
  "../src/features/social-posts/components/target-media-override",
  () => ({ TargetMediaOverride: () => null }),
)

const { TargetCard } = await import(
  "../src/features/social-posts/components/target-card"
)
const { describePublishingRules } = await import(
  "@chatbotx.io/utils/post-publishing"
)

const rules = describePublishingRules().find(
  (item) => item.provider === "instagram",
)?.contentTypes as never

const PAID = messages.composer.options.paidPartnership
const TRIAL = messages.composer.options.trialReel
const SHARE = messages.composer.options.shareToFeed
const TRIAL_MANUAL = messages.composer.trialReel.MANUAL

let container: HTMLDivElement
let root: Root
const onChange = vi.fn()

const renderCard = async (
  options: Record<string, unknown>,
  viaFacebook: boolean,
) => {
  await act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <TargetCard
          destination={{
            avatar: null,
            name: "Shop",
            provider: "instagram",
            socialAccountId: null,
            viaFacebook,
          }}
          disabled={false}
          hasLink={false}
          issues={[]}
          onChange={onChange}
          onRemove={vi.fn()}
          partsRule={null}
          preview={undefined}
          rules={rules}
          shared={{ media: [], text: "" }}
          target={{
            contentType: "reel",
            customised: true,
            destinationId: "d1",
            firstComment: "",
            media: null,
            options: options as never,
            parts: [],
            scheduledAt: null,
            text: "",
          }}
          timezone="UTC"
          workspaceId="w1"
        />
      </NextIntlClientProvider>,
    )
  })
}

const switchOf = (label: string): HTMLElement | null | undefined =>
  Array.from(container.querySelectorAll("label"))
    .find((item) => item.textContent?.startsWith(label))
    ?.querySelector<HTMLElement>('[role="switch"]')

const collaboratorsInput = () =>
  container.querySelector(
    `input[aria-label="${messages.composer.options.collaborators}"]`,
  )

beforeEach(() => {
  onChange.mockClear()
  // jsdom has no PointerEvent, which the Switch builds on a click.
  vi.stubGlobal("PointerEvent", MouseEvent)
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe("Instagram reel settings in the composer", () => {
  test("the paid partnership label is offered to an account connected through Facebook only", async () => {
    await renderCard({}, true)
    expect(switchOf(PAID)).toBeTruthy()
    await renderCard({}, false)
    expect(switchOf(PAID)).toBeFalsy()
  })

  test("a label left on after a reconnect can still be turned off", async () => {
    await renderCard({ paidPartnership: true }, false)
    await act(() => switchOf(PAID)?.click())
    expect(onChange).toHaveBeenCalledWith({
      options: { paidPartnership: false },
    })
  })

  test("the trial reel switch turns the first strategy on, then shows the choice", async () => {
    await renderCard({ trialReel: "off" }, false)
    expect(container.textContent).not.toContain(TRIAL_MANUAL)
    await act(() => switchOf(TRIAL)?.click())
    expect(onChange).toHaveBeenLastCalledWith({
      options: { trialReel: "MANUAL" },
    })
    await renderCard({ trialReel: "MANUAL" }, false)
    expect(container.textContent).toContain(TRIAL_MANUAL)
    await act(() => switchOf(TRIAL)?.click())
    expect(onChange).toHaveBeenLastCalledWith({
      options: { trialReel: "off" },
    })
  })

  test("a trial reel drops and hides the settings Instagram does not take with it", async () => {
    const options = { collaborators: "shop", shareToFeed: false }
    await renderCard(options, true)
    expect(switchOf(SHARE)).toBeTruthy()
    expect(collaboratorsInput()).toBeTruthy()
    await act(() => switchOf(TRIAL)?.click())
    expect(onChange).toHaveBeenLastCalledWith({
      options: { trialReel: "MANUAL" },
    })
    await renderCard({ trialReel: "MANUAL" }, true)
    expect(switchOf(SHARE)).toBeFalsy()
    expect(collaboratorsInput()).toBeNull()
    expect(switchOf(PAID)).toBeTruthy()
  })

  test("another content type keeps the settings it also has, the label first", async () => {
    await renderCard({ paidPartnership: true, trialReel: "MANUAL" }, true)
    // The content type comes before the trial reel's own choice.
    const contentType = container.querySelector("select")
    await act(() => {
      if (contentType) {
        contentType.value = "carousel"
        contentType.dispatchEvent(new Event("change", { bubbles: true }))
      }
    })
    expect(onChange).toHaveBeenLastCalledWith({
      contentType: "carousel",
      options: { paidPartnership: true },
    })
  })
})
