import {
  type AIAgentModelConfig,
  type AIAgentProvider,
  aiAgentProviders,
  type PostAiChoice,
  type PostAiChoices,
  type PostAiTask,
} from "@chatbotx.io/database/partials"
import { socialPostAiSettingsRepository } from "@chatbotx.io/database/repositories"
import {
  aiTextToSpeechModelTypes,
  aiTextToSpeechVoiceTypes,
  platformSpeechVoices,
} from "@chatbotx.io/flow-config"
import {
  ELEVENLABS_DEFAULT_MODEL,
  ELEVENLABS_MODEL_IDS,
  VOICE_ID_MAX_LENGTH,
} from "@chatbotx.io/utils/elevenlabs"
import {
  AI_VIDEO_DEFAULT_RESOLUTION,
  AI_VIDEO_DEFAULT_WATERMARK,
  aiVideoResolutionRefusalOf,
  SEEDANCE_DEFAULT_MODELS,
  type SeedanceVendor,
  seedanceModelsOf,
  seedanceVendorOfAuth,
  seedanceVendorOfModel,
} from "@chatbotx.io/utils/video-models"
import {
  type AiPlatformWorkspaceStatus,
  aiPlatformWorkspaceService,
} from "../ai-platform/workspace-service"
import {
  ChatbotXException,
  notFoundException,
  validationException,
} from "../errors"
import { integrationClaudeService } from "../integration-claude/service"
import { integrationDeepSeekService } from "../integration-deepseek/service"
import { integrationElevenLabsService } from "../integration-elevenlabs/service"
import { integrationGeminiService } from "../integration-gemini/service"
import { integrationMuseService } from "../integration-muse/service"
import { integrationOpenAIService } from "../integration-openai/service"
import { integrationOpenaiCompatibleService } from "../integration-openai-compatible/service"
import { integrationOpenRouterService } from "../integration-openrouter/service"
import { integrationSeedanceService } from "../integration-seedance/service"

import {
  type AiModelChoice,
  isAiIntegrationId,
  modelConfigFromChoice,
  PLATFORM_DEFAULT_MODEL,
  type PostAiCatalog,
  type PostAiOption,
  videoSettingsOf,
} from "./model-choice"

export const AI_NOT_CONNECTED_CODE = "aiNotConnected"

/** 409 with a `data.fix` (and `data.url`) so an agent knows what to open. */
export const aiNotConnectedException = (workspaceId: string) => {
  const error = new ChatbotXException(
    "No AI integration is connected. Open Settings > Integrations, choose OpenAI, Gemini or Claude and paste an API key.",
    AI_NOT_CONNECTED_CODE,
    409,
  )
  error.data = {
    fix: "Connect an AI integration in Settings > Integrations, then call again.",
    url: `/space/${workspaceId}/settings/integrations`,
  }
  return error
}

/**
 * Connected providers, in the order the AI agent runtime tries them
 * (`aiChatProviders` in `@chatbotx.io/ai`, which business cannot import). Each
 * integration keeps the model its owner chose when connecting it, so no
 * catalog of default models is needed here.
 */
const connectedProviderReaders: readonly {
  find: (workspaceId: string) => Promise<{ model: string } | undefined>
  provider: AIAgentProvider
}[] = [
  {
    find: (id) => integrationGeminiService.findByWorkspaceId(id),
    provider: "gemini",
  },
  {
    find: (id) => integrationOpenAIService.findByWorkspaceId(id),
    provider: "openai",
  },
  {
    find: (id) => integrationClaudeService.findByWorkspaceId(id),
    provider: "claude",
  },
  {
    find: (id) => integrationDeepSeekService.findByWorkspaceId(id),
    provider: "deepseek",
  },
  {
    find: (id) => integrationOpenRouterService.findByWorkspaceId(id),
    provider: "openrouter",
  },
  {
    find: (id) => integrationMuseService.findByWorkspaceId(id),
    provider: "muse",
  },
]

/** The provider order, for the test that keeps it equal to `aiChatProviders`. */
export const POST_AI_PROVIDER_ORDER: readonly AIAgentProvider[] =
  connectedProviderReaders.map((reader) => reader.provider)

