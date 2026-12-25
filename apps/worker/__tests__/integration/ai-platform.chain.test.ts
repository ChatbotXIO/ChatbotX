import "@chatbotx.io/business/audit"
import { Readable } from "node:stream"
import { resolvePlatformRun } from "@chatbotx.io/ai/platform"
import {
  aiContextStore,
  generateCallSummary,
  searchAIFiles,
} from "@chatbotx.io/ai/server"
import { aiAgentService, aiFileService } from "@chatbotx.io/business"
import {
  aiPlatformCreditService,
  aiPlatformModelService,
  aiPlatformWorkspaceService,
  aiPlatformCredentialService as credentials,
  aiPlatformTransactionService as transactions,
} from "@chatbotx.io/business/ai-platform"
import { withPlatformOperation } from "@chatbotx.io/business/ai-platform/runtime"
import { embeddingModelOf } from "@chatbotx.io/database/partials"
import { uploader } from "@chatbotx.io/filesystem"
import { aiDeleteMessageHistoryDefaultFn } from "@chatbotx.io/flow-config"
import {
  aiAgentQueue,
  getQueueConnection,
  heavyQueue,
} from "@chatbotx.io/worker-config"
import { DelayedError, type Processor, Queue, QueueEvents } from "bullmq"
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest"
import { processPendingEmbedding } from "../../src/ai-agent/handlers/process-pending-embeddings"
import { processAIFile } from "../../src/heavy/handlers/process-ai-file"
import { handleAIDeleteMessageHistory } from "../../src/integration/handlers/delete-message-history"
import { createQueueWorker } from "../../src/lib/create-queue-worker"
import { armSend, buildMessengerWorld } from "./support/inbox-filters-world"
import { say } from "./support/messenger-reply"
import { outboundHttp } from "./support/outbound-http"
import { assertThrowawayDatabase, closeDatabase } from "./support/real-database"
import {
  seedAiCredits,
  seedContact,
  seedPendingChunk,
  seedSiblingWorkspace,
  seedWebchatChannel,
  seedWorkspace,
} from "./support/seed"

const scope = { kind: "platform" } as const
const provider = "openai"
const model = "gpt-5.4-mini"
const embedding = embeddingModelOf.openai
const imageModel = "gpt-image-2.6-sunburst"
const speechModel = "tts-1"
const transcriptionModel = "gpt-transcribe"
const endpoint = "https://api.openai.com/v1/responses"
const usage = { inputTokens: 800, outputTokens: 100 }
const pricing = {
  type: "token",
  inputMicroUsdPer1M: 1_000_000,
  outputMicroUsdPer1M: 2_000_000,
} as const

beforeAll(async () => {
  await assertThrowawayDatabase()
  outboundHttp.start()
  await credentials.saveKey({
    scope,
    provider,
    apiKey: "platform-fixture-only",
  })
  await aiPlatformModelService.addSuggested({
    scope,
    provider,
    models: [model, embedding, imageModel, transcriptionModel],
  })
  const entries = await aiPlatformModelService.listProvider({
    provider,
    userId: null,
  })
  if (!entries.some((entry) => entry.model === speechModel)) {
    await aiPlatformModelService.add({
      scope,
      provider,
      input: {
        name: "Test TTS",
        model: speechModel,
        providerModel: speechModel,
        capabilities: ["textToSpeech"],
      },
    })
  }
  await setPrices(pricing)
  await credentials.setActiveProvider({ scope, provider })
})

