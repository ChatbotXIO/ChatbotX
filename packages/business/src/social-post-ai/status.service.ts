import {
  PAGE_PROFILE_MAX_LANGUAGES,
  type PageProfileStatus,
  type PostAiChoice,
  type PostAiTask,
  pageProfileStatusOf,
} from "@chatbotx.io/database/partials"
import {
  type PostAiLimits,
  postAiLimits,
} from "@chatbotx.io/utils/post-ai-limits"
import type { PublishDestinationState } from "@chatbotx.io/utils/publish-destination"
import {
  AI_VIDEO_DEFAULT_RESOLUTION,
  AI_VIDEO_SECOND_CHOICES,
  type AiVideoReasonCode,
  type AiVideoResolution,
  aiVideoBlockOf,
  isSeedanceModel,
  SEEDANCE_MODEL_CAPABILITIES,
  type VideoModelCapability,
} from "@chatbotx.io/utils/video-models"
import { postStudioActionByMediaKind } from "@chatbotx.io/worker-config"
import { mediaActionOf } from "../ai-media-job/media-action"
import { publishDestinationService } from "../publish-destination/service"
import {
  type PostAiResolved,
  type PostAiSource,
  postAiChoiceService,
} from "./ai-choice.service"
import { videoSettingsOf } from "./model-choice"
import { publishDestinationProfileService } from "./page-profile.service"

/** Destinations whose profile is read: the most a Posts AI call can name at once. */
const MAX_PROFILES_READ = 20

export type PostAiPageProfileState = PageProfileStatus

/** The AI one task uses right now (`null` when nothing connected can do it). */
export type PostAiInUse = {
  creditsPerCall?: number
  integrationId: string
  model: string
  /** True when the AI the seller chose is gone and the default replaced it. */
  replaced: boolean
  source: PostAiSource
  voice: string | null
  /** The name of an ElevenLabs voice (`voice` is its id); null for an OpenAI voice or when it cannot be read. */
  voiceName: string | null
} | null

/** What an AI video can be, from the connected account's model (never hard-coded in a screen). */
export type PostAiVideoStatus = {
  canMake: boolean
  connected: boolean
  /** The model of the connected account, with what it allows. */
  model:
    | (Pick<
        VideoModelCapability,
        | "acceptsRealFaces"
        | "audio"
        | "maxReferenceImages"
        | "maxSeconds"
        | "minSeconds"
        | "watermark"
      > & {
        defaultResolution: AiVideoResolution
        defaultWatermark: boolean
        id: string
        ratios: string[]
        resolutions: AiVideoResolution[]
        secondsChoices: number[]
      })
    | null
  /** Why `canMake` is false, in English for API agents. */
  reason: string | null
  /** The same reason as a code, for a screen to word in the seller's language. */
  reasonCode: AiVideoReasonCode | null
}

export type PostAiStatus = {
  ai: {
    /** An AI-made video (the seller's own provider account); `canMakeVideo` is the slideshow. */
    aiVideo: PostAiVideoStatus
    canDrawImages: boolean
    canMakeVideo: boolean
    /** A connected AI can search the web (the writing one, or another that can). */
    canSearchWeb: boolean
    /** A voice AI is connected: a video can have a voice-over. */
    canSpeak: boolean
    canWrite: boolean
    connected: boolean
  }
  aiInUse: Record<PostAiTask, PostAiInUse>
  destinations: {
    channel: string
    id: string
    name: string
    problem: string | null
    ready: boolean
  }[]
  /** What this server allows (`POST_AI_*` and `POST_STUDIO_*` settings). */
  limits: Omit<PostAiLimits, "aiSeriesMax">
  nextSteps: { procedure?: string; text: string; url?: string }[]
  /** The worst state among the first ready destinations: `failed`, then `building`, then `thin`, then `ready`. */
  pageProfile: PostAiPageProfileState
  /** The languages the posts of those destinations use (names), most used first, at most {@link PAGE_PROFILE_MAX_LANGUAGES}. */
  pageLanguages: string[]
}

