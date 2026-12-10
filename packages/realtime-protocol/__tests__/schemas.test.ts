import { describe, expect, test } from "vitest"
import {
  aiMediaJobChangedSchema,
  CONTACT_TAGS_CHANGED_MAX_CONTACT_IDS,
  contactTagsChangedSchema,
  EVENT_DELIVERY,
  messageTranslationUpdatedSchema,
  pageProfileChangedSchema,
  pipelineItemChangedSchema,
  RealtimeEventType,
  realtimeBatchEnvelopeSchema,
  realtimeCallTransportEndedSchema,
  realtimeCallTransportIncomingSchema,
  realtimeCallTransportOutboundAnswerVoipSchema,
  realtimeCallTransportOutboundStatusVoipSchema,
  realtimeEventEnvelopeSchema,
  realtimeGuestBatchEnvelopeSchema,
  realtimeMemberBatchEnvelopeSchema,
  realtimeWorkspaceEventEnvelopeSchema,
  routeForAssignment,
  routeForConversation,
  socialPostChangedSchema,
  socialPostPlanChangedSchema,
  whatsappCallClaimedElsewhereSchema,
} from "../src/schemas"

const CONVERSATION_SCOPED_ROUTE_ERROR_REGEX =
  /conversation-scoped and requires a route/

const TARGETED_ONLY_EVENT_ERROR_REGEX =
  /targeted-only and cannot be workspace-broadcast/

describe("realtime batch envelopes", () => {
  const route = { assignedTeamIds: [], assignedUserIds: ["user-1"] }

  test("preserves every event in one sequenced record frame", () => {
    const frame = realtimeBatchEnvelopeSchema.parse({
      batch: [
        { data: { id: "message-1" }, eventType: "messageCreated", route },
        { data: { id: "message-2" }, eventType: "messageCreated", route },
      ],
      seq: "123-0",
    })

    expect(frame.batch).toHaveLength(2)
    expect(frame.seq).toBe("123-0")
  })

  test("rejects a conversation-scoped event missing its route", () => {
    expect(() =>
      realtimeBatchEnvelopeSchema.parse({
        batch: [{ data: { id: "message-1" }, eventType: "messageCreated" }],
        seq: "123-0",
      }),
    ).toThrow(CONVERSATION_SCOPED_ROUTE_ERROR_REGEX)
  })

  test("allows a workspace-wide event with no route", () => {
    const frame = realtimeBatchEnvelopeSchema.parse({
      batch: [
        { data: { contactId: "contact-1" }, eventType: "contactBlocked" },
      ],
      seq: "123-0",
    })

    expect(frame.batch).toHaveLength(1)
  })

  test("rejects a whatsappCallPermissionUpdated event missing its route", () => {
    // Permission-mode changes are conversation-scoped.
    expect(() =>
      realtimeBatchEnvelopeSchema.parse({
        batch: [
          {
            data: { conversationId: "conv-1" },
            eventType: "whatsappCallPermissionUpdated",
          },
        ],
        seq: "123-0",
      }),
    ).toThrow(CONVERSATION_SCOPED_ROUTE_ERROR_REGEX)
  })

  test("allows a whatsappCallPermissionUpdated event with its route", () => {
    const frame = realtimeBatchEnvelopeSchema.parse({
      batch: [
        {
          data: { conversationId: "conv-1" },
          eventType: "whatsappCallPermissionUpdated",
          route,
        },
      ],
      seq: "123-0",
    })

    expect(frame.batch).toHaveLength(1)
  })
})

test.each(
  Object.entries(EVENT_DELIVERY),
)("enforces delivery requirements for %s", (eventType, delivery) => {
  const parsed = realtimeBatchEnvelopeSchema.safeParse({
    batch: [{ data: {}, eventType }],
    seq: "123-0",
  })

  expect(parsed.success).toBe(delivery === "workspace")
})

test("allows a conversation route with no assigned recipients", () => {
  expect(
    realtimeBatchEnvelopeSchema.safeParse({
      batch: [
        {
          data: {},
          eventType: RealtimeEventType.messageCreated,
          route: { assignedTeamIds: [], assignedUserIds: [] },
        },
      ],
      seq: "123-0",
    }).success,
  ).toBe(true)
})