async function setPrices(chatPrice: {
  type: "token"
  inputMicroUsdPer1M: number
  outputMicroUsdPer1M: number
}) {
  const config = await credentials.listForScope(scope)
  const active = config.providers.find((entry) => entry.provider === provider)
  if (!active) {
    throw new Error("Missing test provider")
  }
  await credentials.saveModels({
    scope,
    provider,
    expectedVersion: active.modelsVersion,
    models: [
      { model, pricing: chatPrice },
      {
        model: imageModel,
        pricing: { type: "perCall", microUsdPerCall: 2000 },
      },
      {
        model: speechModel,
        pricing: { type: "perCall", microUsdPerCall: 500 },
      },
      {
        model: transcriptionModel,
        pricing: { type: "perMinute", microUsdPerMinute: 6000 },
      },
      {
        model: embedding,
        pricing: { type: "embedding", inputMicroUsdPer1M: 1_000_000 },
      },
    ],
    defaultModels: { chat: model, embedding },
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  const unexpected = outboundHttp.unexpected()
  outboundHttp.reset()
  expect(unexpected).toEqual([])
})
afterAll(async () => {
  outboundHttp.stop()
  await closeDatabase()
})

const history = async (workspaceId: string) => {
  const now = Date.now()
  const from = new Date(now - 86_400_000).toISOString().slice(0, 10)
  const to = new Date(now).toISOString().slice(0, 10)
  return (await transactions.listForScope({ scope, workspaceId, from, to }))
    .rows
}

function streamReply(text: string) {
  const item = {
    type: "message",
    id: "msg_1",
    role: "assistant",
    status: "in_progress",
    content: [],
  }
  const response = {
    id: "resp_1",
    model,
    created_at: Math.floor(Date.now() / 1000),
  }
  const events = [
    {
      type: "response.created",
      response: { ...response, status: "in_progress" },
    },
    { type: "response.output_item.added", output_index: 0, item },
    {
      type: "response.output_text.delta",
      output_index: 0,
      item_id: item.id,
      content_index: 0,
      delta: text,
      logprobs: [],
    },
    {
      type: "response.output_item.done",
      output_index: 0,
      item: {
        ...item,
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    },
    {
      type: "response.completed",
      response: {
        ...response,
        status: "completed",
        usage: {
          input_tokens: usage.inputTokens,
          output_tokens: usage.outputTokens,
          total_tokens: 900,
        },
      },
    },
  ]
  return new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  )
}

test.each([
  false,
  true,
])("a signed message gets one paid platform reply (rich=%s)", async (isRichResponse) => {
  const world = await buildMessengerWorld()
  await seedAiCredits(world.ownerId, 10)
  await aiPlatformWorkspaceService.setEnabled({
    workspaceId: world.workspaceId,
    enabled: true,
    autoReply: true,
  })
  await aiAgentService.create(world.workspaceId, {
    name: "Support",
    prompt: "Answer the question.",
    messages: [],
    models: [],
    temperature: 0.2,
    maxOutputTokens: 256,
    tools: [],
    isDefault: true,
    isRichResponse,
  })
  armSend()
  const answer = "Ticket 2041 is ready."
  const response = isRichResponse
    ? JSON.stringify({
        messages: [
          { message: { text: answer } },
          { message: { text: "See you soon." } },
        ],
        actions: [],
      })
    : answer
  outboundHttp.on("POST", endpoint, () => streamReply(response))
  const replies = await say(world, "Is ticket 2041 ready?")
  const calls = outboundHttp.callsTo("POST", endpoint)
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0].body).model).toBe(model)
  expect(calls[0].body).toContain("Is ticket 2041 ready?")
  expect(replies).toEqual(isRichResponse ? [answer, "See you soon."] : [answer])
  expect(await history(world.workspaceId)).toEqual([
    expect.objectContaining({
      model,
      status: "settled",
      free: false,
      creditsCharged: "1.300",
    }),
  ])
  expect(await aiPlatformCreditService.getCredits(world.ownerId)).toMatchObject(
    { remaining: "8.700000" },
  )
})