/**
 * The image model each connected provider draws with. A provider that is not
 * here cannot create images. Restated here because business cannot import the
 * AI package; `packages/ai/__tests__/post-ai-image-models.test.ts` keeps it
 * equal to what `createAIImageModelInstance` supports and to the image model
 * catalog.
 */
export const POST_AI_IMAGE_MODELS: Partial<Record<AIAgentProvider, string>> = {
  gemini: "gemini-3.1-flash-image",
  muse: "muse-image-1.0",
  openai: "gpt-image-2",
}

/** The providers whose own web search a research call can use (`SEARCH_TOOLS` in the AI package has one tool for each). */
export const POST_AI_SEARCH_PROVIDERS = ["claude", "gemini", "openai"] as const
export type PostAiSearchProvider = (typeof POST_AI_SEARCH_PROVIDERS)[number]

/**
 * Voice-over: the providers that speak. OpenAI is what the text-to-speech step
 * defaults to, so ElevenLabs credits are never spent unasked.
 */
const VOICE_PROVIDER = "openai"
export const ELEVENLABS_PROVIDER = "elevenlabs"
/** Video: the one provider that shoots it. */
export const SEEDANCE_PROVIDER = "seedance"
const DEFAULT_VOICE_MODEL = aiTextToSpeechModelTypes.enum["gpt-4o-mini-tts"]
const DEFAULT_VOICE = aiTextToSpeechVoiceTypes.enum.alloy

/** Whether an integration can do a task at all (before asking whether it is connected). */
const canDoTask: Record<PostAiTask, (integrationId: string) => boolean> = {
  image: (integrationId) => {
    const provider = aiAgentProviders.safeParse(integrationId)
    return provider.success && Boolean(POST_AI_IMAGE_MODELS[provider.data])
  },
  video: (integrationId) => integrationId === SEEDANCE_PROVIDER,
  voice: (integrationId) =>
    integrationId === VOICE_PROVIDER || integrationId === ELEVENLABS_PROVIDER,
  write: () => true,
}

const CANNOT_DO_MESSAGE: Record<PostAiTask, string> = {
  image:
    "This AI integration cannot create images. Use a provider that can, such as OpenAI or Gemini.",
  video: "Only Seedance can shoot video.",
  voice: "Only OpenAI and ElevenLabs can read a voice-over.",
  write: "This AI integration cannot write text.",
}

type Connected = {
  platform?: AiPlatformWorkspaceStatus
  compatible: {
    defaultModel: string
    enabled: boolean
    id: string
    name: string
  }[]
  /** An ElevenLabs account is connected. */
  elevenlabs: boolean
  /** Who issued the connected Seedance key; `null` when none is connected. */
  seedance: SeedanceVendor | null
  /** The model each connected provider's owner chose when connecting it. */
  providers: Partial<Record<AIAgentProvider, string>>
}

const loadConnected = async (workspaceId: string): Promise<Connected> => {
  const [rows, compatible, elevenlabs, seedance] = await Promise.all([
    Promise.all(
      connectedProviderReaders.map((reader) => reader.find(workspaceId)),
    ),
    integrationOpenaiCompatibleService.listByWorkspaceId(workspaceId),
    integrationElevenLabsService.findByWorkspaceId(workspaceId),
    integrationSeedanceService.findByWorkspaceId(workspaceId),
  ])
  return {
    compatible,
    elevenlabs: Boolean(elevenlabs),
    providers: Object.fromEntries(
      connectedProviderReaders.flatMap((reader, index) => {
        const row = rows[index]
        return row ? [[reader.provider, row.model]] : []
      }),
    ),
    seedance: seedance ? seedanceVendorOfAuth(seedance.auth) : null,
  }
}

/** Whether the integration is still there: a connected provider, or an enabled OpenAI-compatible one. */
const isConnected = (connected: Connected, integrationId: string): boolean => {
  if (integrationId === ELEVENLABS_PROVIDER) {
    return connected.elevenlabs
  }
  if (integrationId === SEEDANCE_PROVIDER) {
    return connected.seedance !== null
  }
  const provider = aiAgentProviders.safeParse(integrationId)
  return provider.success
    ? Boolean(connected.providers[provider.data])
    : connected.compatible.some(
        (integration) =>
          integration.id === integrationId && integration.enabled,
      )
}

