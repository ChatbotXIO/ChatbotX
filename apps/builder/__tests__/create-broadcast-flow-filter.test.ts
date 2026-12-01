import { broadcastSubactions } from "@chatbotx.io/database/partials"
import { stepTypes } from "@chatbotx.io/flow-config"
import { describe, expect, test, vi } from "vitest"

vi.mock("@/features/broadcasts/actions/create-broadcast.action", () => ({
  createBroadcastAction: vi.fn(),
}))
vi.mock("@/features/broadcasts/actions/update-draft-broadcast.action", () => ({
  updateDraftBroadcastAction: vi.fn(),
}))
vi.mock(
  "@/features/broadcasts/components/broadcast-audience-preview-dialog",
  () => ({
    BroadcastAudiencePreviewDialog: () => null,
  }),
)
vi.mock("@/features/broadcasts/components/broadcast-confirm-dialog", () => ({
  BroadcastConfirmDialog: () => null,
}))
vi.mock("@/features/broadcasts/components/broadcast-plan-limit-dialog", () => ({
  BroadcastPlanLimitDialog: () => null,
}))
vi.mock("@/features/broadcasts/components/broadcast-flow-targets", () => ({
  BroadcastFlowTargets: () => null,
}))
vi.mock(
  "@/features/broadcasts/components/broadcast-flow-type-selector",
  () => ({
    BroadcastFlowTypeSelector: () => null,
  }),
)
vi.mock(
  "@/features/broadcasts/components/broadcast-inbox-multi-select",
  () => ({
    BroadcastInboxMultiSelect: () => null,
  }),
)
vi.mock("@/features/broadcasts/components/broadcast-template-targets", () => ({
  BroadcastTemplateTargets: () => null,
}))
vi.mock("@/features/contact-filter", () => ({
  ContactFilter: () => null,
}))
vi.mock("@/features/contacts/provider/contact-store-context", () => ({
  useContactStore: () => ({}),
}))
vi.mock("@/features/flows/provider/flow-hook", () => ({
  useFlows: () => ({ data: [] }),
}))
vi.mock("@/features/inboxes/components/inbox-icon", () => ({
  InboxIcon: () => null,
}))
vi.mock("@/features/inboxes/provider/inbox-hook", () => ({
  useInboxList: () => [],
}))
vi.mock("@/hooks/routing", () => ({
  useWorkspaceId: () => "workspace-1",
}))

import { buildBroadcastFlowFilter } from "@/features/broadcasts/create-broadcast-form"

describe("buildBroadcastFlowFilter", () => {
  test("loads WhatsApp template flows across channels for page matching", () => {
    expect(
      buildBroadcastFlowFilter(
        broadcastSubactions.enum.whatsappTemplateMessage,
      ),
    ).toEqual({
      startType: stepTypes.enum.sendWaTemplateMessage,
    })
  })

  test("does not retain WhatsApp integrations after switching to Messenger", () => {
    expect(
      buildBroadcastFlowFilter(
        broadcastSubactions.enum.messengerTemplateMessage,
      ),
    ).toEqual({ startType: stepTypes.enum.sendMessengerTemplateMessage })
  })

  test("does not filter ordinary broadcasts", () => {
    expect(
      buildBroadcastFlowFilter(broadcastSubactions.enum.allContacts),
    ).toEqual({})
  })
})
