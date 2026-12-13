import "@chatbotx.io/business/audit"
import { createHmac } from "node:crypto"
import { contactService } from "@chatbotx.io/business"
import { db, sql } from "@chatbotx.io/database/client"
import { TriggerEventEmitter, WebhookEventEmitter } from "@chatbotx.io/events"
import { integration as whatsappIntegration } from "@chatbotx.io/integration-whatsapp"
import type { IntegrationJobReceiveMessage } from "@chatbotx.io/worker-config"
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import { listIds } from "./support/inbox-filters-world"
import {
  assertThrowawayDatabase,
  closeDatabase,
  hasThrowawayDatabase,
} from "./support/real-database"
import {
  numericId,
  seedContact,
  seedWhatsappChannel,
  seedWorkspace,
} from "./support/seed"

const CLIENT_SECRET = "e2e-secret"

const buildWorld = async () => {
  const { owner, workspace } = await seedWorkspace()
  const phoneNumberId = numericId()
  const channel = await seedWhatsappChannel(workspace.id, phoneNumberId)
  return {
    inboxId: channel.inboxId,
    ownerId: owner.id,
    phoneNumberId,
    pageId: phoneNumberId,
    workspaceId: workspace.id,
  }
}
type World = Awaited<ReturnType<typeof buildWorld>>

type Sender = {
  /** The webhook's `messages[0].from`: a phone, or empty for a hidden-phone username adopter. */
  from: string
  /** `contacts[0].user_id`: the business-scoped user id. */
  userId?: string
}

/** A signed WhatsApp Cloud API webhook through the real handler, then the real worker handler. */
const receive = async (world: World, sender: Sender, id?: string) => {
  await deliverBody(world, messageBody(world, sender, id))
}

const messageBody = (world: World, sender: Sender, id?: string): string =>
  JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: `waba-${world.phoneNumberId}`,
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "15550001111",
                phone_number_id: world.phoneNumberId,
              },
              contacts: [
                {
                  profile: { name: "Ada" },
                  wa_id: sender.from,
                  ...(sender.userId ? { user_id: sender.userId } : {}),
                },
              ],
              messages: [
                {
                  from: sender.from,
                  id: id ?? `wamid.${numericId()}`,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: "text",
                  text: { body: "Hello" },
                },
              ],
            },
          },
        ],
      },
    ],
  })

const echoBody = (world: World, to: string): string =>
  JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: `waba-${world.phoneNumberId}`,
        changes: [
          {
            field: "smb_message_echoes",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "15550001111",
                phone_number_id: world.phoneNumberId,
              },
              message_echoes: [
                {
                  from: "15550001111",
                  to,
                  id: `wamid.${numericId()}`,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: "text",
                  text: { body: "Sent from the Business app" },
                },
              ],
            },
          },
        ],
      },
    ],
  })

/** The signed webhook through the real handler, then the worker's real handler for the one job it queued. */
const deliverBody = async (_world: World, body: string) => {
  const signature = `sha256=${createHmac("sha256", CLIENT_SECRET).update(body).digest("hex")}`
  const queued: IntegrationJobReceiveMessage["data"][] = []
  await whatsappIntegration.handleRequest({
    config: { clientSecret: CLIENT_SECRET, verifyToken: "verify" },
    req: new Request("https://example.test/api/integrations/whatsapp/webhook", {
      method: "POST",
      headers: { "x-hub-signature-256": signature },
      body,
    }),
    queue: {
      add: (name: string, job: { data: unknown }) => {
        if (name === "incomingMessage" || name === "incomingMessageEcho") {
          queued.push(job.data as IntegrationJobReceiveMessage["data"])
        }
        return Promise.resolve()
      },
    },
  } as never)
  const [job] = queued
  if (!job) {
    throw new Error("the webhook queued no incomingMessage job")
  }
  const { receiveMessage } = await import(
    "../../src/integration/handlers/received-message"
  )
  await receiveMessage(job)
}

const contactsOf = async (world: World) =>
  await db.query.contactModel.findMany({
    where: { workspaceId: world.workspaceId },
    columns: { id: true, phoneNumber: true },
  })

