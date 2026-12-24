// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const h = vi.hoisted(() => ({
  privacyField: undefined as { choices?: unknown[] } | undefined,
  tiktokOptions: [] as Record<string, unknown>[],
  tiktokRaw: [] as Record<string, unknown>[],
}))

vi.mock("@/lib/orpc/query", () => ({ orpc: {} }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock(
  "../src/features/social-posts/components/tiktok-target-options",
  () => ({
    TikTokTargetOptions: (props: {
      options: Record<string, unknown>
      privacyField?: { choices?: unknown[] }
      rawOptions: Record<string, unknown>
    }) => {
      h.privacyField = props.privacyField
      h.tiktokOptions.push(props.options)
      h.tiktokRaw.push(props.rawOptions)
      return null
    },
  }),
)
vi.mock(
  "../src/features/social-posts/components/target-schedule-field",
  () => ({
    TargetScheduleField: () => null,
  }),
)
vi.mock(
  "../src/features/social-posts/components/target-media-override",
  () => ({
    TargetMediaOverride: () => null,
  }),
)

const { TargetCard } = await import(
  "../src/features/social-posts/components/target-card"
)
const { describePublishingRules } = await import(
  "@chatbotx.io/utils/post-publishing"
)

// The rules exactly as the composer receives them from the API.
const tiktokRules = describePublishingRules().find(
  (rules) => rules.provider === "tiktok",
)?.contentTypes as never

let container: HTMLDivElement
let root: Root

const renderCard = async (props: {
  contentType?: "image" | "video"
  issues?: { code: string; field: string }[]
  hasAiMedia?: boolean
  options?: Record<string, unknown>
  previewOptions?: Record<string, unknown>
}) => {
  await act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <TargetCard
          destination={{
            avatar: null,
            name: "Shop",
            provider: "tiktok",
            socialAccountId: "acc-1",
            viaFacebook: false,
          }}
          disabled={false}
          hasAiMedia={props.hasAiMedia}
          hasLink={false}
          issues={(props.issues ?? []) as never}
          onChange={vi.fn()}
          onRemove={vi.fn()}
          partsRule={null}
          preview={
            {
              charactersUsed: 0,
              contentType: props.contentType ?? "video",
              destinationId: "d1",
              issues: [],
              linkUrl: null,
              maxCharacters: null,
              mediaCount: 1,
              options: props.previewOptions ?? {},
              provider: "tiktok",
              targetIndex: 0,
              text: null,
            } as never
          }
          rules={tiktokRules}
          shared={{ media: [], text: "" }}
          target={{
            contentType: null,
            customised: false,
            destinationId: "d1",
            firstComment: "",
            media: null,
            options: (props.options ?? {}) as never,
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
  return h.tiktokOptions.at(-1)
}

beforeEach(() => {
  h.tiktokOptions.length = 0
  h.tiktokRaw.length = 0
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
})

describe("TikTok AI disclosure in the composer", () => {
  test("shows the setting on while a file of the post is AI-made, before any preview says so", async () => {
    expect((await renderCard({ hasAiMedia: true }))?.isAigc).toBe(true)
  })

  test("shows it off when no file is AI-made", async () => {
    expect((await renderCard({ hasAiMedia: false }))?.isAigc).not.toBe(true)
  })

  test("what the seller chose wins over the default, either way", async () => {
    expect(
      (await renderCard({ hasAiMedia: true, options: { isAigc: false } }))
        ?.isAigc,
    ).toBe(false)
    expect(
      (await renderCard({ hasAiMedia: false, options: { isAigc: true } }))
        ?.isAigc,
    ).toBe(true)
  })

  test("follows the server's normalised options too", async () => {
    expect(
      (await renderCard({ previewOptions: { isAigc: true } }))?.isAigc,
    ).toBe(true)
  })

  test("the default is only shown: what a change saves is the seller's own settings, so it does not stay on after the AI file is removed", async () => {
    await renderCard({
      hasAiMedia: true,
      options: { privacyLevel: "SELF_ONLY" },
      previewOptions: { isAigc: true, privacyLevel: "SELF_ONLY" },
    })

    expect(h.tiktokOptions.at(-1)?.isAigc).toBe(true)
    expect(h.tiktokRaw.at(-1)).toEqual({ privacyLevel: "SELF_ONLY" })
  })

  test("who can view is offered while the post holds an image", async () => {
    await renderCard({ contentType: "image" })
    expect(h.privacyField?.choices).toHaveLength(4)
  })

  test("a missing choice of who can view is named, not called an invalid setting", async () => {
    const issues = [{ code: "optionsInvalid", field: "options" }]
    await renderCard({ issues })
    expect(container.textContent).toContain(
      messages.composer.tiktokPrivacyPlaceholder,
    )
    await renderCard({ issues, options: { privacyLevel: "SELF_ONLY" } })
    expect(container.textContent).toContain(
      messages.composer.issues.optionsInvalid,
    )
  })
})