test("FL-01 clears a Webchat conversation's cached history without a debit", async () => {
  const { workspace, owner } = await seedWorkspace()
  const workspaceId = workspace.id
  await seedAiCredits(owner.id, 10)
  await aiPlatformWorkspaceService.setEnabled({ workspaceId, enabled: true })
  const { inboxId } = await seedWebchatChannel(workspaceId)
  const { conversationId, contactId } = await seedContact({
    workspaceId,
    inboxId,
    channel: "webchat",
    sourceId: crypto.randomUUID(),
  })
  await aiContextStore.update(conversationId, {
    summary: "Old ticket",
    history: [{ role: "user", content: "AZ482" }],
  })
  expect(await aiContextStore.get(conversationId)).toMatchObject({
    summary: "Old ticket",
  })
  const result = await handleAIDeleteMessageHistory({
    conversation: {
      id: conversationId,
      workspaceId,
      contactId,
      sourceId: null,
    },
    contactInbox: { lastMessageAt: null },
    step: aiDeleteMessageHistoryDefaultFn({ provider: "aiPlatform" }),
  } as never)
  expect(result.status).toBe("success")
  expect(await aiContextStore.get(conversationId)).toBeNull()
  expect(await history(workspaceId)).toEqual([])
  expect(await aiPlatformCreditService.getCredits(owner.id)).toMatchObject({
    used: "0.000000",
  })
})

test.each([
  ["FL-02", { stepType: "aiGenerateText" }, model, "1.300"],
  ["FL-03", { stepType: "aiGenerateTextAgent" }, model, "1.300"],
  ["FL-04", { stepType: "aiAnalyzeImage" }, model, "1.300"],
  ["FL-05", { stepType: "aiExtractData", inputType: "text" }, model, "1.300"],
  ["FL-06", { stepType: "aiExtractData", inputType: "image" }, model, "1.300"],
  ["FL-07", { stepType: "aiExtractData", inputType: "file" }, model, "1.300"],
  ["FL-08", { stepType: "aiGenerateImage" }, imageModel, "2.600"],
  ["FL-09", { stepType: "aiEditImage" }, imageModel, "2.600"],
  ["FL-10", { stepType: "aiTextToSpeech" }, speechModel, "0.650"],
  ["FL-11", { stepType: "aiSpeechToText" }, transcriptionModel, "3.900"],
] as const)("%s resolves the selected capability and settles its actual billing unit", async (_label, step, expectedModel, creditsCharged) => {
  const { workspace, owner } = await seedWorkspace()
  const workspaceId = workspace.id
  await seedAiCredits(owner.id, 10)
  await aiPlatformWorkspaceService.setEnabled({
    workspaceId,
    enabled: true,
    autoReply: false,
  })
  const { billing, modelId } = await resolvePlatformRun({
    workspaceId,
    step,
    modelId: step.stepType === "aiGenerateTextAgent" ? model : "",
  })
  expect(modelId).toBe(expectedModel)
  const call = await billing.begin(AbortSignal.timeout(10_000))
  const evidence =
    expectedModel === transcriptionModel ? { audioDurationMs: 30_000 } : usage
  await call.complete({ providerOutcome: "completed", usage: evidence })
  expect(await history(workspaceId)).toEqual([
    expect.objectContaining({
      feature: step.stepType,
      model: expectedModel,
      status: "settled",
      creditsCharged,
    }),
  ])
  expect(await aiPlatformCreditService.getCredits(owner.id)).toMatchObject({
    used: `${creditsCharged}000`,
  })
})

test("an explicit Platform call summary uses the chat default and charges once even with Auto Reply off", async () => {
  const { workspace, owner } = await seedWorkspace()
  await seedAiCredits(owner.id, 10)
  await aiPlatformWorkspaceService.setEnabled({
    workspaceId: workspace.id,
    enabled: true,
    autoReply: false,
  })
  const summary = {
    summary: "A quote was requested.",
    keyPoints: ["Price"],
    actionItems: ["Send quote"],
  }
  outboundHttp.on("POST", endpoint, () =>
    Response.json({
      id: "resp_summary",
      model,
      created_at: Math.floor(Date.now() / 1000),
      status: "completed",
      output: [
        {
          type: "message",
          id: "msg_summary",
          role: "assistant",
          status: "completed",
          content: [
            {
              type: "output_text",
              text: JSON.stringify(summary),
              annotations: [],
            },
          ],
        },
      ],
      usage: { input_tokens: 800, output_tokens: 100, total_tokens: 900 },
    }),
  )
  expect(
    await generateCallSummary({
      workspaceId: workspace.id,
      provider: "aiPlatform",
      transcriptText: "[Customer] Please send me a quote.",
    }),
  ).toEqual(summary)
  const calls = outboundHttp.callsTo("POST", endpoint)
  expect(calls).toHaveLength(1)
  expect(calls[0].body).toContain("Please send me a quote.")
  expect(await history(workspace.id)).toEqual([
    expect.objectContaining({
      model,
      status: "settled",
      creditsCharged: "1.300",
    }),
  ])
})