const phoneOf = async (world: World): Promise<string | null | undefined> => {
  const rows = await contactsOf(world)
  expect(rows).toHaveLength(1)
  return rows[0]?.phoneNumber
}

/** What the trigger and the outgoing-webhook emitters were asked to publish. */
const watchEvents = () => {
  const emitters = [
    TriggerEventEmitter.TriggerEventEmitter,
    WebhookEventEmitter.WebhookEventEmitter,
  ]
  const infoUpdated = emitters.map((emitter) =>
    vi.spyOn(emitter, "contactInfoUpdated"),
  )
  const created = emitters.map((emitter) => vi.spyOn(emitter, "contactCreated"))
  return {
    infoUpdatedCalls: () => infoUpdated.flatMap((spy) => spy.mock.calls),
    createdCalls: () => created.flatMap((spy) => spy.mock.calls),
  }
}

describe.skipIf(!hasThrowawayDatabase())(
  "WhatsApp: the wa_id fills the contact's empty phone number as +E.164",
  () => {
    beforeAll(assertThrowawayDatabase)
    afterAll(closeDatabase)
    afterEach(() => {
      vi.restoreAllMocks()
    })

    test("a new contact gets the wa_id as phone, so hasPhone=true lists it and hasPhone=false does not", async () => {
      const world = await buildWorld()
      const waId = `84${numericId().slice(-9)}`

      await receive(world, { from: waId })

      expect(await phoneOf(world)).toBe(`+${waId}`)
      const withPhone = await listIds(world, { hasPhone: true })
      expect(withPhone).toHaveLength(1)
      expect(await listIds(world, { hasPhone: false })).toEqual([])
    })

    test("a phone together with a business-scoped user id is still the phone", async () => {
      const world = await buildWorld()
      const waId = `84${numericId().slice(-9)}`

      await receive(world, { from: waId, userId: "US.13491208655302741918" })

      expect(await phoneOf(world)).toBe(`+${waId}`)
    })

    test("a business-scoped user id (hidden phone) is not a phone number: nothing is written", async () => {
      const world = await buildWorld()

      await receive(world, { from: "", userId: "US.13491208655302741918" })

      expect(await phoneOf(world)).toBeNull()
      expect(await listIds(world, { hasPhone: true })).toEqual([])
      expect(await listIds(world, { hasPhone: false })).toHaveLength(1)
    })

    test("an existing contact keeps its phone number; one with an empty phone is filled by its next message, once", async () => {
      const world = await buildWorld()
      const kept = `84${numericId().slice(-9)}`
      const bare = `84${numericId().slice(-9)}`
      const keptContact = await seedContact({
        workspaceId: world.workspaceId,
        inboxId: world.inboxId,
        channel: "whatsapp",
        sourceId: kept,
      })
      const bareContact = await seedContact({
        workspaceId: world.workspaceId,
        inboxId: world.inboxId,
        channel: "whatsapp",
        sourceId: bare,
      })
      await db.execute(
        sql`update "Contact" set "phoneNumber" = '+84 900 000 111' where id = ${keptContact.contactId}`,
      )
      const phoneById = async (id: string) =>
        (await contactsOf(world)).find((row) => row.id === id)?.phoneNumber

      await receive(world, { from: kept })
      await receive(world, { from: bare })

      expect(await phoneById(keptContact.contactId)).toBe("+84 900 000 111")
      expect(await phoneById(bareContact.contactId)).toBe(`+${bare}`)

      // A member edits it; a later message changes nothing.
      await db.execute(
        sql`update "Contact" set "phoneNumber" = '0901 234 567' where id = ${bareContact.contactId}`,
      )
      await receive(world, { from: bare })
      expect(await phoneById(bareContact.contactId)).toBe("0901 234 567")
    })

    test("a phone written between the read and the fill wins (the write is guarded)", async () => {
      const world = await buildWorld()
      const waId = `84${numericId().slice(-9)}`
      const seeded = await seedContact({
        workspaceId: world.workspaceId,
        inboxId: world.inboxId,
        channel: "whatsapp",
        sourceId: waId,
      })
      const stale = await db.query.contactModel.findFirst({
        where: { id: seeded.contactId },
      })
      if (!stale) {
        throw new Error("seeded contact missing")
      }
      await db.execute(
        sql`update "Contact" set "phoneNumber" = '+84 900 000 222' where id = ${seeded.contactId}`,
      )

      const filled = await contactService.fillEmptyPhoneNumber({
        workspaceId: world.workspaceId,
        existing: stale,
        phoneNumber: `+${waId}`,
      })

      expect(filled).toBeUndefined()
      expect(await phoneOf(world)).toBe("+84 900 000 222")
    })

    test("a contact first created by a Business-app echo gets the recipient's number", async () => {
      const world = await buildWorld()
      const waId = `84${numericId().slice(-9)}`

      await deliverBody(world, echoBody(world, waId))

      expect(await phoneOf(world)).toBe(`+${waId}`)
    })

    test("a redelivered message and a second message change nothing", async () => {
      const world = await buildWorld()
      const waId = `84${numericId().slice(-9)}`

      await receive(world, { from: waId }, "wamid.same")
      await receive(world, { from: waId }, "wamid.same")
      await receive(world, { from: waId })

      expect(await phoneOf(world)).toBe(`+${waId}`)
    })
    test("creating a contact with its phone emits contactCreated with the phone and no contactInfoUpdated", async () => {
      const world = await buildWorld()
      const waId = `84${numericId().slice(-9)}`
      const events = watchEvents()

      await receive(world, { from: waId })

      const created = events.createdCalls()
      expect(created).not.toHaveLength(0)
      for (const call of created) {
        expect(call[3]).toBe(`+${waId}`)
      }
      expect(events.infoUpdatedCalls()).toEqual([])
    })

    test("the lazy fill of an existing contact emits no contactInfoUpdated (no fake Lead)", async () => {
      const world = await buildWorld()
      const waId = `84${numericId().slice(-9)}`
      await seedContact({
        workspaceId: world.workspaceId,
        inboxId: world.inboxId,
        channel: "whatsapp",
        sourceId: waId,
      })
      const events = watchEvents()

      await receive(world, { from: waId })

      expect(await phoneOf(world)).toBe(`+${waId}`)
      expect(events.infoUpdatedCalls()).toEqual([])
      expect(events.createdCalls()).toEqual([])
    })

    test("a hidden-phone contact whose wa_id is revealed later: a typed phone stays, an empty one is filled, no event", async () => {
      const typedWorld = await buildWorld()
      const emptyWorld = await buildWorld()
      const events = watchEvents()
      const reveal = async (world: World, typedPhone?: string) => {
        const userId = `US.${numericId()}`
        const waId = `84${numericId().slice(-9)}`
        await receive(world, { from: "", userId })
        if (typedPhone) {
          await db.execute(
            sql`update "Contact" set "phoneNumber" = ${typedPhone} where "workspaceId" = ${world.workspaceId}`,
          )
        }
        await receive(world, { from: waId, userId })
        return waId
      }

      await reveal(typedWorld, "0901 234 567")
      const waId = await reveal(emptyWorld)

      expect(await phoneOf(typedWorld)).toBe("0901 234 567")
      expect(await phoneOf(emptyWorld)).toBe(`+${waId}`)
      expect(events.infoUpdatedCalls()).toEqual([])
    })

    // Owner decision: a phone cleared on purpose is never refilled by the
    // channel identity; a contact that never had one still is (cases above).
    describe("a phone cleared on purpose stays empty on the next message", () => {
      const markerOf = async (world: World) =>
        (
          await db.query.contactModel.findFirst({
            where: { workspaceId: world.workspaceId },
            columns: { phoneNumberClearedAt: true },
          })
        )?.phoneNumberClearedAt

      const contactIdOf = async (world: World) => {
        const [row] = await contactsOf(world)
        return row?.id as string
      }

      const fillThenClear = async (
        clear: (world: World, contactId: string) => Promise<void>,
      ) => {
        const world = await buildWorld()
        const waId = `84${numericId().slice(-9)}`
        await receive(world, { from: waId })
        expect(await phoneOf(world)).toBe(`+${waId}`)
        const events = watchEvents()

        await clear(world, await contactIdOf(world))
        const emptied = await phoneOf(world)
        await receive(world, { from: waId })
        await receive(world, { from: waId })

        expect(emptied === null || emptied === "").toBe(true)
        expect(await phoneOf(world)).toBe(emptied)
        expect(await markerOf(world)).toBeInstanceOf(Date)
        expect(events.infoUpdatedCalls()).toEqual([])
        return { world, waId }
      }

      test("a member or API clear", async () => {
        await fillThenClear(async (world, id) => {
          await contactService.updateFieldsAndCustomFields(
            { workspaceId: world.workspaceId, id },
            { phoneNumber: "" },
            "operatorEntered",
          )
        })
      })

      test("a flow unset", async () => {
        await fillThenClear(async (world, contactId) => {
          await contactService.unsetRichSystemFieldByKey({
            workspaceId: world.workspaceId,
            contactId,
            fieldName: "phone",
          })
        })
      })

      test("a data-erasure request", async () => {
        await fillThenClear(async (world, id) => {
          await contactService.updateWithInfo(
            { workspaceId: world.workspaceId, id },
            { phoneNumber: null },
            "erased",
          )
        })
      })

      test("a member entering a phone again lifts it, so a later clear and message work again", async () => {
        const { world } = await fillThenClear(async (w, id) => {
          await contactService.updateFieldsAndCustomFields(
            { workspaceId: w.workspaceId, id },
            { phoneNumber: "" },
            "operatorEntered",
          )
        })
        const id = await contactIdOf(world)

        await contactService.updateFieldsAndCustomFields(
          { workspaceId: world.workspaceId, id },
          { phoneNumber: "0901 234 567" },
          "operatorEntered",
        )

        expect(await phoneOf(world)).toBe("0901 234 567")
        expect(await markerOf(world)).toBeNull()
      })

      test("a contact with phone '' and no marker (an older clear) keeps '' on a message", async () => {
        const world = await buildWorld()
        const waId = `84${numericId().slice(-9)}`
        const seeded = await seedContact({
          workspaceId: world.workspaceId,
          inboxId: world.inboxId,
          channel: "whatsapp",
          sourceId: waId,
        })
        await db.execute(
          sql`update "Contact" set "phoneNumber" = '' where id = ${seeded.contactId}`,
        )

        await receive(world, { from: waId })
        await receive(world, { from: waId })

        expect(await phoneOf(world)).toBe("")
        expect(await markerOf(world)).toBeNull()
      })

      test("an empty-phone contact with a phone capture row is not filled", async () => {
        const world = await buildWorld()
        const waId = `84${numericId().slice(-9)}`
        const seeded = await seedContact({
          workspaceId: world.workspaceId,
          inboxId: world.inboxId,
          channel: "whatsapp",
          sourceId: waId,
        })
        await db.execute(sql`
          insert into "ContactInfoCapture"
            ("workspaceId", "sourceType", "sourceId", "infoType", "contactId",
             "contactInboxId", "inboxId", "conversationId", "createdAt")
          values (${world.workspaceId}::bigint, 'broadcast', 1, 'phone',
            ${seeded.contactId}::bigint, 1, ${world.inboxId}::bigint, 1, now())
        `)

        await receive(world, { from: waId })

        expect(await phoneOf(world)).toBeNull()
      })

      test("clearing a phone the contact never had records the intent and the next message keeps it empty", async () => {
        const world = await buildWorld()
        const waId = `84${numericId().slice(-9)}`
        await seedContact({
          workspaceId: world.workspaceId,
          inboxId: world.inboxId,
          channel: "whatsapp",
          sourceId: waId,
        })
        const id = await contactIdOf(world)

        await contactService.updateFieldsAndCustomFields(
          { workspaceId: world.workspaceId, id },
          { phoneNumber: "" },
          "operatorEntered",
        )
        await receive(world, { from: waId })

        expect(await markerOf(world)).toBeInstanceOf(Date)
        expect([null, ""]).toContain(await phoneOf(world))
      })
    })
  },
)