test("rejects unknown realtime event types", () => {
  expect(
    realtimeEventEnvelopeSchema.safeParse({
      data: {},
      eventType: "unknown",
    }).success,
  ).toBe(false)
})

test("rejects targeted-only events from workspace batches", () => {
  expect(() =>
    realtimeBatchEnvelopeSchema.parse({
      batch: [
        {
          data: { attemptId: "attempt-1" },
          eventType: "whatsappCallTransportIncoming",
        },
      ],
      seq: "123-0",
    }),
  ).toThrow(TARGETED_ONLY_EVENT_ERROR_REGEX)
})

test("rejects targeted-only events from guest readers", () => {
  const targetedFrame = {
    batch: [
      {
        data: { attemptId: "attempt-1" },
        eventType: "whatsappCallTransportIncoming",
      },
    ],
    seq: "123-0",
  }

  expect(realtimeMemberBatchEnvelopeSchema.parse(targetedFrame)).toEqual(
    targetedFrame,
  )
  expect(
    realtimeGuestBatchEnvelopeSchema.safeParse(targetedFrame).success,
  ).toBe(false)
  expect(realtimeBatchEnvelopeSchema.safeParse(targetedFrame).success).toBe(
    false,
  )
})

describe("realtime guest batch envelopes", () => {
  // Guest delivery is never route-filtered, including conversation-scoped
  // events.
  test("allows a conversation-scoped event with no route", () => {
    const frame = realtimeGuestBatchEnvelopeSchema.parse({
      batch: [{ data: { id: "message-1" }, eventType: "messageCreated" }],
      seq: "123-0",
    })

    expect(frame.batch).toHaveLength(1)
  })

  test("allows the guest-only typing payload", () => {
    expect(
      realtimeGuestBatchEnvelopeSchema.safeParse({
        batch: [
          { data: { typing: true }, eventType: RealtimeEventType.typing },
        ],
        seq: "123-0",
      }).success,
    ).toBe(true)
  })
})

describe("realtime event routes", () => {
  test("includes previous and current assignees for assignment changes", () => {
    expect(
      routeForAssignment({
        assignedInboxTeamId: "team-next",
        assignedUserId: "user-next",
        previousAssignedInboxTeamIds: ["team-previous"],
        previousAssignedUserIds: ["user-previous"],
      }),
    ).toEqual({
      assignedTeamIds: ["team-previous", "team-next"],
      assignedUserIds: ["user-previous", "user-next"],
    })
  })

  test("keeps conversation assignment and inbox routing data", () => {
    expect(
      routeForConversation({
        assignedInboxTeamId: "team-1",
        assignedUserId: "user-1",
        inboxId: "inbox-1",
      }),
    ).toEqual({
      assignedTeamIds: ["team-1"],
      assignedUserIds: ["user-1"],
      inboxId: "inbox-1",
    })
  })
})

describe("call payload schemas", () => {
  test("accepts a complete incoming directed offer", () => {
    expect(
      realtimeCallTransportIncomingSchema.parse({
        contactInboxId: "contact-inbox-1",
        conversationId: "conversation-1",
        deadlineAt: "2026-01-01T00:00:00.000Z",
        direction: "userInitiated",
        offer: { sdp: "offer", sdpType: "offer" },
        transport: "voip",
        wacid: "call-1",
        whatsappCallId: "whatsapp-call-1",
      }),
    ).toMatchObject({ transport: "voip" })
  })

  test("rejects an incoming payload with a non-offer session", () => {
    expect(() =>
      realtimeCallTransportIncomingSchema.parse({
        contactInboxId: "contact-inbox-1",
        conversationId: "conversation-1",
        deadlineAt: "2026-01-01T00:00:00.000Z",
        direction: "userInitiated",
        offer: { sdp: "answer", sdpType: "answer" },
        transport: "voip",
        wacid: "call-1",
        whatsappCallId: "whatsapp-call-1",
      }),
    ).toThrow()
  })

  test("validates terminal, claimed, and outbound call payloads", () => {
    expect(
      realtimeCallTransportEndedSchema.parse({
        status: "completed",
        transport: "voip",
        wacid: "call-1",
        whatsappCallId: "whatsapp-call-1",
      }),
    ).toMatchObject({ status: "completed" })
    expect(
      whatsappCallClaimedElsewhereSchema.parse({
        answeredByUserId: "user-1",
        wacid: "call-1",
        whatsappCallId: "whatsapp-call-1",
      }),
    ).toMatchObject({ answeredByUserId: "user-1" })
    expect(
      realtimeCallTransportOutboundAnswerVoipSchema.parse({
        attemptId: "attempt-1",
        session: { sdp: "answer", sdpType: "answer" },
        wacid: "call-1",
        whatsappCallId: "whatsapp-call-1",
      }),
    ).toMatchObject({ attemptId: "attempt-1" })
    expect(
      realtimeCallTransportOutboundStatusVoipSchema.parse({
        attemptId: "attempt-1",
        status: "ringing",
        wacid: "call-1",
        whatsappCallId: "whatsapp-call-1",
      }),
    ).toMatchObject({ status: "ringing" })
  })
})