test("usage keeps the price at admission and the next step stops when both balances are spent", async () => {
  const { workspace, owner } = await seedWorkspace()
  const workspaceId = workspace.id
  await seedAiCredits(owner.id, 2.9, 1)
  await aiPlatformWorkspaceService.setEnabled({ workspaceId, enabled: true })
  const start = async () => {
    const { billing } = await resolvePlatformRun({
      workspaceId,
      capability: "chat",
    })
    return billing.begin(AbortSignal.timeout(15_000))
  }
  const first = await start()
  try {
    await setPrices({
      type: "token",
      inputMicroUsdPer1M: 2_000_000,
      outputMicroUsdPer1M: 4_000_000,
    })
    await first.complete({ providerOutcome: "completed", usage })
    expect(
      await transactions.findForScope({ scope, callId: first.callId }),
    ).toMatchObject({ pricing, creditsCharged: "1.300" })
    expect(await aiPlatformCreditService.getCredits(owner.id)).toMatchObject({
      remaining: "2.600000",
    })
    const second = await start()
    await second.complete({ providerOutcome: "completed", usage })
    expect(
      await transactions.findForScope({ scope, callId: second.callId }),
    ).toMatchObject({ creditsCharged: "2.600" })
    await expect(start()).rejects.toMatchObject({ reason: "creditsExhausted" })
    expect(await history(workspaceId)).toHaveLength(2)
    expect(await aiPlatformCreditService.getCredits(owner.id)).toMatchObject({
      used: "3.900000",
      remaining: "0.000000",
    })
  } finally {
    await setPrices(pricing)
  }
})

test("a private upload is searchable only in its workspace and reindex reuses the paid vector", async () => {
  const { workspace, owner } = await seedWorkspace()
  const workspaceId = workspace.id
  const sibling = await seedSiblingWorkspace(owner.id)
  await seedAiCredits(owner.id, 10)
  await aiPlatformWorkspaceService.setEnabled({ workspaceId, enabled: true })
  const upload = vi
    .spyOn(uploader, "putObject")
    .mockResolvedValue({ $metadata: {} })
  vi.spyOn(uploader, "getPresignedDownload").mockResolvedValue(
    "https://storage.example.test/file",
  )
  const remove = vi
    .spyOn(uploader, "deleteObject")
    .mockResolvedValue({ $metadata: {} })
  const enqueue = vi
    .spyOn(heavyQueue, "add")
    .mockResolvedValue({ id: "heavy" } as never)
  const bulk = vi.spyOn(aiAgentQueue, "addBulk").mockResolvedValue([])
  const url = "https://api.openai.com/v1/embeddings"
  outboundHttp.on("POST", url, () =>
    Response.json({
      data: [
        { object: "embedding", index: 0, embedding: new Array(1536).fill(1) },
      ],
      model: embedding,
      usage: { prompt_tokens: 100, total_tokens: 100 },
    }),
  )
  const file = new File(["The return code is AZ482."], "returns.txt", {
    type: "text/plain",
  })
  const created = await aiFileService.create(workspaceId, { file })
  const [path, body, options] = upload.mock.calls[0]
  expect(options?.ACL).toBe("private")
  const read = vi
    .spyOn(uploader, "getObjectStream")
    .mockImplementation(async () => ({
      stream: Readable.from([Buffer.from(body as Uint8Array)]),
    }))
  const processUpload = async (index: number) => {
    const job = enqueue.mock.calls[index][1]
    if (job?.type !== "processAIFile") {
      throw new Error("Expected file processing job")
    }
    await processAIFile(job.data)
    expect(read).toHaveBeenLastCalledWith(path)
  }
  await processUpload(0)
  const pending = bulk.mock.calls[0][0]
  expect(pending).toHaveLength(1)
  const job = pending?.[0].data
  if (job?.type !== "processPendingEmbedding") {
    throw new Error("Expected an embedding job")
  }
  await processPendingEmbedding(job.data)
  const query = {
    workspaceId,
    fileIds: [created.id],
    query: "return code",
    expectedText: "AZ482",
  }
  await expect(
    searchAIFiles({ ...query, workspaceId: sibling }),
  ).rejects.toMatchObject({ httpStatusCode: 404 })
  const result = await searchAIFiles(query)
  expect(result.expected?.verdict).toBe("inTopResults")
  expect(result.results).toEqual([
    expect.objectContaining({
      fileId: created.id,
      agentVisible: true,
      content: expect.stringContaining("AZ482"),
    }),
  ])
  const target = { workspaceId, id: created.id }
  const { coalesced } = await aiFileService.reindex(target)
  expect(coalesced).toBe(false)
  await processUpload(1)
  expect(bulk).toHaveBeenCalledTimes(1)
  await aiFileService.delete(target)
  expect(remove).toHaveBeenCalledWith(path)
  expect(
    await aiFileService.findEmbedding(job.data.aiEmbeddingId),
  ).toBeUndefined()
  await expect(searchAIFiles(query)).rejects.toMatchObject({
    httpStatusCode: 404,
  })
  expect(outboundHttp.callsTo("POST", url)).toHaveLength(2)
  expect(await aiPlatformCreditService.getCredits(owner.id)).toMatchObject({
    used: "0.260000",
  })
})

