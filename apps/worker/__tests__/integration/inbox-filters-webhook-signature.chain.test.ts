import { createHmac } from "node:crypto"
import { db } from "@chatbotx.io/database/client"
import { integration as messengerIntegration } from "@chatbotx.io/integration-messenger"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  buildMessengerWorld,
  customerMessageBody,
  listIds,
  newCustomer,
  runQueuedJobs,
} from "./support/inbox-filters-world"
import { json, outboundHttp } from "./support/outbound-http"
import { CLIENT_SECRET, VERIFY_TOKEN } from "./support/post-channel-case-types"
import {
  assertThrowawayDatabase,
  closeDatabase,
  hasThrowawayDatabase,
} from "./support/real-database"
import {
  buildRoutingWorld,
  messagesOf,
  postWebhook,
  runJobs,
  standbyMessages,
  stateOf,
  textMessage,
  CLIENT_SECRET as WHATSAPP_SECRET,
} from "./support/whatsapp-routing"

/**
 * The signature gate in front of every writer of the inbox filters. A webhook
 * is signed with HMAC-SHA256 over the exact body; whatever else arrives must
 * queue no job and change no list, for both providers the filters read:
 * valid, missing, wrong secret, one byte changed after signing, and malformed
 * digests. The signed delivery must still work, so the refusals are not
 * explained by a broken harness.
 */

const MESSENGER_URL = "https://example.test/api/integrations/messenger/webhook"

const sign = (raw: string, secret: string): string =>
  `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`

/** One byte of the text changes: same length, different body. */
const flipOneByte = (raw: string, text: string): string => {
  const changed = `${text.slice(0, -1)}${text.endsWith("x") ? "y" : "x"}`
  expect(changed).not.toBe(text)
  expect(changed).toHaveLength(text.length)
  return raw.replace(text, changed)
}

