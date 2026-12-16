// @vitest-environment jsdom

import { DndContext } from "@dnd-kit/core"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test } from "vitest"
import { CalendarChip } from "@/features/social-posts/components/calendar/calendar-chip"
import {
  approvalTimeToSend,
  hoursLeft,
  isWaitingForApproval,
  postNeedsMedia,
} from "@/features/social-posts/lib/approval"
import {
  buildDatedItems,
  buildUndatedItems,
} from "@/features/social-posts/lib/calendar-items"
import type { ComposerPost } from "@/features/social-posts/lib/composer-state"
import messages from "../messages/en.json"

type Target = ComposerPost["targets"][number]

const target = (overrides: Partial<Target> & { id: string }): Target => ({
  contentType: "text",
  destination: {
    avatar: null,
    id: "d1",
    inboxId: null,
    isActive: true,
    name: "Page A",
    socialAccountId: "a1",
    username: null,
  },
  errorCategory: null,
  errorCode: null,
  errorMessage: null,
  externalPostId: null,
  media: [],
  nextAttemptAt: null,
  options: {},
  overridesMedia: false,
  parts: [],
  permalink: null,
  provider: "facebook",
  publishedAt: null,
  queueSlotAt: null,
  removedAt: null,
  scheduleMode: "custom",
  scheduledAt: null,
  status: "pending",
  textOverride: null,
  timezone: null,
  ...overrides,
})

const post = (
  overrides: Partial<ComposerPost> & { id: string },
): ComposerPost => ({
  aiStudio: null,
  approvalSlotAt: null,
  approvalState: null,
  completedAt: null,
  createdAt: new Date("2026-09-01T00:00:00Z"),
  createdById: null,
  createdVia: "aiSeries",
  linkUrl: null,
  media: [],
  occurrenceAt: null,
  parentSocialPostId: null,
  recurrence: null,
  scheduledAt: null,
  status: "draft",
  targets: [target({ id: "t1" })],
  text: "Three ways to taste coffee",
  topics: [],
  updatedAt: new Date("2026-09-01T00:00:00Z"),
  ...overrides,
})

const SLOT = new Date("2026-09-12T02:00:00Z")
const WAITING = ["pending", "expired", "rejected"] as const

describe("a post waiting for approval is not draggable on the calendar", () => {
  test.each(WAITING)("%s, with or without a planned time", (state) => {
    const timed = post({
      approvalSlotAt: SLOT,
      approvalState: state,
      id: "timed",
      targets: [target({ id: "t1", scheduledAt: SLOT })],
    })
    const untimed = post({ approvalState: state, id: "untimed" })

    const [dated] = buildDatedItems([timed])
    const [undated] = buildUndatedItems([untimed])

    expect(dated?.isMovable).toBe(false)
    expect(undated?.isMovable).toBe(false)
    expect(undated?.approvalState).toBe(state)
  })

  test("an ordinary draft without a time still can be dragged", () => {
    const [undated] = buildUndatedItems([post({ id: "plain" })])
    expect(undated?.isMovable).toBe(true)
  })

  test("an approved post that went back to a draft is an ordinary one", () => {
    expect(isWaitingForApproval("approved")).toBe(false)
    expect(isWaitingForApproval(null)).toBe(false)
    expect(isWaitingForApproval("pending")).toBe(true)
  })
})

describe("the chip of a waiting post", () => {
  let root: Root
  afterEach(() => act(() => root.unmount()))

  let opened = 0
  const render = async (item: ReturnType<typeof buildUndatedItems>[number]) => {
    opened = 0
    const container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    await act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <DndContext>
            <CalendarChip
              dragEnabled
              item={item}
              onOpen={() => {
                opened += 1
              }}
              showTime={false}
              timezone="UTC"
              variant="chip"
            />
          </DndContext>
        </NextIntlClientProvider>,
      )
    })
    return container.querySelector("button")
  }

  test("says it waits for your approval and cannot be picked up", async () => {
    const [item] = buildUndatedItems([
      post({ approvalState: "pending", id: "w" }),
    ])
    const chip = await render(item)

    expect(chip?.textContent).toContain("Waiting for your approval")
    expect(chip?.className).not.toContain("cursor-grab")
    // Not draggable, but still a live button: it opens the item dialog to view the post.
    expect(chip?.getAttribute("aria-disabled")).toBeNull()
    expect(chip?.disabled).toBe(false)
    await act(() => chip?.click())
    expect(opened).toBe(1)
  })

  test("a planned draft (not movable either) stays a live button too", async () => {
    const [item] = buildDatedItems([
      post({
        id: "d",
        targets: [
          target({ id: "t", scheduledAt: new Date("2026-09-12T02:00:00Z") }),
        ],
      }),
    ])
    const chip = await render(item)

    expect(chip?.getAttribute("aria-disabled")).toBeNull()
    await act(() => chip?.click())
    expect(opened).toBe(1)
  })

  test("an ordinary undated draft is picked up as before", async () => {
    const [item] = buildUndatedItems([post({ id: "plain" })])
    const chip = await render(item)

    expect(chip?.className).toContain("cursor-grab")
  })
})

describe("approval helpers", () => {
  test("hours left round up, and none once the slot passed", () => {
    const now = new Date("2026-09-12T00:00:00Z")
    expect(hoursLeft(new Date("2026-09-12T00:01:00Z"), now)).toBe(1)
    expect(hoursLeft(new Date("2026-09-12T20:00:00Z"), now)).toBe(20)
    expect(hoursLeft(now, now)).toBeNull()
  })

  test("a pending post is approved at its planned time unless another minute was picked", () => {
    const pending = { approvalSlotAt: SLOT, approvalState: "pending" } as const
    const other = new Date("2026-09-13T02:00:00Z")
    expect(approvalTimeToSend(pending, new Date(SLOT))).toBeUndefined()
    expect(approvalTimeToSend(pending, undefined)).toBeUndefined()
    expect(approvalTimeToSend(pending, other)).toEqual(other)
  })

  test("an expired or rejected post needs the picked time", () => {
    const picked = new Date("2026-09-13T02:00:00Z")
    for (const state of ["expired", "rejected"] as const) {
      const waiting = { approvalSlotAt: SLOT, approvalState: state }
      expect(approvalTimeToSend(waiting, picked)).toEqual(picked)
      expect(approvalTimeToSend(waiting, undefined)).toBeUndefined()
    }
  })

  test("a post needs a picture when a destination's rules ask for one and it has none", () => {
    const withoutPicture = post({
      id: "m",
      targets: [
        target({ contentType: "image", id: "t", provider: "instagram" }),
      ],
    })
    expect(postNeedsMedia(withoutPicture)).toBe(true)
    expect(
      postNeedsMedia(post({ id: "t", targets: [target({ id: "t" })] })),
    ).toBe(false)
  })
})