test("reindex while the provider is embedding discards the late vector but records its cost", async () => {
  const { workspace, owner } = await seedWorkspace()
  const workspaceId = workspace.id
  await seedAiCredits(owner.id, 10)
  await aiPlatformWorkspaceService.setEnabled({ workspaceId, enabled: true })
  const modelKey = `openai:${embedding}`
  const { aiFileId, aiEmbeddingId, runId } = await seedPendingChunk(
    workspaceId,
    modelKey,
  )
  const queued = vi
    .spyOn(heavyQueue, "add")
    .mockResolvedValue({ id: "reindex" } as never)
  const url = "https://api.openai.com/v1/embeddings"
  const processChunk = (id: string) =>
    withPlatformOperation(
      { operationId: id, feature: "processPendingEmbedding", background: true },
      () => processPendingEmbedding({ aiEmbeddingId, runId: id, modelKey }),
    )
  let nextRunId: string | undefined
  outboundHttp.on("POST", url, async () => {
    // Reclaim the stale run before returning the old response. Same chunk
    // and model, so only the run ID can prevent the stale write.
    if (!nextRunId) {
      const { file } = await aiFileService.reindex({
        workspaceId,
        id: aiFileId,
      })
      nextRunId = file.processingRun?.id
    }
    return Response.json({
      data: [
        { object: "embedding", index: 0, embedding: new Array(1536).fill(1) },
      ],
      model: embedding,
      usage: { prompt_tokens: 100, total_tokens: 100 },
    })
  })
  await processChunk(runId)
  expect(queued).toHaveBeenCalledTimes(1)
  if (!nextRunId || nextRunId === runId) {
    throw new Error("Expected a new processing run")
  }
  expect(await aiFileService.findEmbedding(aiEmbeddingId)).toMatchObject({
    status: "pending",
  })
  await processChunk(runId)
  expect(outboundHttp.callsTo("POST", url)).toHaveLength(1)
  expect(
    await aiFileService.markProcessingRunStarted({
      workspaceId,
      aiFileId,
      runId: nextRunId,
    }),
  ).toBe(true)
  await processChunk(nextRunId)
  expect(await aiFileService.findEmbedding(aiEmbeddingId)).toMatchObject({
    status: "success",
  })
  expect(outboundHttp.callsTo("POST", url)).toHaveLength(2)
  const rows = await history(workspaceId)
  const details = await Promise.all(
    rows.map(({ callId }) => transactions.findForScope({ scope, callId })),
  )
  expect(details.map((row) => row?.businessOutcome).sort()).toEqual([
    "notStored",
    "stored",
  ])
  expect(await aiPlatformCreditService.getCredits(owner.id)).toMatchObject({
    used: "0.260000",
  })
})

