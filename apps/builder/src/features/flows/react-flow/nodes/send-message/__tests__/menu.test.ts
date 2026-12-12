import { channelTypes } from "@chatbotx.io/database/partials"
import { stepTypes } from "@chatbotx.io/flow-config"
import { describe, expect, it } from "vitest"
import type { MenuData, MenuItem, TranslationFn } from "../../types"
import {
  sendMessageEditorMenus,
  sendMessageEditorMenusWithButton,
} from "../menu"
import { integrationMenus } from "../menus/integration-menu"

// next-intl's translation fn — pass the key straight through so menu labels
// equal their i18n key (e.g. "flows.actions.sendTemplateMessage").
const t = ((key: string) => key) as unknown as TranslationFn

const TEMPLATE_LABEL = "flows.actions.sendTemplateMessage"
const WHATSAPP_FLOW_LABEL = "flows.actions.whatsappFlow"
const NO_TEMPLATES_LABEL = "flows.actions.noTemplatesAvailable"
const INBOX_STATUS_CASES = [
  ["pending", "actions.loading"],
  ["error", "flows.actions.inboxesUnavailable"],
] as const

const waInbox = {
  id: "wa-1",
  name: "WA Inbox",
  channel: channelTypes.enum.whatsapp,
}
const messengerInbox = {
  id: "msgr-1",
  name: "Messenger Inbox",
  channel: channelTypes.enum.messenger,
}
// A channel without template support — must be excluded from the menu.
const telegramInbox = {
  id: "tg-1",
  name: "TG Inbox",
  channel: channelTypes.enum.telegram,
}

const waTemplate = {
  id: "wa-tmpl-1",
  name: "hello_world",
  language: "en",
  integrationWhatsappId: "wa-integ-1",
  integrationWhatsapp: { inboxId: waInbox.id },
}
const messengerTemplate = {
  id: "msgr-tmpl-1",
  name: "order_confirm",
  language: "en",
  parameterFormat: "POSITIONAL",
  integrationMessengerId: "msgr-integ-1",
  integrationMessenger: { inboxId: messengerInbox.id },
}

// Only id/name/channel are read by the menu code; cast the rest away.
const buildMenuData = (
  channel: MenuData["beforeStep"]["channel"],
  inboxes = [waInbox, messengerInbox, telegramInbox],
  inboxesStatus: MenuData["inboxesStatus"] = "success",
): MenuData =>
  ({
    inboxes,
    inboxesStatus,
    templates: {
      waTemplates: [waTemplate],
      messengerTemplates: [messengerTemplate],
    },
    beforeStep: { id: "before-1", stepType: "chooseChannel", channel },
  }) as unknown as MenuData

const findTemplateItem = (items: MenuItem[]): MenuItem | undefined =>
  items.find((item) => item.label === TEMPLATE_LABEL)

const childLabels = (item?: MenuItem): string[] =>
  (item?.children ?? []).map((child) => child.label)

describe("sendMessageEditorMenus — template message consolidation", () => {
  it.each(
    INBOX_STATUS_CASES,
  )("shows the %s inbox status under available template entries", (status, label) => {
    for (const channel of [
      channelTypes.enum.whatsapp,
      channelTypes.enum.messenger,
      channelTypes.enum.omnichannel,
    ]) {
      const items = sendMessageEditorMenus(
        t,
        buildMenuData(channel, [], status),
      )

      expect(childLabels(findTemplateItem(items))).toEqual([label])
      if (channel !== channelTypes.enum.messenger) {
        expect(
          childLabels(items.find((item) => item.label === WHATSAPP_FLOW_LABEL)),
        ).toEqual([label])
      }
    }
  })

  it.each([
    channelTypes.enum.whatsapp,
    channelTypes.enum.messenger,
    channelTypes.enum.omnichannel,
    channelTypes.enum.tiktok,
  ])("keeps every %s top-level entry in the same order after an inbox error", (channel) => {
    const successLabels = sendMessageEditorMenus(
      t,
      buildMenuData(channel, []),
    ).map((item) => item.label)
    const errorLabels = sendMessageEditorMenus(
      t,
      buildMenuData(channel, [], "error"),
    ).map((item) => item.label)

    expect(errorLabels).toEqual(successLabels)
  })

  it("shows exactly ONE Template Message item on omnichannel (no duplicate)", () => {
    const items = sendMessageEditorMenus(
      t,
      buildMenuData(channelTypes.enum.omnichannel),
    )

    const templateItems = items.filter((item) => item.label === TEMPLATE_LABEL)
    expect(templateItems).toHaveLength(1)

    // The old per-channel labels must be gone.
    const labels = items.map((item) => item.label)
    expect(labels).not.toContain("flows.actions.sendWaTemplateMessage")
    expect(labels).not.toContain("flows.actions.sendMessengerTemplateMessage")
  })

  it("mixes WhatsApp and Messenger inboxes under the single omnichannel item", () => {
    const items = sendMessageEditorMenus(
      t,
      buildMenuData(channelTypes.enum.omnichannel),
    )

    const labels = childLabels(findTemplateItem(items))
    expect(labels).toContain(waInbox.name)
    expect(labels).toContain(messengerInbox.name)
    // Non-template channel inbox is excluded.
    expect(labels).not.toContain(telegramInbox.name)
  })

  it("shows only WhatsApp inboxes when channel is whatsapp", () => {
    const items = sendMessageEditorMenus(
      t,
      buildMenuData(channelTypes.enum.whatsapp),
    )

    const labels = childLabels(findTemplateItem(items))
    expect(labels).toContain(waInbox.name)
    expect(labels).not.toContain(messengerInbox.name)
  })

  it("shows only the 6 allowed steps when channel is tiktok", () => {
    const items = sendMessageEditorMenus(
      t,
      buildMenuData(channelTypes.enum.tiktok),
    )

    expect(items.map((item) => item.label)).toEqual([
      "flows.actions.sendText",
      "flows.actions.sendImage",
      "flows.actions.sendMultipleImages",
      "flows.actions.getUserData",
      "flows.actions.typing",
      "flows.actions.actions",
    ])
  })

  it("shows only Messenger inboxes when channel is messenger", () => {
    const items = sendMessageEditorMenus(
      t,
      buildMenuData(channelTypes.enum.messenger),
    )

    const labels = childLabels(findTemplateItem(items))
    expect(labels).toContain(messengerInbox.name)
    expect(labels).not.toContain(waInbox.name)
  })

  it.each([
    channelTypes.enum.smtp,
    channelTypes.enum.webchat,
  ])("does not show template messages for %s", (channel) => {
    const items = sendMessageEditorMenus(t, buildMenuData(channel))

    expect(findTemplateItem(items)).toBeUndefined()
  })
})