/**
 * An OpenAI-compatible integration id the caller sent must be this
 * workspace's (404 otherwise, never another workspace's key). A provider name
 * is already scoped: it is looked up by workspace when the model is built.
 */
const assertOwnIntegration = (
  connected: Connected,
  integrationId: string,
): void => {
  if (
    !(
      aiAgentProviders.safeParse(integrationId).success ||
      integrationId === ELEVENLABS_PROVIDER ||
      integrationId === SEEDANCE_PROVIDER ||
      connected.compatible.some(
        (integration) => integration.id === integrationId,
      )
    )
  ) {
    throw notFoundException("AI integration not found")
  }
}

/**
 * An integration a task can be set to or called with: this workspace's (404
 * otherwise), connected (404) and able to do the task (422).
 */
const assertUsableIntegration = (
  connected: Connected,
  integrationId: string,
  task: PostAiTask,
): void => {
  assertOwnIntegration(connected, integrationId)
  if (!isConnected(connected, integrationId)) {
    throw notFoundException("AI integration is not connected")
  }
  if (!canDoTask[task](integrationId)) {
    throw validationException("integrationId", CANNOT_DO_MESSAGE[task])
  }
}

type Context = {
  connected: Connected
  saved: PostAiChoices
}

const loadContext = async (workspaceId: string): Promise<Context> => {
  const [connected, saved] = await Promise.all([
    loadConnected(workspaceId),
    socialPostAiSettingsRepository.findChoices(workspaceId),
  ])
  return { connected, saved }
}

const taskCapability = {
  write: "chat",
  image: "imageGenerate",
  voice: "textToSpeech",
} as const

const platformModels = (connected: Connected, task: PostAiTask) => {
  const status = connected.platform
  if (!(status?.enabled && status.available) || task === "video") {
    return []
  }
  const capability = taskCapability[task]
  return status.models.filter((entry) => {
    if (!entry.capabilities.includes(capability)) {
      return false
    }
    if (task === "voice") {
      return (
        status.provider === "openai" &&
        entry.creditPrice.type === "perCall" &&
        platformSpeechVoices(entry.providerModel || entry.model).length > 0
      )
    }
    return (
      task !== "image" ||
      status.provider === "gemini" ||
      status.provider === "openai"
    )
  })
}

const platformModelFor = (
  connected: Connected,
  task: PostAiTask,
  model: string,
  entries = platformModels(connected, task),
) => {
  if (task === "video") {
    return
  }
  const id =
    model === PLATFORM_DEFAULT_MODEL
      ? connected.platform?.defaultModels[taskCapability[task]]
      : model
  return entries.find((entry) => entry.model === id)
}

/** What each task uses when nothing was chosen (or the choice is gone). */
const defaultChoice: Record<
  PostAiTask,
  (context: Context) => PostAiChoice | null
> = {
  image: ({ connected }) => {
    const provider = connectedProviderReaders
      .map((reader) => reader.provider)
      .find(
        (candidate) =>
          canDoTask.image(candidate) && connected.providers[candidate],
      )
    const model = provider ? POST_AI_IMAGE_MODELS[provider] : undefined
    return provider && model ? { integrationId: provider, model } : null
  },
  video: ({ connected }) =>
    connected.seedance
      ? {
          integrationId: SEEDANCE_PROVIDER,
          model: SEEDANCE_DEFAULT_MODELS[connected.seedance],
          resolution: AI_VIDEO_DEFAULT_RESOLUTION,
          watermark: AI_VIDEO_DEFAULT_WATERMARK,
        }
      : null,
  // ElevenLabs is never the default: its credits are not spent unasked. When
  // it is the only voice provider connected, `withElevenLabsVoice` adds the voice.
  voice: ({ connected }) => {
    if (connected.providers[VOICE_PROVIDER]) {
      return {
        integrationId: VOICE_PROVIDER,
        model: DEFAULT_VOICE_MODEL,
        voice: DEFAULT_VOICE,
      }
    }
    return connected.elevenlabs
      ? { integrationId: ELEVENLABS_PROVIDER, model: ELEVENLABS_DEFAULT_MODEL }
      : null
  },
  write: ({ connected }) => {
    const provider = connectedProviderReaders
      .map((reader) => reader.provider)
      .find((candidate) => connected.providers[candidate])
    const model = provider ? connected.providers[provider] : undefined
    if (provider && model) {
      return { integrationId: provider, model }
    }
    const compatible = connected.compatible.find(
      (integration) => integration.enabled,
    )
    return compatible
      ? { integrationId: compatible.id, model: compatible.defaultModel }
      : null
  },
}