describe.skipIf(!hasThrowawayDatabase())(
  "inbox filter writers: webhook signatures",
  () => {
    beforeAll(async () => {
      await assertThrowawayDatabase()
      outboundHttp.start()
      outboundHttp.reset()
      // The Meta Business agent eligibility read of a WhatsApp delivery: refused.
      outboundHttp.onHost("GET", "api.facebook.com", () =>
        json({ error: { code: 100, message: "not available" } }, 400),
      )
    })
    afterAll(async () => {
      expect(outboundHttp.unexpected()).toEqual([])
      outboundHttp.stop()
      await closeDatabase()
    })

    describe("Messenger", () => {
      const TEXT = "signed hello"

      const post = async (
        raw: string,
        signature: string | null,
      ): Promise<{ name: string; data: unknown }[]> => {
        const jobs: { name: string; data: unknown }[] = []
        await messengerIntegration.handleRequest({
          config: { clientSecret: CLIENT_SECRET, verifyToken: VERIFY_TOKEN },
          queue: {
            add: (name: string, job: { data: unknown }) => {
              jobs.push({ name, data: job.data })
              return Promise.resolve()
            },
          },
          req: new Request(MESSENGER_URL, {
            body: raw,
            headers:
              signature === null ? {} : { "x-hub-signature-256": signature },
            method: "POST",
          }),
        } as never)
        return jobs
      }

      const setup = async () => {
        const world = await buildMessengerWorld()
        const customer = newCustomer("Sig Tester")
        const raw = JSON.stringify(
          customerMessageBody(world, customer, new Date(), { text: TEXT }),
        )
        return { customer, raw, world }
      }

      const knownContact = async (
        world: Awaited<ReturnType<typeof setup>>["world"],
        psid: string,
      ) =>
        await db.query.contactInboxModel.findFirst({
          where: { inboxId: world.inboxId, sourceId: psid },
        })

      test("a correctly signed delivery queues the message and lists the conversation", async () => {
        const { customer, raw, world } = await setup()

        const jobs = await post(raw, sign(raw, CLIENT_SECRET))
        await runQueuedJobs(jobs.map(({ name, data }) => ({ name, data })))

        expect(jobs.map((job) => job.name)).toEqual(["incomingMessage"])
        expect(await listIds(world)).toHaveLength(1)
        expect(await knownContact(world, customer.psid)).toBeDefined()
      })

      const refusals: [string, (raw: string) => [string, string | null]][] = [
        ["a missing header", (raw) => [raw, null]],
        ["an empty header", (raw) => [raw, ""]],
        ["a wrong secret", (raw) => [raw, sign(raw, "another-secret")]],
        [
          "one byte changed after signing",
          (raw) => [flipOneByte(raw, TEXT), sign(raw, CLIENT_SECRET)],
        ],
        [
          "the signature of another body",
          (raw) => [raw, sign('{"object":"page"}', CLIENT_SECRET)],
        ],
        [
          "a digest that is not hexadecimal",
          (raw) => [raw, `sha256=${"z".repeat(64)}`],
        ],
        [
          "a truncated digest",
          (raw) => [raw, sign(raw, CLIENT_SECRET).slice(0, -2)],
        ],
        [
          "a digest without the algorithm prefix",
          (raw) => [raw, sign(raw, CLIENT_SECRET).slice("sha256=".length)],
        ],
      ]

      test("the algorithm label is not read: a valid digest under another label is accepted", async () => {
        // Current behaviour, pinned so a change is noticed: the header is split
        // at "=" and only the digest is compared with the HMAC-SHA256 of the body.
        const { raw } = await setup()

        const jobs = await post(
          raw,
          sign(raw, CLIENT_SECRET).replace("sha256", "sha1"),
        )

        expect(jobs.map((job) => job.name)).toEqual(["incomingMessage"])
      })

      test.each(
        refusals,
      )("%s queues no job and creates nothing", async (_label, tamper) => {
        const { customer, raw, world } = await setup()
        const [body, signature] = tamper(raw)

        await expect(post(body, signature)).rejects.toThrow(
          "Webhook processing failed",
        )

        expect(await knownContact(world, customer.psid)).toBeUndefined()
        expect(await listIds(world)).toEqual([])
      })
    })

    describe("WhatsApp", () => {
      const TEXT = "signed whatsapp hello"
      const prepare = async () => {
        const world = await buildRoutingWorld()
        const body = standbyMessages(world, textMessage(world, TEXT))
        return { body, raw: JSON.stringify(body), world }
      }

      test("a correctly signed delivery queues a job and stores the message", async () => {
        const { body, world } = await prepare()

        const { jobs } = await postWebhook(body)
        await runJobs(jobs)

        expect(jobs.length).toBeGreaterThan(0)
        expect(
          (await messagesOf(world)).map((message) => message.text),
        ).toContain(TEXT)
      })

      const refusals: [
        string,
        (raw: string) => { raw: string; signature: string | null },
      ][] = [
        ["a missing header", (raw) => ({ raw, signature: null })],
        [
          "a wrong secret",
          (raw) => ({ raw, signature: sign(raw, "another-secret") }),
        ],
        [
          "one byte changed after signing",
          (raw) => ({
            raw: flipOneByte(raw, TEXT),
            signature: sign(raw, WHATSAPP_SECRET),
          }),
        ],
        [
          "the signature of another body",
          (raw) => ({ raw, signature: sign("{}", WHATSAPP_SECRET) }),
        ],
        [
          "a digest without the algorithm prefix",
          (raw) => ({
            raw,
            signature: sign(raw, WHATSAPP_SECRET).slice("sha256=".length),
          }),
        ],
      ]

      test.each(
        refusals,
      )("%s queues no job and stores nothing", async (_label, tamper) => {
        const { raw, world } = await prepare()
        const { raw: sent, signature } = tamper(raw)

        await expect(
          postWebhook(JSON.parse(sent), { signature }),
        ).rejects.toThrow("signature verification failed")

        expect((await stateOf(world)).stored).toBeNull()
        expect(await messagesOf(world)).toHaveLength(0)
      })
    })
  },
)
