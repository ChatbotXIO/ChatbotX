import { isAiIntegrationId } from "@chatbotx.io/business/post-ai-model-choice"
import {
  AI_MEDIA_CAROUSEL_BODY_MAX_CHARS,
  AI_MEDIA_CAROUSEL_HEADLINE_MAX_CHARS,
} from "@chatbotx.io/database/partials"
import { z } from "zod"
import { MAX_PREVIOUS, MAX_PREVIOUS_CHARS } from "../lib/limits"

export const MAX_KEY_LENGTH = 255
export const MAX_DESTINATIONS = 20

export const previousField = z
  .array(z.string().trim().min(1).max(MAX_PREVIOUS_CHARS))
  .max(MAX_PREVIOUS)
  .optional()
  .describe(
    "Texts shown before, oldest first. The new ones must differ from them (use it for Try again).",
  )

/** `integrationId` and `model` come together and name a real kind of integration. */
export const checkModelChoice = (
  request: { integrationId?: string; model?: string },
  context: z.RefinementCtx,
): void => {
  if (Boolean(request.integrationId) !== Boolean(request.model)) {
    context.addIssue({
      code: "custom",
      message: "Send `integrationId` and `model` together, or neither.",
      path: [request.integrationId ? "model" : "integrationId"],
    })
  }
  if (request.integrationId && !isAiIntegrationId(request.integrationId)) {
    context.addIssue({
      code: "custom",
      message:
        "Use a connected provider name or an OpenAI-compatible integration id.",
      path: ["integrationId"],
    })
  }
}

/** One slide of a carousel, as `suggestCarousel` returns it (the background is chosen at `createMedia`). */
export const carouselSlideFields = {
  body: z
    .string()
    .trim()
    .max(AI_MEDIA_CAROUSEL_BODY_MAX_CHARS)
    .nullable()
    .describe(
      `Optional line under the headline, up to ${AI_MEDIA_CAROUSEL_BODY_MAX_CHARS} characters, or null.`,
    ),
  headline: z
    .string()
    .trim()
    .min(1)
    .max(AI_MEDIA_CAROUSEL_HEADLINE_MAX_CHARS)
    .describe(
      `The slide's headline, up to ${AI_MEDIA_CAROUSEL_HEADLINE_MAX_CHARS} characters.`,
    ),
}

const MAX_DESTINATION_REF_CHARS = 200

export const studioKeyField = z
  .string()
  .trim()
  .min(1)
  .max(MAX_KEY_LENGTH)
  .optional()
  .describe(
    "Optional. Without it, the same call (same credential, same request) within 10 minutes returns the earlier result with no second paid model call, so retrying after a lost response is free. Send a new key to get a new result for the same request. The same key with a different request answers 422 `aiKeyReused`; while the first call still runs, 409 `aiRequestInProgress`.",
  )

export const studioModelFields = {
  idempotencyKey: studioKeyField,
  integrationId: z
    .string()
    .trim()
    .min(1)
    .max(MAX_KEY_LENGTH)
    .optional()
    .describe(
      "Optional. The AI integration to use: a connected provider name (`openai`, `gemini`, `claude`, `deepseek`, `openrouter`, `muse`) or an OpenAI-compatible integration id. Send it with `model`, or neither. Omit both and the server picks: the workspace's saved choice for `write` (`getAiChoices`), else the default (the model chosen for Inbox translation while its integration is still connected and enabled, else the first connected AI integration with its own model); 409 `aiNotConnected` (with a `fix`) when none is connected.",
    ),
  model: z
    .string()
    .trim()
    .min(1)
    .max(MAX_KEY_LENGTH)
    .optional()
    .describe("Optional. The model id of `integrationId`. Required with it."),
}

export const destinationRefField = z
  .string()
  .trim()
  .min(1)
  .max(MAX_DESTINATION_REF_CHARS)

export const destinationField = destinationRefField
  .optional()
  .describe(
    "Optional. The page or profile the post is for, as an id from `publishDestinations.list` or its name (any case). Its profile (what the page sells, its voice) guides the AI. Omit to use the first of the destinations of the most recent post that are still ready, or the first ready destination when there is no post yet.",
  )

export const destinationsField = z
  .array(destinationRefField)
  .max(MAX_DESTINATIONS)
  .optional()
  .describe(
    'Optional. Where the post goes: ids from `publishDestinations.list`, page names (any case) or channel names such as `"instagram"` (every ready destination of it). Omit for the destinations of the most recent post that are still ready (every ready destination when there is no post yet). A name shared by two pages answers 422 `destinationAmbiguous` with the ids; an unknown name answers 422 `destinationUnmatched` with the valid ones; an id that is not this workspace\'s answers 404.',
  )