export type PostAiSource = "default" | "override" | "saved"

export type PostAiResolved = {
  platformFree?: boolean
  platformModel?: AiPlatformWorkspaceStatus["models"][number]
  choice: PostAiChoice
  /** The saved choice that could not be used (its integration is gone), when the default replaced it. */
  replaced?: PostAiChoice
  source: PostAiSource
  /** An ElevenLabs voice choice only: the name of the voice (its `voice` is an id). */
  voiceName?: string
}

/** A saved video model of another vendor than the connected key cannot be used with it; every other choice fits. */
const fitsAccount = (
  task: PostAiTask,
  choice: PostAiChoice,
  connected: Connected,
): boolean =>
  task !== "video" || seedanceVendorOfModel(choice.model) === connected.seedance

const pick = (props: {
  context: Context
  override?: AiModelChoice
  task: PostAiTask
}): PostAiResolved | null => {
  const { context, override, task } = props
  const selected = override ?? context.saved[task]
  if (selected?.integrationId === "aiPlatform") {
    const entry = platformModelFor(context.connected, task, selected.model)
    if (!entry) {
      if (override) {
        throw validationException(
          "model",
          "AI Platform model is unavailable for this task.",
        )
      }
      // A saved Platform choice never silently changes billing source.
      return null
    }
    return {
      choice: selected,
      source: override ? "override" : "saved",
      platformModel: entry,
      platformFree: context.connected.platform?.free,
    }
  }
  if (override) {
    assertUsableIntegration(context.connected, override.integrationId, task)
    return {
      choice: {
        ...override,
        ...(task === "voice" && override.integrationId === VOICE_PROVIDER
          ? { voice: DEFAULT_VOICE }
          : {}),
      },
      source: "override",
    }
  }
  const saved = context.saved[task]
  if (
    saved &&
    canDoTask[task](saved.integrationId) &&
    isConnected(context.connected, saved.integrationId) &&
    fitsAccount(task, saved, context.connected)
  ) {
    return { choice: saved, source: "saved" }
  }
  const choice = defaultChoice[task](context)
  if (!choice) {
    return null
  }
  return { choice, ...(saved ? { replaced: saved } : {}), source: "default" }
}

/**
 * The AI that searches the web: the one that writes when it can search, else
 * the first connected one that can, with the model its owner chose. `null`
 * when none can. Not a task of its own: there is nothing to choose or save.
 */
const pickSearch = (context: Context): AiModelChoice | null => {
  const write = pick({ context, task: "write" })?.choice
  const canSearch = (integrationId: string): boolean =>
    (POST_AI_SEARCH_PROVIDERS as readonly string[]).includes(integrationId)
  if (write && canSearch(write.integrationId)) {
    return write
  }
  for (const { provider } of connectedProviderReaders) {
    const model = context.connected.providers[provider]
    if (model && canSearch(provider)) {
      return { integrationId: provider, model }
    }
  }
  return null
}

export type PostAiOptionGroup = {
  integrationId: string
  label: string
  models: PostAiOption[]
  /** Voice task only: the voices of the provider. */
  voices?: PostAiOption[]
}

const VOICES: PostAiOption[] = aiTextToSpeechVoiceTypes.options.map(
  (voice) => ({ label: voice, value: voice }),
)