describe("pipelineItemChanged event", () => {
  test("is a workspace-broadcast event that needs no route", () => {
    const parsed = realtimeWorkspaceEventEnvelopeSchema.safeParse({
      eventType: RealtimeEventType.pipelineItemChanged,
      data: { pipelineId: "1", change: "bulk" },
    })

    expect(parsed.success).toBe(true)
    expect(EVENT_DELIVERY[RealtimeEventType.pipelineItemChanged]).toBe(
      "workspace",
    )
  })

  test("accepts only the documented change kinds and ids", () => {
    expect(
      pipelineItemChangedSchema.safeParse({ pipelineId: "1", change: "moved" })
        .success,
    ).toBe(true)
    expect(
      pipelineItemChangedSchema.safeParse({ pipelineId: "1", change: "x" })
        .success,
    ).toBe(false)
    expect(
      pipelineItemChangedSchema.safeParse({ change: "moved" }).success,
    ).toBe(false)
  })
})

describe("messageTranslationUpdated", () => {
  const payload = {
    conversationId: "c1",
    conversationLanguage: "es",
    items: [
      { messageId: "m1", status: "translated", displayText: "Xin chào" },
      { messageId: "m2", status: "translated", removed: true },
    ],
  }
  const frame = {
    batch: [
      {
        data: payload,
        eventType: RealtimeEventType.messageTranslationUpdated,
        route: { assignedTeamIds: [], assignedUserIds: [] },
      },
    ],
    seq: "123-0",
  }

  test("is a conversation-scoped event", () => {
    expect(EVENT_DELIVERY[RealtimeEventType.messageTranslationUpdated]).toBe(
      "conversation",
    )
  })

  test("members receive it", () => {
    expect(realtimeMemberBatchEnvelopeSchema.safeParse(frame).success).toBe(
      true,
    )
  })

  test("guests never receive it: an outgoing displayText is the agent's own sentence", () => {
    expect(realtimeGuestBatchEnvelopeSchema.safeParse(frame).success).toBe(
      false,
    )
  })

  test("its payload schema accepts the documented shape and rejects a bad status", () => {
    expect(messageTranslationUpdatedSchema.safeParse(payload).success).toBe(
      true,
    )
    expect(
      messageTranslationUpdatedSchema.safeParse({
        conversationId: "c1",
        items: [{ messageId: "m1", status: "pending" }],
      }).success,
    ).toBe(false)
  })
})

describe("socialPostChanged event", () => {
  test("is a workspace-broadcast event that needs no route", () => {
    const parsed = realtimeWorkspaceEventEnvelopeSchema.safeParse({
      eventType: RealtimeEventType.socialPostChanged,
      data: { socialPostId: "p1", targetId: "t1", status: "failed" },
    })

    expect(parsed.success).toBe(true)
    expect(EVENT_DELIVERY[RealtimeEventType.socialPostChanged]).toBe(
      "workspace",
    )
  })

  test("needs a post id and a status; the target is optional", () => {
    expect(
      socialPostChangedSchema.safeParse({ socialPostId: "p1", status: "draft" })
        .success,
    ).toBe(true)
    expect(
      socialPostChangedSchema.safeParse({ socialPostId: "p1" }).success,
    ).toBe(false)
  })
})