type JobData = { type: string; data: { workspaceId: string; retry: boolean } }

test("two workspaces share one owner balance across concurrent jobs, retry and same-attempt redelivery", async () => {
  const { workspace, owner } = await seedWorkspace()
  const sibling = await seedSiblingWorkspace(owner.id)
  await seedAiCredits(owner.id, 200)
  await aiPlatformWorkspaceService.setEnabled({
    workspaceId: workspace.id,
    enabled: true,
  })
  const options = {
    connection: getQueueConnection("aiAgent"),
    prefix: `test-${crypto.randomUUID()}`,
  }
  const queue = new Queue<JobData>("aiAgent", options)
  const events = new QueueEvents("aiAgent", options)
  const ready = Promise.withResolvers<void>()
  const admitted = new Set<string>()
  const settled = new Set<string>()
  const processCall: Processor<JobData> = async (job, token) => {
    const { workspaceId, retry } = job.data.data
    const { billing } = await resolvePlatformRun({
      workspaceId,
      capability: "chat",
    })
    const signal = AbortSignal.timeout(10_000)
    if (settled.has(workspaceId)) {
      await expect(billing.begin(signal)).rejects.toMatchObject({
        reason: "callReplayed",
      })
      return "replay suppressed"
    }
    const call = await billing.begin(signal)
    if (retry && job.attemptsMade === 0) {
      await call.complete({ providerOutcome: "error" })
      throw new Error("Transient provider failure")
    }
    admitted.add(workspaceId)
    if (admitted.size === 2) {
      ready.resolve()
    }
    await ready.promise
    await call.complete({ providerOutcome: "completed", usage })
    // BullMQ re-delivers the same job without incrementing attemptsMade.
    settled.add(workspaceId)
    await job.moveToDelayed(Date.now() + 20, token)
    throw new DelayedError()
  }
  const worker = createQueueWorker<JobData>("aiAgent", processCall, {
    prefix: options.prefix,
    concurrency: 2,
  })
  try {
    await events.waitUntilReady()
    const jobs = await queue.addBulk(
      [workspace.id, sibling].map((workspaceId, index) => ({
        name: "chat",
        data: { type: "chat", data: { workspaceId, retry: index === 0 } },
        opts: { attempts: 2 },
      })),
    )
    const results = await Promise.all(
      jobs.map((job) => job.waitUntilFinished(events, 15_000)),
    )
    expect(results).toEqual(["replay suppressed", "replay suppressed"])
    const first = await history(workspace.id)
    expect(first).toHaveLength(2)
    expect(first).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "failed", creditsCharged: "0.000" }),
        expect.objectContaining({ status: "settled", creditsCharged: "1.300" }),
      ]),
    )
    const details = await Promise.all(
      first.map(({ callId }) => transactions.findForScope({ scope, callId })),
    )
    expect(details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          jobId: jobs[0].id,
          attempt: 1,
          status: "failed",
        }),
        expect.objectContaining({
          jobId: jobs[0].id,
          attempt: 2,
          retrySource: "job",
          status: "settled",
        }),
      ]),
    )
    expect(details[0]?.runId).toBe(details[1]?.runId)
    expect(await history(sibling)).toEqual([
      expect.objectContaining({ status: "settled", creditsCharged: "1.300" }),
    ])
    expect(await aiPlatformCreditService.getCredits(owner.id)).toMatchObject({
      used: "2.600000",
      remaining: "197.400000",
    })
  } finally {
    ready.resolve()
    await worker.close()
    await events.close()
    await queue.close()
  }
})