/** Only what is connected and can do the task; compatible integrations offer the model their owner set. */
const optionsFor = (
  connected: Connected,
  catalog: PostAiCatalog,
): Record<PostAiTask, PostAiOptionGroup[]> => {
  const connectedProviders = connectedProviderReaders
    .map((reader) => reader.provider)
    .filter((provider) => connected.providers[provider])
  const platformOptions = (task: PostAiTask): PostAiOptionGroup[] => {
    const entries = platformModels(connected, task)
    if (!entries.length) {
      return []
    }
    const current = platformModelFor(
      connected,
      task,
      PLATFORM_DEFAULT_MODEL,
      entries,
    )
    const option = (
      entry: AiPlatformWorkspaceStatus["models"][number],
    ): PostAiOption => ({
      value: entry.model,
      label: entry.name || entry.model,
      ...(task === "voice"
        ? {
            voices: [
              ...platformSpeechVoices(entry.providerModel || entry.model),
            ],
          }
        : {}),
      ...(entry.creditPrice.type === "perCall"
        ? { creditsPerCall: entry.creditPrice.perCall }
        : {}),
    })
    const models = entries.map(option)
    if (current) {
      models.unshift({
        ...option(current),
        value: PLATFORM_DEFAULT_MODEL,
        label: `Default (${current.name || current.model})`,
      })
    }
    return [
      {
        integrationId: "aiPlatform",
        label: "AI Platform",
        models,
        ...(task === "voice" ? { voices: VOICES } : {}),
      },
    ]
  }
  return {
    image: [
      ...platformOptions("image"),
      ...connectedProviders.flatMap((provider) => {
        const models = catalog.image[provider]
        return models
          ? [
              {
                integrationId: provider,
                label: catalog.chat[provider].label,
                models,
              },
            ]
          : []
      }),
    ],
    video: connected.seedance
      ? [
          {
            integrationId: SEEDANCE_PROVIDER,
            label: "Seedance",
            models: seedanceModelsOf(connected.seedance).map((model) => ({
              label: model,
              value: model,
            })),
          },
        ]
      : [],
    voice: [
      ...platformOptions("voice"),
      ...(connectedProviders.includes(VOICE_PROVIDER)
        ? [
            {
              integrationId: VOICE_PROVIDER,
              label: catalog.chat[VOICE_PROVIDER].label,
              models: catalog.voiceModels,
              voices: VOICES,
            },
          ]
        : []),
      // Its voices are the seller's own account's: `listVoices` loads them
      // (they need a call to ElevenLabs), so none are listed here.
      ...(connected.elevenlabs
        ? [
            {
              integrationId: ELEVENLABS_PROVIDER,
              label: "ElevenLabs",
              models: ELEVENLABS_MODEL_IDS.map((model) => ({
                label: model,
                value: model,
              })),
            },
          ]
        : []),
    ],
    write: [
      ...platformOptions("write"),
      ...connectedProviders.map((provider) => ({
        integrationId: provider,
        label: catalog.chat[provider].label,
        models: catalog.chat[provider].models,
      })),
      ...connected.compatible
        .filter((integration) => integration.enabled)
        .map((integration) => ({
          integrationId: integration.id,
          label: integration.name,
          models: [
            {
              label: integration.defaultModel,
              value: integration.defaultModel,
            },
          ],
        })),
    ],
  }
}

export type PostAiChoiceView = {
  integrationId: string
  /** The provider's (or the compatible integration's) name. */
  label: string
  model: string
  modelLabel: string
  /** Video task only: the output resolution. */
  resolution: string | null
  voice: string | null
  /** The name of an ElevenLabs voice (its `voice` is an id), or null for an OpenAI voice or when the account's list cannot be read. */
  voiceName: string | null
  /** Video task only: whether the provider stamps its `AI Generated` watermark. */
  watermark: boolean | null
}

export type PostAiTaskState = {
  current: PostAiChoiceView | null
  options: PostAiOptionGroup[]
  replaced: PostAiChoiceView | null
  source: PostAiSource | null
}

