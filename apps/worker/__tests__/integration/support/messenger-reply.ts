import { createId } from "@chatbotx.io/utils"
import {
  aiAgentQueue,
  chatQueue,
  integrationQueue,
} from "@chatbotx.io/worker-config"
import { vi } from "vitest"
import {
  customerMessageBody,
  deliverMessengerBody,
  type InboxFiltersWorld,
  newCustomer,
} from "./inbox-filters-world"
import { outboundHttp } from "./outbound-http"
import { META_VERSION } from "./post-channel-case-types"

type Job = { data: never; type: string }

const SEND_URL = `https://graph.facebook.com/${META_VERSION}/me/messages`
const MAX_JOBS = 30

const runJobs = async (jobs: Job[]): Promise<void> => {
  const { processIncomingMessage } = await import(
    "../../../src/integration/handlers/incoming-message"
  )
  const { processAutomatedResponse } = await import(
    "../../../src/integration/handlers/automated-response"
  )
  const { runFlowNode } = await import("../../../src/integration/handlers/flow")
  const { sendChatMessage, sendFlowStep } = await import(
    "../../../src/chat/handlers/send-flow-step"
  )
  const { sendMessageToChannel } = await import(
    "../../../src/chat/handlers/send-message"
  )
  const handlers: Record<string, (data: never) => Promise<unknown>> = {
    incomingMessage: processIncomingMessage,
    processAutomatedResponse,
    sendChannelMessage: sendMessageToChannel,
    sendChatMessage,
    sendFlow: (data) =>
      runFlowNode(data, { flowExecutionKey: `e2e.${createId()}` }),
    sendFlowMessage: sendFlowStep,
  }
  // Handlers add jobs while this runs.
  for (let index = 0; index < jobs.length; index++) {
    if (index >= MAX_JOBS) {
      throw new Error("the job chain does not end")
    }
    const job = jobs[index]
    if (!job || job.type === "notifyIncomingMessage") {
      continue
    }
    const handler = handlers[job.type]
    if (!handler) {
      throw new Error(`unhandled queued job ${job.type}`)
    }
    await handler(job.data)
  }
}

/** One contact message in, the texts sent back to them out. */
export const say = async (
  world: InboxFiltersWorld,
  text: string,
): Promise<string[]> => {
  const jobs: Job[] = []
  const record = (_name: unknown, job: unknown) => {
    jobs.push(job as Job)
    return Promise.resolve({ id: `job.${jobs.length}` } as never)
  }
  vi.spyOn(aiAgentQueue, "add").mockImplementation(record)
  vi.spyOn(integrationQueue, "add").mockImplementation(record)
  vi.spyOn(chatQueue, "add").mockImplementation(record)
  vi.spyOn(chatQueue, "addBulk").mockImplementation((batch) =>
    Promise.all(batch.map(({ name, data }) => record(name, data))),
  )

  const customer = newCustomer("Test Customer")
  jobs.push(
    ...(
      await deliverMessengerBody(
        customerMessageBody(world, customer, new Date(), { text }),
      )
    ).map(({ data, name }) => ({ data: data as never, type: name })),
  )
  await runJobs(jobs)

  return outboundHttp
    .callsTo("POST", SEND_URL)
    .map(({ body }) => JSON.parse(body))
    .filter(({ recipient }) => recipient?.id === customer.psid)
    .flatMap(({ message }) => (message?.text ? [message.text] : []))
}