describe("integrationMenus", () => {
  it("returns both channels for omnichannel and drops non-template channels", () => {
    const menus = integrationMenus(
      t,
      buildMenuData(channelTypes.enum.omnichannel),
      channelTypes.enum.omnichannel,
    )

    const labels = menus.map((item) => item.label)
    expect(labels).toEqual([waInbox.name, messengerInbox.name])
  })

  it("returns only WhatsApp inboxes and carries the wa step type on leaves", () => {
    const menus = integrationMenus(
      t,
      buildMenuData(channelTypes.enum.whatsapp),
      channelTypes.enum.whatsapp,
    )

    expect(menus.map((item) => item.label)).toEqual([waInbox.name])

    const leaf = menus[0]?.children?.[0]
    expect(leaf?.stepType).toBe(stepTypes.enum.sendWaTemplateMessage)
    expect(leaf?.props?.template).toBeDefined()
  })

  it("returns a single noTemplatesAvailable leaf when there are no inboxes", () => {
    const menus = integrationMenus(
      t,
      buildMenuData(channelTypes.enum.omnichannel, []),
      channelTypes.enum.omnichannel,
    )

    expect(menus).toHaveLength(1)
    expect(menus[0]?.label).toBe(NO_TEMPLATES_LABEL)
    expect(menus[0]?.stepType).toBeNull()
  })

  it("preserves template parent and empty state after successful empty inbox fetch", () => {
    const items = sendMessageEditorMenus(
      t,
      buildMenuData(channelTypes.enum.whatsapp, []),
    )
    const templateItem = findTemplateItem(items)

    expect(templateItem).toBeDefined()
    expect(childLabels(templateItem)).toEqual([NO_TEMPLATES_LABEL])
  })
})

describe("sendMessageEditorMenus — Send Products", () => {
  const SEND_PRODUCTS_LABEL = "flows.actions.sendProducts"
  const hasSendProducts = (channel: MenuData["beforeStep"]["channel"]) =>
    sendMessageEditorMenus(t, buildMenuData(channel)).some(
      (item) => item.label === SEND_PRODUCTS_LABEL,
    )

  it("is offered only where the channel policy supports it", () => {
    expect(hasSendProducts(channelTypes.enum.whatsapp)).toBe(true)
    for (const channel of [
      channelTypes.enum.omnichannel,
      channelTypes.enum.messenger,
      channelTypes.enum.telegram,
      channelTypes.enum.instagram,
      channelTypes.enum.tiktok,
    ]) {
      expect(hasSendProducts(channel)).toBe(false)
    }
  })

  it("adds the step with its own step type", () => {
    const item = sendMessageEditorMenus(
      t,
      buildMenuData(channelTypes.enum.whatsapp),
    ).find((candidate) => candidate.label === SEND_PRODUCTS_LABEL)

    expect(item?.stepType).toBe(stepTypes.enum.sendProducts)
  })
})