const viewOf = (
  choice: PostAiChoice,
  groups: readonly PostAiOptionGroup[],
  catalog: PostAiCatalog,
  voiceName?: string,
): PostAiChoiceView => {
  const group = groups.find(
    (candidate) => candidate.integrationId === choice.integrationId,
  )
  const provider = aiAgentProviders.safeParse(choice.integrationId)
  return {
    integrationId: choice.integrationId,
    label:
      group?.label ??
      (provider.success
        ? catalog.chat[provider.data].label
        : choice.integrationId),
    model: choice.model,
    modelLabel:
      group?.models.find((model) => model.value === choice.model)?.label ??
      choice.model,
    ...(choice.integrationId === SEEDANCE_PROVIDER
      ? videoSettingsOf(choice)
      : { resolution: null, watermark: null }),
    voice: choice.voice ?? null,
    voiceName: voiceName ?? null,
  }
}

/** The choice a request carries for one call, or none (half a choice, or an id that names no integration, is no choice). */
export const overrideOf = (props: {
  integrationId?: string
  model?: string
}): AiModelChoice | undefined =>
  props.integrationId && props.model && isAiIntegrationId(props.integrationId)
    ? { integrationId: props.integrationId, model: props.model }
    : undefined

class PostAiChoiceService {
  /**
   * The AI one task uses, in order: the choice this call sent (`override`),
   * the workspace's saved choice, the default. A saved choice whose
   * integration is gone gives the default and `replaced`. `null` when nothing
   * connected can do the task.
   */
  async resolve(props: {
    override?: AiModelChoice
    task: PostAiTask
    workspaceId: string
  }): Promise<PostAiResolved | null> {
    const { workspaceId, task, override } = props
    const context = await loadContext(workspaceId)
    const selected = override ?? context.saved[task]
    if (selected?.integrationId === "aiPlatform") {
      context.connected.platform = await aiPlatformWorkspaceService.getStatus({
        workspaceId,
      })
    }
    const resolved = pick({ context, override, task })
    return task === "voice"
      ? await withElevenLabsVoice(resolved, workspaceId)
      : resolved
  }

  /** The AI that searches the web when the call names none; `null` when nothing connected can. */
  async resolveSearch(workspaceId: string): Promise<AiModelChoice | null> {
    return pickSearch(await loadContext(workspaceId))
  }

  /** What every task would use right now, with one read of the integrations. */
  async inUse(workspaceId: string): Promise<
    Record<PostAiTask, PostAiResolved | null> & {
      /** The AI that searches the web (`pickSearch`). */
      search: AiModelChoice | null
    }
  > {
    const context = await loadContext(workspaceId)
    if (
      Object.values(context.saved).some(
        (choice) => choice?.integrationId === "aiPlatform",
      )
    ) {
      context.connected.platform = await aiPlatformWorkspaceService.getStatus({
        workspaceId,
      })
    }
    return {
      image: pick({ context, task: "image" }),
      search: pickSearch(context),
      video: pick({ context, task: "video" }),
      voice: await withElevenLabsVoice(
        pick({ context, task: "voice" }),
        workspaceId,
      ),
      write: pick({ context, task: "write" }),
    }
  }

  /** Every task: what it uses, why, and what it can be changed to. */
  async choices(props: {
    catalog: PostAiCatalog
    workspaceId: string
  }): Promise<Record<PostAiTask, PostAiTaskState>> {
    const [context, platform] = await Promise.all([
      loadContext(props.workspaceId),
      aiPlatformWorkspaceService.getStatus({ workspaceId: props.workspaceId }),
    ])
    context.connected.platform = platform
    const options = optionsFor(context.connected, props.catalog)
    const voice = await withElevenLabsVoice(
      pick({ context, task: "voice" }),
      props.workspaceId,
    )
    const stateOf = (task: PostAiTask): PostAiTaskState => {
      const resolved = task === "voice" ? voice : pick({ context, task })
      return {
        current: resolved
          ? viewOf(
              resolved.choice,
              options[task],
              props.catalog,
              resolved.voiceName,
            )
          : null,
        options: options[task],
        replaced: resolved?.replaced
          ? viewOf(resolved.replaced, options[task], props.catalog)
          : null,
        source: resolved?.source ?? null,
      }
    }
    return {
      image: stateOf("image"),
      video: stateOf("video"),
      voice: stateOf("voice"),
      write: stateOf("write"),
    }
  }