describe("contactTagsChanged event", () => {
  test("is a workspace-broadcast event that needs no route", () => {
    const parsed = realtimeWorkspaceEventEnvelopeSchema.safeParse({
      eventType: RealtimeEventType.contactTagsChanged,
      data: { contactIds: ["1", "2"] },
    })

    expect(parsed.success).toBe(true)
    expect(EVENT_DELIVERY[RealtimeEventType.contactTagsChanged]).toBe(
      "workspace",
    )
  })

  test("carries one to 500 contact ids", () => {
    const ids = (count: number) =>
      Array.from({ length: count }, (_, index) => String(index + 1))

    expect(contactTagsChangedSchema.safeParse({ contactIds: [] }).success).toBe(
      false,
    )
    expect(
      contactTagsChangedSchema.safeParse({
        contactIds: ids(CONTACT_TAGS_CHANGED_MAX_CONTACT_IDS),
      }).success,
    ).toBe(true)
    expect(
      contactTagsChangedSchema.safeParse({
        contactIds: ids(CONTACT_TAGS_CHANGED_MAX_CONTACT_IDS + 1),
      }).success,
    ).toBe(false)
  })
})

describe("aiMediaJobChanged event", () => {
  test("is a workspace-broadcast event that needs no route", () => {
    const parsed = realtimeWorkspaceEventEnvelopeSchema.safeParse({
      eventType: RealtimeEventType.aiMediaJobChanged,
      data: { jobId: "j1", status: "ready" },
    })

    expect(parsed.success).toBe(true)
    expect(EVENT_DELIVERY[RealtimeEventType.aiMediaJobChanged]).toBe(
      "workspace",
    )
  })

  test("needs a job id and a status", () => {
    expect(
      aiMediaJobChangedSchema.safeParse({ jobId: "j1", status: "queued" })
        .success,
    ).toBe(true)
    expect(aiMediaJobChangedSchema.safeParse({ jobId: "j1" }).success).toBe(
      false,
    )
  })
})

describe("pageProfileChanged event", () => {
  test("is a workspace-broadcast event that needs no route", () => {
    const parsed = realtimeWorkspaceEventEnvelopeSchema.safeParse({
      eventType: RealtimeEventType.pageProfileChanged,
      data: { destinationId: "d1", status: "ready" },
    })

    expect(parsed.success).toBe(true)
    expect(EVENT_DELIVERY[RealtimeEventType.pageProfileChanged]).toBe(
      "workspace",
    )
  })

  test("needs a destination id and a status", () => {
    expect(
      pageProfileChangedSchema.safeParse({
        destinationId: "d1",
        status: "failed",
      }).success,
    ).toBe(true)
    expect(
      pageProfileChangedSchema.safeParse({ destinationId: "d1" }).success,
    ).toBe(false)
  })
})

describe("socialPostPlanChanged event", () => {
  test("is a workspace-broadcast event that needs no route", () => {
    const parsed = realtimeWorkspaceEventEnvelopeSchema.safeParse({
      eventType: RealtimeEventType.socialPostPlanChanged,
      data: { planId: "p1", status: "drafting" },
    })

    expect(parsed.success).toBe(true)
    expect(EVENT_DELIVERY[RealtimeEventType.socialPostPlanChanged]).toBe(
      "workspace",
    )
  })

  test("needs a plan id and a status", () => {
    expect(
      socialPostPlanChangedSchema.safeParse({ planId: "p1", status: "done" })
        .success,
    ).toBe(true)
    expect(
      socialPostPlanChangedSchema.safeParse({ planId: "p1" }).success,
    ).toBe(false)
  })

  test("takes only the plan's own statuses", () => {
    for (const status of ["ready", "drafting", "done"]) {
      expect(
        socialPostPlanChangedSchema.safeParse({ planId: "p1", status }).success,
      ).toBe(true)
    }
    expect(
      socialPostPlanChangedSchema.safeParse({ planId: "p1", status: "oops" })
        .success,
    ).toBe(false)
  })
})