describe("sendMessageEditorMenus — Send Post", () => {
  const SEND_POST_LABEL = "flows.actions.sendChannelPost"
  const hasSendPost = (channel: MenuData["beforeStep"]["channel"]) =>
    sendMessageEditorMenus(t, buildMenuData(channel)).some(
      (item) => item.label === SEND_POST_LABEL,
    )

  it("is offered only where the channel policy can send posts", () => {
    expect(hasSendPost(channelTypes.enum.instagram)).toBe(true)
    expect(hasSendPost(channelTypes.enum.messenger)).toBe(true)
    expect(hasSendPost(channelTypes.enum.zalo)).toBe(true)
    for (const channel of [
      channelTypes.enum.omnichannel,
      channelTypes.enum.whatsapp,
      channelTypes.enum.telegram,
      channelTypes.enum.threads,
      channelTypes.enum.tiktok,
      channelTypes.enum.smtp,
    ]) {
      expect(hasSendPost(channel)).toBe(false)
    }
  })

  it("adds the sendChannelPost step", () => {
    const item = sendMessageEditorMenus(
      t,
      buildMenuData(channelTypes.enum.instagram),
    ).find((candidate) => candidate.label === SEND_POST_LABEL)

    expect(item?.stepType).toBe(stepTypes.enum.sendChannelPost)
  })
})

describe("sendMessageEditorMenus — WhatsApp-only send steps", () => {
  const stepTypesFor = (channel: MenuData["beforeStep"]["channel"]) =>
    sendMessageEditorMenus(t, buildMenuData(channel)).map(
      (item) => item.stepType,
    )

  it.each([
    channelTypes.enum.whatsapp,
    channelTypes.enum.omnichannel,
  ])("offers the location step on %s", (channel) => {
    expect(stepTypesFor(channel)).toContain(stepTypes.enum.whatsappLocation)
  })

  it.each([
    channelTypes.enum.messenger,
    channelTypes.enum.telegram,
  ])("hides the location step on %s", (channel) => {
    expect(stepTypesFor(channel)).not.toContain(stepTypes.enum.whatsappLocation)
  })

  it("keeps the call button off omnichannel", () => {
    expect(stepTypesFor(channelTypes.enum.omnichannel)).not.toContain(
      stepTypes.enum.whatsappCallButton,
    )
  })
})

describe("sendMessageEditorMenus — catalog entry", () => {
  const CATALOG_LABEL = "flows.actions.sendViewCatalog"
  const labelsFor = (channel: MenuData["beforeStep"]["channel"]) =>
    sendMessageEditorMenus(t, buildMenuData(channel)).map((item) => item.label)

  it("offers the catalog on a WhatsApp node", () => {
    expect(labelsFor(channelTypes.enum.whatsapp)).toContain(CATALOG_LABEL)
  })

  it.each([
    channelTypes.enum.messenger,
    channelTypes.enum.instagram,
    channelTypes.enum.telegram,
    channelTypes.enum.tiktok,
    channelTypes.enum.webchat,
    channelTypes.enum.zalo,
  ])("hides the catalog on a %s node, which cannot deliver it", (channel) => {
    expect(labelsFor(channel)).not.toContain(CATALOG_LABEL)
  })

  it("offers the catalog on an omnichannel node: it reaches the contacts that can receive it", () => {
    expect(labelsFor(channelTypes.enum.omnichannel)).toContain(CATALOG_LABEL)
  })

  it.each([
    channelTypes.enum.whatsapp,
    channelTypes.enum.omnichannel,
  ])("lists the catalog right below WhatsApp Flow on a %s node", (channel) => {
    const labels = labelsFor(channel)

    expect(labels.indexOf(CATALOG_LABEL)).toBe(
      labels.indexOf("flows.actions.whatsappFlow") + 1,
    )
  })
})

describe("sendMessageEditorMenus voice", () => {
  it("voice send-message menu offers only sendText, getUserData, actions", () => {
    const labels = sendMessageEditorMenus(
      t,
      buildMenuData(channelTypes.enum.voice),
    ).map((item) => item.label)
    expect(labels).toEqual([
      "flows.actions.sendText",
      "flows.actions.getUserData",
      "flows.actions.actions",
    ])
  })
})

describe("voice menu extras", () => {
  it("voice getUserData item starts with no Skip label", () => {
    const item = sendMessageEditorMenus(
      t,
      buildMenuData(channelTypes.enum.voice),
    ).find((i) => i.label === "flows.actions.getUserData")
    expect(item?.props).toEqual({ skipButtonLabel: "" })
  })

  it("button next-step actions are Voice-only on voice", () => {
    const groups = sendMessageEditorMenusWithButton(t, "voice")
    expect(groups.some((g) => g.label === "flows.actions.voice")).toBe(true)
    expect(groups.some((g) => g.label === "flows.actions.messenger")).toBe(
      false,
    )
    expect(
      sendMessageEditorMenusWithButton(t, "messenger").some(
        (g) => g.label === "flows.actions.voice",
      ),
    ).toBe(false)
  })
})

describe("sendMessageEditorMenus sms", () => {
  it("sms send-message menu offers sendText, getUserData, actions", () => {
    const labels = sendMessageEditorMenus(
      t,
      buildMenuData(channelTypes.enum.sms),
    ).map((item) => item.label)
    expect(labels).toEqual([
      "flows.actions.sendText",
      "flows.actions.getUserData",
      "flows.actions.actions",
    ])
  })

  it("sms getUserData starts with an empty Skip label", () => {
    const item = sendMessageEditorMenus(
      t,
      buildMenuData(channelTypes.enum.sms),
    ).find((i) => i.label === "flows.actions.getUserData")
    expect(item?.props).toEqual({ skipButtonLabel: "" })
  })
})