  /**
   * Saves the AI for one task. 404 for an integration that is not this
   * workspace's or not connected; 422 for one that cannot do the task, a model
   * that is not one of that provider's, a voice outside the list, or a video
   * resolution the model lacks (`resolution` and `watermark` are the video
   * task's only).
   * `onlyIfUnset` writes only while the task has no saved choice (returns
   * whether it wrote).
   */
  async update(props: {
    catalog: PostAiCatalog
    choice: {
      integrationId: string
      model: string
      resolution?: string
      voice?: string
      watermark?: boolean
    }
    onlyIfUnset?: boolean
    task: PostAiTask
    workspaceId: string
  }): Promise<boolean> {
    const { catalog, choice, task, workspaceId } = props
    const connected = await loadConnected(workspaceId)
    if (choice.integrationId === "aiPlatform") {
      connected.platform = await aiPlatformWorkspaceService.getStatus({
        workspaceId,
      })
    } else {
      assertUsableIntegration(connected, choice.integrationId, task)
    }
    const group = optionsFor(connected, catalog)[task].find(
      (candidate) => candidate.integrationId === choice.integrationId,
    )
    const model = group?.models.find((item) => item.value === choice.model)
    if (choice.integrationId === "aiPlatform" && !model) {
      throw validationException(
        "model",
        "AI Platform model is unavailable for this task.",
      )
    }
    const hasModelList =
      aiAgentProviders.safeParse(choice.integrationId).success ||
      choice.integrationId === ELEVENLABS_PROVIDER ||
      choice.integrationId === SEEDANCE_PROVIDER
    if (!(choice.model.trim() && group) || (hasModelList && !model)) {
      throw validationException(
        "model",
        "This model does not belong to that AI integration.",
      )
    }
    if (task !== "voice" && choice.voice) {
      throw validationException("voice", "Only the voice task has a voice.")
    }
    if (
      task !== "video" &&
      (choice.resolution !== undefined || choice.watermark !== undefined)
    ) {
      throw validationException(
        "resolution",
        "Only the video task has a resolution and a watermark.",
      )
    }
    const video = task === "video" ? videoSettingsOf(choice) : null
    const refusal = video
      ? aiVideoResolutionRefusalOf(choice.model, video.resolution)
      : null
    if (refusal) {
      throw validationException("resolution", refusal)
    }
    const saved: PostAiChoice = {
      integrationId: choice.integrationId,
      model: choice.model,
      ...(task === "voice"
        ? {
            voice: await parseVoice({
              integrationId: choice.integrationId,
              voice: choice.voice,
              allowedVoices: model?.voices,
              workspaceId,
            }),
          }
        : {}),
      ...video,
    }
    return await socialPostAiSettingsRepository.saveChoice({
      choice: saved,
      onlyIfUnset: props.onlyIfUnset,
      task,
      workspaceId,
    })
  }
}

/** An OpenAI voice name from the list, or an id of a voice in the seller's ElevenLabs account. */
const parseVoice = async (props: {
  allowedVoices?: readonly string[]
  integrationId: string
  voice: string | undefined
  workspaceId: string
}): Promise<string> => {
  if (props.integrationId === ELEVENLABS_PROVIDER) {
    if (
      !props.voice ||
      props.voice.length > VOICE_ID_MAX_LENGTH ||
      !(await integrationElevenLabsService.hasVoice(
        props.workspaceId,
        props.voice,
      ))
    ) {
      throw validationException(
        "voice",
        "Use a voice of your ElevenLabs account (`elevenlabs.listVoices`).",
      )
    }
    return props.voice
  }
  const voice = props.voice ?? DEFAULT_VOICE
  if (props.allowedVoices && !props.allowedVoices.includes(voice)) {
    throw validationException(
      "voice",
      "Voice unavailable for this speech model.",
    )
  }
  const parsed = aiTextToSpeechVoiceTypes.safeParse(voice)
  if (!parsed.success) {
    throw validationException(
      "voice",
      `Use one of: ${aiTextToSpeechVoiceTypes.options.join(", ")}.`,
    )
  }
  return parsed.data
}