/** Why a destination is not ready, in words the seller can act on. */
const PROBLEM_BY_STATE: Record<
  Exclude<PublishDestinationState, "ready">,
  string
> = {
  inboxDisconnected: "The page is disconnected. Reconnect it, then call again.",
  needsReconnect:
    "The connection expired or was rejected. Reconnect it, then call again.",
  permissionMissing:
    "A publishing permission was not granted. Reconnect it and accept every permission.",
}

type Profile = Awaited<ReturnType<typeof publishDestinationProfileService.get>>

/** The worst state wins: a failed first build, then still reading, then thin. */
const profileStateOf = (
  profiles: readonly Profile[],
): PostAiPageProfileState => {
  const states = profiles.map(pageProfileStatusOf)
  for (const state of ["failed", "building", "notRead", "thin"] as const) {
    if (states.includes(state)) {
      return state
    }
  }
  return "ready"
}

const AI_VIDEO_REASONS: Record<AiVideoReasonCode, string> = {
  notConnected: "Connect Seedance (Settings > Integrations) to make AI videos.",
  off: "AI video is turned off on this server.",
  unavailable: "AI video is not available on this server yet.",
}

const aiVideoStatusOf = (props: {
  hasHandler: boolean
  /** The video choice in use, or null when Seedance is not connected. */
  choice: PostAiChoice | null
  perDay: number
}): PostAiVideoStatus => {
  const { choice } = props
  const settings = choice ? videoSettingsOf(choice) : null
  const capability =
    choice && isSeedanceModel(choice.model)
      ? SEEDANCE_MODEL_CAPABILITIES[choice.model]
      : null
  const model =
    choice && settings && capability
      ? {
          acceptsRealFaces: capability.acceptsRealFaces,
          audio: capability.audio,
          defaultResolution: capability.resolutions.includes(
            settings.resolution as AiVideoResolution,
          )
            ? (settings.resolution as AiVideoResolution)
            : AI_VIDEO_DEFAULT_RESOLUTION,
          defaultWatermark: capability.watermark && settings.watermark,
          id: choice.model,
          maxReferenceImages: capability.maxReferenceImages,
          maxSeconds: capability.maxSeconds,
          minSeconds: capability.minSeconds,
          ratios: [...capability.ratios],
          resolutions: [...capability.resolutions],
          secondsChoices: AI_VIDEO_SECOND_CHOICES.filter(
            (seconds) =>
              seconds >= capability.minSeconds &&
              seconds <= capability.maxSeconds,
          ),
          watermark: capability.watermark,
        }
      : null
  const reasonCode = props.hasHandler
    ? aiVideoBlockOf({ connected: model !== null, perDay: props.perDay })
    : "unavailable"
  return {
    canMake: reasonCode === null,
    connected: choice !== null,
    model,
    reason: reasonCode && AI_VIDEO_REASONS[reasonCode],
    reasonCode,
  }
}

const inUseOf = (resolved: PostAiResolved | null): PostAiInUse =>
  resolved
    ? {
        ...(resolved.platformModel?.creditPrice.type === "perCall"
          ? { creditsPerCall: resolved.platformModel.creditPrice.perCall }
          : {}),
        integrationId: resolved.choice.integrationId,
        model: resolved.choice.model,
        replaced: Boolean(resolved.replaced),
        source: resolved.source,
        voice: resolved.choice.voice ?? null,
        voiceName: resolved.voiceName ?? null,
      }
    : null

