// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AddCondition } from "@/features/triggers/add-condition"
import { AddCondition as AddWebhookCondition } from "@/features/webhooks/add-condition"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ""
})

const openMenu = () => {
  act(() => {
    root.render(<AddCondition onAdd={vi.fn()} />)
  })
  act(() => {
    container
      .querySelector("button")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

const conditionKeys = (items: Element[]) =>
  items.map((item) =>
    (item.textContent ?? "").replace("trigger.conditions.", ""),
  )

describe("AddCondition order", () => {
  test("lists the triggers in the reference order, ChatbotX-only ones closing their group", () => {
    openMenu()

    const items = Array.from(document.querySelectorAll('[role="menuitem"]'))

    expect(conditionKeys(items)).toEqual([
      // Tags
      "tagApplied",
      "tagRemoved",
      // Custom Fields
      "customFieldValueChanged",
      "dateTimeBasedTrigger",
      // Unlabeled groups
      "conversationTransferredToHuman",
      "conversationTransferredToBot",
      "newContact",
      "contactUnsubscribedFormBroadcast",
      "archived",
      "followUp",
      "conversationAssigned",
      "conversationUnassigned",
      "contactInfoUpdated",
      // WhatsApp
      "incomingCall",
      "missedAudioCall",
      "callEnded",
      "callRecorded",
      "callTranscribed",
      // Telegram
      "contactBlockedBot",
      "contactUnblockedBot",
      // Pipelines
      "pipelineItemCreated",
      "pipelineItemMovedToStage",
      "pipelineItemValueChanged",
      "pipelineItemStatusChanged",
      "pipelineItemPriorityChanged",
      // Sequences
      "subscribedToSequence",
      "unsubscribedFromSequence",
      // Ecommerce
      "shoppingCartSent",
      "userAskedAboutProduct",
      "cartAbandoned",
      "newOrder",
      "channelOrderCreated",
      "orderAccepted",
      "orderShipped",
      "orderConcluded",
      "orderCancelled",
      "categoryAddedToCart",
      "productAddedToCart",
      "productRemovedFromCart",
      "productOrdered",
      "orderPaid",
      "orderRefunded",
      // Posts
      "contactCommentedOnPost",
      "contactFirstCommentedOnPost",
      // Leads
      "leadReceived",
      // Entry point links
      "contactReferredANewContact",
      "contactReferredExistingContact",
    ])
  })

  test("only the reference groups that have a name show a heading", () => {
    openMenu()

    const headings = Array.from(
      document.querySelectorAll('[role="menu"] [class*="text-xs"]'),
    ).map((heading) => heading.textContent)

    expect(headings).toEqual([
      "fields.tags.label",
      "fields.customFields.label",
      "fields.whatsapp.label",
      "fields.telegram.label",
      "fields.pipelines.label",
      "fields.sequences.label",
      "fields.ecommerce.label",
      "posts.title",
      "ads.nav.leads",
      "fields.entryPointLink.label",
    ])
  })
})

const openWebhookMenu = (hasMessagesCondition: boolean) => {
  act(() => {
    root.render(
      <AddWebhookCondition
        hasMessagesCondition={hasMessagesCondition}
        onAdd={vi.fn()}
      />,
    )
  })
  act(() => {
    container
      .querySelector("button")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
  return Array.from(document.querySelectorAll('[role="menuitem"]')).map(
    (item) => item.textContent,
  )
}

describe("AddCondition for webhooks", () => {
  test("offers one Messages entry until the webhook has it", () => {
    expect(openWebhookMenu(false)).toContain("webhooks.messages.title")
  })

  test("hides the Messages entry once the webhook has it", () => {
    expect(openWebhookMenu(true)).not.toContain("webhooks.messages.title")
  })

  test("offers the channel order event right after New Order", () => {
    act(() => {
      root.render(
        <AddWebhookCondition hasMessagesCondition={false} onAdd={vi.fn()} />,
      )
    })
    act(() => {
      container
        .querySelector("button")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    const keys = conditionKeys(
      Array.from(document.querySelectorAll('[role="menuitem"]')),
    )

    expect(keys[keys.indexOf("newOrder") + 1]).toBe("channelOrderCreated")
    expect(keys.filter((key) => key === "channelOrderCreated")).toHaveLength(1)
  })
})