/**
 * For an ElevenLabs voice choice: with nothing saved (only ElevenLabs
 * connected) the voice is the first of the account, and `voiceName` is the name to show for the voice id. The list
 * is cached; when it cannot be loaded the choice stays without a voice (the
 * video is then made without sound, with the reason shown) or without a name.
 */
const withElevenLabsVoice = async (
  resolved: PostAiResolved | null,
  workspaceId: string,
): Promise<PostAiResolved | null> => {
  if (resolved?.choice.integrationId !== ELEVENLABS_PROVIDER) {
    return resolved
  }
  const voices = await integrationElevenLabsService
    .listVoices(workspaceId)
    .catch(() => [])
  const voice = resolved.choice.voice
    ? voices.find((item) => item.voiceId === resolved.choice.voice)
    : voices[0]
  return {
    ...resolved,
    choice: {
      ...resolved.choice,
      ...(voice ? { voice: voice.voiceId } : {}),
    },
    ...(voice ? { voiceName: voice.name } : {}),
  }
}

export const postAiChoiceService = new PostAiChoiceService()

/** The write model as a stored `modelConfig`, or 409 `aiNotConnected` (with a `fix`) when there is no AI to write with. */
export async function resolvePostAiModel(props: {
  integrationId?: string
  model?: string
  workspaceId: string
}): Promise<AIAgentModelConfig> {
  const resolved = await postAiChoiceService.resolve({
    override: overrideOf(props),
    task: "write",
    workspaceId: props.workspaceId,
  })
  if (!resolved) {
    throw aiNotConnectedException(props.workspaceId)
  }
  return modelConfigFromChoice(resolved.choice)
}

/**
 * The model of a web research, as a stored `modelConfig`: the one the call
 * names, else one that can search. With none it is the write model, whose
 * research answers 409 `researchUnavailable` before anything is paid.
 */
export async function resolvePostAiSearchModel(props: {
  integrationId?: string
  model?: string
  workspaceId: string
}): Promise<AIAgentModelConfig> {
  const search = overrideOf(props)
    ? null
    : await postAiChoiceService.resolveSearch(props.workspaceId)
  return search
    ? modelConfigFromChoice(search)
    : await resolvePostAiModel(props)
}

/**
 * Checks the voice a video asks for against the provider that will read it (an
 * OpenAI voice name, or an id in the seller's ElevenLabs account): 422 on
 * `voiceName` when it does not fit. Nothing is checked when no provider can
 * read; the video is then made without sound.
 */
export async function assertVoiceName(props: {
  voiceName: string
  workspaceId: string
  resolved?: PostAiResolved
}): Promise<void> {
  const resolved =
    props.resolved ??
    (await postAiChoiceService.resolve({
      task: "voice",
      workspaceId: props.workspaceId,
    }))
  if (resolved) {
    const entry = resolved.platformModel
    await parseVoice({
      allowedVoices: entry
        ? platformSpeechVoices(entry.providerModel || entry.model)
        : undefined,
      integrationId: resolved.choice.integrationId,
      voice: props.voiceName,
      workspaceId: props.workspaceId,
    }).catch((err) => {
      throw err instanceof ChatbotXException && err.field === "voice"
        ? validationException("voiceName", err.message)
        : err
    })
  }
}

export type PostAiImageModel = {
  modelId: string
  /** A connected provider that can draw (an OpenAI-compatible integration cannot). */
  provider: AIAgentProvider | "aiPlatform"
}

/** The AI that draws images for a post, or `null` when none can (see `postAiChoiceService.resolve`). */
export async function resolvePostAiImageModel(props: {
  workspaceId: string
}): Promise<PostAiImageModel | null> {
  const resolved = await postAiChoiceService.resolve({
    task: "image",
    workspaceId: props.workspaceId,
  })
  if (resolved?.platformModel) {
    return { provider: "aiPlatform", modelId: resolved.platformModel.model }
  }
  const provider = aiAgentProviders.safeParse(resolved?.choice.integrationId)
  return resolved && provider.success
    ? { modelId: resolved.choice.model, provider: provider.data }
    : null
}