class SocialPostAiStatusService {
  /**
   * What an agent needs to know before it starts: whether an AI is connected
   * and what it can do, which destinations can publish, whether the page
   * profile is there, and what to do next. Reads only: it never queues a
   * build of the page profile.
   */
  async get(workspaceId: string): Promise<PostAiStatus> {
    const [inUse, { destinations }] = await Promise.all([
      postAiChoiceService.inUse(workspaceId),
      publishDestinationService.list({ connectedOnly: true, workspaceId }),
    ])
    const { aiSeriesMax: _notReported, ...statusLimits } = postAiLimits()
    const ready = destinations.filter((item) => item.state === "ready")
    const profiles = await publishDestinationProfileService.getMany({
      publishDestinationIds: ready
        .slice(0, MAX_PROFILES_READ)
        .map((item) => item.id),
      workspaceId,
    })
    const pageProfile = ready.length === 0 ? "thin" : profileStateOf(profiles)
    // A build with no image handler cannot draw whatever is connected.
    const hasImageHandler = Boolean(postStudioActionByMediaKind.image)
    const ai = {
      aiVideo: aiVideoStatusOf({
        choice: inUse.video?.choice ?? null,
        hasHandler: Boolean(postStudioActionByMediaKind.aiVideo),
        perDay: statusLimits.aiVideosPerDay,
      }),
      canDrawImages: hasImageHandler && inUse.image !== null,
      canMakeVideo: mediaActionOf("video") !== undefined,
      canSearchWeb: inUse.search !== null,
      canSpeak: inUse.voice !== null,
      canWrite: inUse.write !== null,
      connected: inUse.write !== null,
    }
    // `aiSeriesMax` stays out until the AI series procedures report it.
    const integrationsUrl = `/space/${workspaceId}/settings/integrations`
    const connectUrl = `/space/${workspaceId}/posts/connect`
    const nextSteps: PostAiStatus["nextSteps"] = [
      ...(ai.connected
        ? []
        : [
            {
              text: "Connect an AI integration: choose OpenAI, Gemini or Claude and paste an API key.",
              url: integrationsUrl,
            },
          ]),
      ...(ready.length === 0
        ? [
            {
              text:
                destinations.length === 0
                  ? "Connect a page or account to post to."
                  : "No connected page can publish: reconnect one (see `destinations[].problem`).",
              url: connectUrl,
            },
          ]
        : []),
      ...(pageProfile === "failed"
        ? [
            {
              procedure: "rebuildPageProfile",
              text: "The page could not be read yet: call `rebuildPageProfile`, or tell the seller to describe what the page sells.",
            },
          ]
        : []),
      ...(pageProfile === "thin"
        ? [
            {
              text: "The page has little to learn from yet: tell the seller to describe what the page sells, or send it in the sentence you pass to `createDraftPost`.",
            },
          ]
        : []),
      ...(ai.canDrawImages
        ? []
        : [
            hasImageHandler
              ? {
                  text: "AI cannot draw images yet: connect OpenAI, Gemini or Muse. Until then a post gets a product's image or none.",
                  url: integrationsUrl,
                }
              : {
                  text: "Drawing images with AI is not available on this server yet. A post gets a product's image or none.",
                },
          ]),
      ...(ai.connected && ready.length > 0
        ? [
            {
              procedure: "socialPostsAi.createDraftPost",
              text: "Ready: call it with one sentence from the seller (or none) to get a saved draft.",
            },
          ]
        : []),
    ]
    return {
      ai,
      aiInUse: {
        image: inUseOf(inUse.image),
        video: inUseOf(inUse.video),
        voice: inUseOf(inUse.voice),
        write: inUseOf(inUse.write),
      },
      destinations: destinations.map((item) => ({
        channel: item.provider,
        id: item.id,
        name: item.name ?? item.provider,
        problem: item.state === "ready" ? null : PROBLEM_BY_STATE[item.state],
        ready: item.state === "ready",
      })),
      limits: statusLimits,
      nextSteps,
      pageLanguages: [
        ...new Set(
          profiles.flatMap((profile) => profile?.data.languages ?? []),
        ),
      ].slice(0, PAGE_PROFILE_MAX_LANGUAGES),
      pageProfile,
    }
  }
}

export const socialPostAiStatusService = new SocialPostAiStatusService()
