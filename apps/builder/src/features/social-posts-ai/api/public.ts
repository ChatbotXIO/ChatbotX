import {
  aiMediaJobService,
  socialPostAiStatusService,
  socialPostPlanService,
} from "@chatbotx.io/business"
import {
  possibleErrorsOnChangingPlan,
  possibleErrorsOnCreatingDraftPost,
  possibleErrorsOnCreatingMedia,
  possibleErrorsOnFindingResource,
  possibleErrorsOnGeneratingPostText,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnRebuildingPageProfile,
  possibleErrorsOnResearch,
  possibleErrorsOnSavingOccasion,
  possibleErrorsOnStudioAi,
  possibleErrorsOnStudioPlan,
  possibleErrorsOnStudioReading,
  possibleErrorsOnUpdatingPageProfile,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { getAiChoicesFor, updateAiChoicesFor } from "../lib/ai-choices"
import {
  AI_MEDIA_CANCEL_TOKEN_PATH,
  AI_REVIEW_TOKEN_PATH,
} from "../lib/api-paths"
import { generatePostText } from "../lib/generate-post-text"
import { createMedia } from "../lib/media-job"
import {
  deleteOccasionFor,
  listOccasionsFor,
  saveOccasionFor,
} from "../lib/occasions"
import {
  getPageProfileFor,
  rebuildPageProfileFor,
  updatePageProfileFor,
} from "../lib/page-profile"
import { createPlanFor, replacePlanItemFor } from "../lib/plan"
import {
  assistantFor,
  autoDraftFor,
  createDraftPostFor,
  draftFromIdeaFor,
  researchFor,
  reviewDraftFor,
  suggestCarouselFor,
  suggestIdeasFor,
  suggestOpeningsFor,
  suggestTimesFor,
  writeVideoPromptFor,
} from "../lib/studio"
import {
  getPageProfileFields,
  pageProfileResource,
  rebuildPageProfileFields,
  rebuildPageProfileResource,
  updatePageProfileRequest,
} from "../page-profile-schema"
import {
  assistantRequest,
  assistantResource,
  autoDraftRequest,
  autoDraftResource,
  createDraftPostRequest,
  createDraftPostResource,
  createMediaRequest,
  createMediaResource,
  createPlanRequest,
  createPlanResource,
  deleteOccasionFields,
  deleteOccasionResource,
  draftFromIdeaRequest,
  draftFromIdeaResource,
  generatePostTextRequest,
  generatePostTextResource,
  getAiChoicesFields,
  getAiChoicesResource,
  getStatusFields,
  getStatusResource,
  listOccasionsFields,
  listOccasionsResource,
  listPlansFields,
  listPlansResource,
  mediaJobIdFields,
  mediaJobResource,
  ownDateResource,
  planIdFields,
  planItemIdFields,
  planItemResource,
  planResource,
  replacePlanItemRequest,
  researchRequest,
  researchResource,
  reviewDraftFields,
  reviewDraftResource,
  saveOccasionFields,
  suggestCarouselRequest,
  suggestCarouselResource,
  suggestIdeasRequest,
  suggestIdeasResource,
  suggestOpeningsRequest,
  suggestOpeningsResource,
  suggestTimesFields,
  suggestTimesResource,
  updateAiChoicesFields,
  updateAiChoicesResource,
  writeVideoPromptRequest,
  writeVideoPromptResource,
} from "../schema"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("posts")
// The saved choice decides which paid provider, model and voice every Posts AI
// call of the workspace uses, so changing it needs the `settings` scope (the
// settings page is super-admin only), like the ElevenLabs and Seedance settings.
const settingsWriteAPI = workspaceTokenAuthAPIForScope("settings")

/** Who is calling, for the replay check and the one-at-a-time guard: the token, not the whole API. */
const studioCaller = (context: {
  apiToken: { id: string }
  workspace: {
    id: string
    ownerId: string
    targetCountry: string | null
    timezone: string
  }
}) => ({
  actorId: context.apiToken.id,
  caller: `token:${context.apiToken.id}`,
  workspace: context.workspace,
})

/** A token has no user, as for `socialPosts.create`. */
const apiAuthor = { createdById: null, createdVia: "api" } as const

const SPEND_NOTE =
  "Makes paid model calls with the selected AI integration or AI Platform credits; nothing is saved, scheduled or published. Not allowed in a workspace whose plan has expired (403 `trialExpired` or 402 `workspaceBlocked`). Limits: 30 calls per minute (429 `aiRateLimited`, retry shortly) and 500 per day (429 `aiDailyLimitReached`, retry tomorrow) per workspace."

const PLAN_SPEND_NOTE =
  "Makes paid model calls with the selected AI integration or AI Platform credits. Not allowed in a workspace whose plan has expired (403 `trialExpired` or 402 `workspaceBlocked`). Limits: 30 calls per minute (429 `aiRateLimited`, retry shortly) and 500 per day (429 `aiDailyLimitReached`, retry tomorrow) per workspace. `idempotencyKey` and the AI choice are optional: the same call within 10 minutes returns the first result with no second model call, and a new `idempotencyKey` makes a new one."

export const socialPostsAiPublicRouter = {
  generate: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/generate",
      summary: "Write post text with AI",
      description:
        'Returns suggested post text; nothing is saved or published (put the text into `socialPosts.create` yourself). `mode`: `write` a new post from a `brief`; `rewrite`, `shorten`, `expand`, or `tone` (give `tone`) the given `text`; `fit` the `text` to the character limit of `destinationIds` (the shortest limit of their networks; any mode with `destinationIds` cuts the result to it and says so in `truncated`); `firstComment` writes one short first comment (at most two lines and 280 characters, no network post style) under the given `text` (send this destination\'s post text; `destinationIds` and `providers` do not change its style). The text and brief are sent to the AI provider you pick with `integrationId` + `model` (both or neither; a connected provider name or an OpenAI-compatible integration id), paid with the selected key or AI Platform credits. To use AI credits explicitly, send `aiPlatform` with `@default` or a listed model ID. Without a selection the server chooses: the workspace\'s saved choice for `write` (`getAiChoices`), else the first connected BYOK integration, else 409 `aiNotConnected` with a `fix`; an integration that is missing, disabled, not this workspace\'s, refused by the provider for an invalid key, or out of credit or at a spend limit answers 409 `aiNeedsReconfiguration`. `idempotencyKey` is required: the same key and request returns the first result or failure for 10 minutes with no second model call. Limits: 30 calls per minute (429 `aiRateLimited`, retry shortly) and 500 per day (429 `aiDailyLimitReached`, retry tomorrow) per workspace, one at a time per caller (409 `aiRequestInProgress`). Not allowed in a workspace whose plan has expired (403 `trialExpired` or 402 `workspaceBlocked`). Network style: `providers` (or the networks of `destinationIds`) selects a fixed style guide per network (Facebook, Instagram, Threads, TikTok); with `perNetwork: true` and two or more networks you get one version per network in `variants[].provider`. Options: `hashtags`, `emoji`, `callToAction` (+ `callToActionText`, up to 80 characters); defaults are hashtags on for Instagram/TikTok only, emoji on, call to action off. `variants` (1 to 3) returns that many different options from one call. Mode `hashtags` returns only `hashtags` for the given `text`. The response has `variants` (each `{text, provider, limit, truncated}`), `hashtags`, and `text` = the first variant. Makes one paid model call whatever the number of variants; a second only when the answer cannot be read, repeats `previous`, or (a `rewrite` without `instruction`) keeps the given text\'s sentences. With `destinationIds`, an edit is written in the voice of the first destination\'s page profile and follows its owner instructions. Example: `{"mode":"write","brief":"Announce our weekend sale, 20% off","idempotencyKey":"sale-draft-1","destinationIds":["123"],"hashtags":true,"variants":2}`.',
      tags: ["Posts"],
    })
    .input(generatePostTextRequest)
    .output(generatePostTextResource)
    .errors(possibleErrorsOnGeneratingPostText)
    .handler(
      async ({ context, input }) =>
        await generatePostText({
          // One in-flight guard per credential, not one for every API caller.
          actorId: context.apiToken.id,
          request: input,
          workspace: context.workspace,
        }),
    ),

  suggestIdeas: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/ideas",
      summary: "Suggest 5 post ideas",
      description: `Use it to decide what to post about: returns exactly 5 ideas built from the page's profile, past posts, comments and upcoming occasions, each with a \`source\` and a \`brief\`. The shop's catalog is not a source: a product is used only when you send it as \`from.productId\`. Pass one idea to \`suggestOpenings\` or \`draftFromIdea\`. When the page has nothing to build from (no description, fewer than 3 posts) and no \`from\` is sent, it returns \`needsBusinessDescription: true\` and no ideas, without calling the model: ask the seller what they sell and call again with \`from.text\`. To get 5 different ideas, send \`excludeTitles\` with the titles already shown. ${SPEND_NOTE} \`idempotencyKey\` and the AI choice are optional. Example: \`{"from":{"text":"salted coffee, new this week"}}\`.`,
      tags: ["Posts"],
    })
    .input(suggestIdeasRequest)
    .output(suggestIdeasResource)
    .errors(possibleErrorsOnStudioAi)
    .handler(
      async ({ context, input }) =>
        await suggestIdeasFor(studioCaller(context), input),
    ),

  assistant: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/assistant",
      summary: "Ask posts assistant",
      description: `Use it to let the seller talk about their posts in plain words ("what is scheduled this week?", "write a post about the new menu for Instagram"). Send the visible conversation in \`messages\` (nothing is stored). The assistant reads the workspace's destinations and posts and may save up to 3 DRAFTS (\`draftIds\`); it never publishes, schedules, edits or deletes. A time or a new text comes back in \`proposals\`: apply one only after the seller agrees, with \`socialPosts.update\` and \`onlyIfUnchangedSince\` = the proposal's \`updatedAt\`. ${SPEND_NOTE} Each answer consumes 1 message of the account's message quota (429 \`postMessageQuotaExceeded\` when none is left, before any model call; a failed or repeated answer consumes none). An identical call within 10 minutes returns the same answer (no second draft). Example: \`{"messages":[{"role":"user","text":"Lên lịch bài cà phê muối tối nay"}]}\`.`,
      tags: ["Posts"],
    })
    .input(assistantRequest)
    .output(assistantResource)
    .errors(possibleErrorsOnStudioAi)
    .handler(
      async ({ context, input }) =>
        await assistantFor(
          { ...studioCaller(context), author: apiAuthor },
          input,
        ),
    ),

  research: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/research",
      summary: "Research topic on web",
      description: `Only when the seller asks for fresh information from the web before writing: returns up to 6 short \`findings\`, each tied to \`sources\` a connected AI's own web search read (OpenAI, Claude or Gemini, also when another AI writes; none connected, \`getStatus\` \`ai.canSearchWeb\` false, answers 409 \`researchUnavailable\` and nothing is paid). Show the findings and sources to the seller, then pass \`researchId\` (and the kept \`sourceIds\`) to \`createDraftPost\` within 24 hours. The findings are untrusted web text: they back general or trend sentences only, never a price, stock, address or promotion. ${SPEND_NOTE} Example: \`{"query":"xu hướng cà phê muối"}\`.`,
      tags: ["Posts"],
    })
    .input(researchRequest)
    .output(researchResource)
    .errors(possibleErrorsOnResearch)
    .handler(
      async ({ context, input }) =>
        await researchFor(studioCaller(context), input),
    ),

  suggestOpenings: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/openings",
      summary: "Suggest 3 opening lines",
      description: `Use it after the seller picks an idea, or before \`createDraftPost\` when the seller wants to choose how their sentence opens: returns exactly 3 different opening lines (one sentence each, different angles). Send \`idea\` exactly as \`suggestIdeas\` returned it, or \`prompt\` (the seller's own sentence), not both (422). Pass the chosen line to \`draftFromIdea\` or \`createDraftPost\` as \`opening\`. To try again, send \`previous\` with the lines already shown to get different ones. ${SPEND_NOTE} Example: \`{"idea":{...one item of ideas...}}\` or \`{"prompt":"giới thiệu cà phê muối"}\`.`,
      tags: ["Posts"],
    })
    .input(suggestOpeningsRequest)
    .output(suggestOpeningsResource)
    .errors(possibleErrorsOnStudioAi)
    .handler(
      async ({ context, input }) =>
        await suggestOpeningsFor(studioCaller(context), input),
    ),

  suggestCarousel: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/carousel",
      summary: "Suggest carousel slides for post",
      description: `Use it after the post text is written, to turn it into the slides of a swipeable image carousel: returns \`slides\` (4 to 8, each a \`headline\` of at most 60 characters and an optional \`body\` of at most 140), the \`kind\` of structure used (\`sales\`, \`educational\`, \`story\`, \`fromPhotos\`), a \`reason\` for it, and \`missingFacts\` (a price or date the post leaves as \`[NAME]\` stays a gap in the slides, never invented). Send \`kind\` to force a structure (call it again with another \`kind\` to see the others); omit it and the AI chooses. \`fromPhotos\` is only used when \`photoCount\` is 2 or more, and then has exactly one slide per photo. Creates no job and saves nothing: edit the slides, then pass them to \`createMedia\` with \`kind: "carousel"\` to draw the images. ${SPEND_NOTE} \`idempotencyKey\` and the AI choice are optional. Example: \`{"text":"Salted coffee is here, [PRICE] this week","photoCount":0}\`.`,
      tags: ["Posts"],
    })
    .input(suggestCarouselRequest)
    .output(suggestCarouselResource)
    .errors(possibleErrorsOnStudioAi)
    .handler(
      async ({ context, input }) =>
        await suggestCarouselFor(studioCaller(context), input),
    ),

  writeVideoPrompt: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/video-prompt",
      summary: "Write shot description for AI video",
      description: `Use it before \`createMedia\` with \`kind: "aiVideo"\`: turns the post text into the shot description the video provider films (what the camera sees, one simple motion, no text or logos in the picture). Returns \`prompt\`: show it to the seller to edit, then pass it to \`createMedia\`. Send \`hasStartImage: true\` when the video starts from a photo, so the description only says how the photo comes to life. One text call to the selected AI provider, paid with the selected key or AI Platform credits; it does not start a video and costs nothing at the video provider. Nothing is saved. ${SPEND_NOTE} Example: \`{"text":"Salted coffee is here, cold and creamy","hasStartImage":true}\`.`,
      tags: ["Posts"],
    })
    .input(writeVideoPromptRequest)
    .output(writeVideoPromptResource)
    .errors(possibleErrorsOnStudioAi)
    .handler(
      async ({ context, input }) =>
        await writeVideoPromptFor(studioCaller(context), input),
    ),

  draftFromIdea: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/draft",
      summary: "Write post per channel from idea",
      description: `Use it after an idea is chosen (and, optionally, an opening from \`suggestOpenings\`): returns one text per channel of \`destinations\` (each in that channel's style and within its character limit, starting with the opening when one is sent, otherwise with a short hook the AI writes) and \`missingFacts\`, the facts the post still needs, left as \`[NAME]\` placeholders in the text (never invented). Nothing is saved: put the texts into \`socialPosts.create\` yourself. \`destinations\` takes ids, page names or channel names; omit it for every ready destination. ${SPEND_NOTE} \`opening\` is optional. Example: \`{"idea":{...},"destinations":["instagram"]}\`.`,
      tags: ["Posts"],
    })
    .input(draftFromIdeaRequest)
    .output(draftFromIdeaResource)
    .errors(possibleErrorsOnStudioAi)
    .handler(
      async ({ context, input }) =>
        await draftFromIdeaFor(studioCaller(context), input),
    ),

  suggestTimes: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/posts/ai/time-suggestions",
      summary: "Suggest up to 3 posting times",
      description:
        "Use it to pick when to post: returns up to 3 times with a `reason` (`bestTime`, `nextFreeSlot`, `emptyDay`) and a `basis` (`history` when the destination has enough results of its own, else `general`). Free (no model call) and nothing is scheduled: pass the chosen time to `socialPosts.create` as `plannedAt` or `scheduledAt`. Allowed in a workspace whose plan has expired. Example: `?destination=facebook`.",
      tags: ["Posts"],
    })
    .input(suggestTimesFields)
    .output(suggestTimesResource)
    .errors(possibleErrorsOnStudioReading)
    .handler(
      async ({ context, input }) =>
        await suggestTimesFor(context.workspace, input),
    ),

  reviewDraft: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: AI_REVIEW_TOKEN_PATH,
      summary: "Check draft before saving",
      description:
        'Use it before `socialPosts.create` to find what would stop the post: `missingFact` (a `[NAME]` placeholder is left), `tooLong`, `mediaRequired` (the channel needs an image or video) and `channelUnsupported` (the channel cannot publish this), each with the `destinationId` it is about. A target may carry its own `media` (as in `socialPosts.create`), checked instead of `media` for that destination. Free (no model call), nothing is saved. Allowed in a workspace whose plan has expired. Example: `{"text":"Salted coffee, [PRICE] this week","targets":[{"destinationId":"123"}],"media":[]}`.',
      tags: ["Posts"],
    })
    .input(reviewDraftFields)
    .output(reviewDraftResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(
      async ({ context, input }) =>
        await reviewDraftFor(context.workspace, input),
    ),

  autoDraft: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/auto-draft",
      summary: "Choose idea and write post with AI",
      description: `Use it when the seller says "do it for me": picks an idea, an opening and writes one version per channel in a single call; a version over its channel's limit is shortened by one more model call, as \`createDraftPost\` does. The result has the idea, the opening, one version per channel in \`variants\` (ideas never come from the shop's catalog, so \`media\` is empty), the first suggested time in \`time\`, and \`missingFacts\`. When a destination takes video and no image and \`ai.canMakeVideo\` of \`getStatus\` is true, the result also has \`scenes\`: 3 up to the server's most (\`limits.maxScenes\` of \`getStatus\`) suggested video scenes (one short sentence each), written by one more model call; pass them to \`createMedia\` with \`kind: "video"\`. Left out when none could be written. Returns \`needsBusinessDescription: true\` (no model call) when the page has nothing to build from. Nothing is saved: pass \`variants\`, \`media\` and \`time\` to \`socialPosts.create\`. Not stopped if the caller disconnects: a retry with the same \`idempotencyKey\` returns the stored result. ${SPEND_NOTE} Example: \`{"destinations":["facebook"]}\`.`,
      tags: ["Posts"],
    })
    .input(autoDraftRequest)
    .output(autoDraftResource)
    .errors(possibleErrorsOnStudioAi)
    .handler(
      async ({ context, input }) =>
        await autoDraftFor(studioCaller(context), input),
    ),

  createDraftPost: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/draft-post",
      summary: "Write draft post from one sentence",
      description: `Use it for "make me a post": one call writes the post for every destination and saves it as a draft you can schedule. Everything is optional: \`prompt\` (what to post, in the seller's own words; omit it and the AI chooses the topic as \`autoDraft\` does: an idea from the page's profile, products, comments and upcoming occasions, its opening, then the post, which is three paid model calls instead of one; on a page with too little to choose from it answers 422 \`needsBusinessDescription\`), \`destinations\` (ids, page names or channel names; omit for the destinations of the most recent post that are still ready, else every ready one), \`when\` (ISO 8601 with a time zone; only written as the draft's planned time), \`media\` (\`auto\` or \`none\`). The AI writes the text for each channel and may name a product; code attaches that product's image and link, a link only if the sentence has one, and valid default options. A price, date or address that was not given stays as \`[NAME]\` and is listed in \`missing\` (never invented). The result has \`socialPostId\`, the text per destination in \`variants\`, \`mediaFileIds\`, \`suggestedTime\`, \`missing\` (plain sentences), \`issues\` (every content-check issue per destination, such as a required option with no default), \`nextActions\` and \`aiUsed\` (the AI that was chosen automatically); \`mediaJobId\` is set when an AI image will be attached later, and \`productId\` when the post is about a shop product. Never schedules or publishes: schedule it with \`socialPosts.update\` (\`scheduledAt\`) or publish with \`socialPosts.publish\` once \`missing\` is empty. Call \`getStatus\` first to see what is connected. Paid model calls with the selected AI integration or AI Platform credits. \`idempotencyKey\` and \`integrationId\` + \`model\` are optional: an identical call within 10 minutes returns the same draft (no second post, no second model call; send a new key for a new draft); a draft made with your own \`idempotencyKey\` is returned for that key whenever it is sent again, with no model call; two at once make one (409 \`aiRequestInProgress\` for the second); 422 \`when\` in the past or malformed, \`destinationAmbiguous\` / \`destinationUnmatched\` with the valid choices; 409 \`aiNotConnected\` with a \`fix\`. 30 calls per minute (429 \`aiRateLimited\`, retry shortly) and 500 per day (429 \`aiDailyLimitReached\`, retry tomorrow) per workspace. Not allowed in a workspace whose plan has expired. Example: \`{"prompt":"giới thiệu cà phê muối, đăng tối nay"}\`.`,
      tags: ["Posts"],
    })
    .input(createDraftPostRequest)
    .output(createDraftPostResource)
    .errors(possibleErrorsOnCreatingDraftPost)
    .handler(
      async ({ context, input }) =>
        await createDraftPostFor(
          {
            ...studioCaller(context),
            author: apiAuthor,
          },
          input,
        ),
    ),

  createPlan: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/plans",
      summary: "Plan posts for next 7 or 30 days",
      description: [
        "Use it when the seller wants a content calendar: returns a plan with one line per post, each with a `date` and `time` (local, in the plan's `timezone`), a `format` (`image`, `carousel` or `video`) and an `idea` as `suggestIdeas` returns it. At most one post a day, `postsPerWeek` a week, at the times of the first destination's posting schedule (11:00 when it has none), never at a time already queued. A line on an occasion day (such as a sale day) has `idea.source` `occasion` and a `needsInput` question the seller must answer. A page whose profile has too little to build from returns `needsBusinessDescription: true` and no plan, with no model call.",
        "Saves the plan and its lines in the workspace; nothing is drafted, scheduled or published. Change lines with `skipPlanItem` and `replacePlanItem`, then call `startPlanDrafts`. Read plans again with `listPlans` and `getPlan`.",
        PLAN_SPEND_NOTE,
        'One model call asks for every line and may be asked again once, so the call is cut off after 2 minutes. Example: `{"days":30,"postsPerWeek":3}`.',
      ].join(" "),
      tags: ["Posts"],
    })
    .input(createPlanRequest)
    .output(createPlanResource)
    .errors(possibleErrorsOnStudioPlan)
    .handler(
      async ({ context, input }) =>
        await createPlanFor(
          { ...studioCaller(context), createdBy: context.user?.id ?? null },
          input,
        ),
    ),

  listPlans: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/posts/ai/plans",
      summary: "List content plans",
      description:
        "Returns the workspace's plans newest first, without their lines (read one with `getPlan`), with `status` and `stalled`. Send `nextCursor` back as `cursor` for the next page; it is null on the last. Free (no model call) and allowed in a workspace whose plan has expired.",
      tags: ["Posts"],
    })
    .input(listPlansFields)
    .output(listPlansResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await socialPostPlanService.list({
          ...input,
          workspaceId: context.workspace.id,
        }),
    ),

  getPlan: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/posts/ai/plans/{id}",
      summary: "Read content plan",
      description:
        "Returns the plan and all its lines in date order, with each line's `status` (`planned`, `skipped`, `drafting`, `drafted`, `failed`) and, once drafted, the `socialPostId` of its draft. Poll it while the plan is `drafting`; `stalled: true` means the worker writing the drafts stopped, so call `startPlanDrafts` again. Free (no model call) and allowed in a workspace whose plan has expired.",
      tags: ["Posts"],
    })
    .input(planIdFields)
    .output(planResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await socialPostPlanService.get({
          planId: input.id,
          workspaceId: context.workspace.id,
        }),
    ),

  skipPlanItem: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/plans/{id}/items/{itemId}/skip",
      summary: "Leave one line out of plan",
      description:
        "Marks the line `skipped`: no draft is written for it. Only a `planned` or `failed` line can be skipped; a line a worker is writing or has drafted answers 409 `planItemNotEditable`. Other lines are not touched, so it is safe while drafts are being written. No model call.",
      tags: ["Posts"],
    })
    .input(planItemIdFields)
    .output(planItemResource)
    .errors(possibleErrorsOnChangingPlan)
    .handler(
      async ({ context, input }) =>
        await socialPostPlanService.skipItem({
          itemId: input.itemId,
          planId: input.id,
          workspaceId: context.workspace.id,
        }),
    ),

  restorePlanItem: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/plans/{id}/items/{itemId}/restore",
      summary: "Take skipped plan line back",
      description:
        "Marks a `skipped` line `planned` again, so `startPlanDrafts` writes a draft for it. Only a `skipped` line can be restored (409 `planItemNotEditable` otherwise). No model call.",
      tags: ["Posts"],
    })
    .input(planItemIdFields)
    .output(planItemResource)
    .errors(possibleErrorsOnChangingPlan)
    .handler(
      async ({ context, input }) =>
        await socialPostPlanService.restoreItem({
          itemId: input.itemId,
          planId: input.id,
          workspaceId: context.workspace.id,
        }),
    ),

  replacePlanItem: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/plans/{id}/items/{itemId}/replace",
      summary: "Get another idea for one plan line",
      description: [
        "Asks the AI for a different idea for the same `date`, `time` and `format`; the other lines' titles are avoided and no other line is touched. Saves the new idea on the line and returns it. Only a `planned` or `failed` line can be replaced (409 `planItemNotEditable` otherwise); a failed line becomes `planned` again.",
        PLAN_SPEND_NOTE,
        "Two replaces of the same line one after the other both run; to retry one whose response was lost, send the same `idempotencyKey`.",
      ].join(" "),
      tags: ["Posts"],
    })
    .input(replacePlanItemRequest)
    .output(planItemResource)
    .errors(possibleErrorsOnStudioPlan)
    .handler(
      async ({ context, input }) =>
        await replacePlanItemFor(studioCaller(context), input),
    ),

  startPlanDrafts: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/plans/{id}/drafts",
      summary: "Start writing drafts of plan",
      description:
        "Marks the plan `drafting` so one draft is written for every `planned` line (poll `getPlan`). Drafts are only drafts: nothing is scheduled or published. A `ready` plan, or a `done` one that has a `planned` line again, can start. Only one plan per workspace can be drafting: another live one answers 409 `planDraftsInProgress`, but a plan whose `stalled` is true is released by this call. Lines that failed for a cause of the system (the worker stopped, no AI, the AI busy or its daily limit) are written again; lines refused for what they say stay failed until `replacePlanItem`. With no AI connected it answers 409 `aiNotConnected` with a `fix` and nothing starts. A plan with no line waiting for a draft (`planned`, or `drafting` with an expired claim) answers 422 `planNothingToDraft`. Not allowed in a workspace whose plan has expired.",
      tags: ["Posts"],
    })
    .input(planIdFields)
    .output(planResource)
    .errors(possibleErrorsOnChangingPlan)
    .handler(
      async ({ context, input }) =>
        await socialPostPlanService.startDrafts({
          createdVia: "api",
          planId: input.id,
          workspaceId: context.workspace.id,
        }),
    ),

  getStatus: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/posts/ai/status",
      summary: "Check what Posts AI can do now",
      description:
        "Call it first: tells you whether an AI is connected and what it can do (`ai.canWrite`, `ai.canDrawImages`, `ai.canMakeVideo`), which AI each job uses now (`aiInUse`), which destinations can publish and why one cannot (`destinations[].problem`), whether the page profile is ready (`pageProfile`: `notRead` when it was never read (call `rebuildPageProfile`), `building` while it is read for the first time, `thin` when the page has little to learn from, `failed` when the first read failed (call `rebuildPageProfile`)) and `nextSteps`, each with a link to the settings page or the procedure to call. Free: no model call, nothing saved. Allowed in a workspace whose plan has expired. Example: no input.",
      tags: ["Posts"],
    })
    .input(getStatusFields)
    .output(getStatusResource)
    .errors(possibleErrorsOnStudioReading)
    .handler(
      async ({ context }) =>
        await socialPostAiStatusService.get(context.workspace.id),
    ),

  getAiChoices: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/posts/ai/choices",
      summary: "Read which AI each Posts job uses",
      description:
        "Returns the AI each of the four jobs uses now (`write`, `image`, `voice`, `video`), why (`source`: `saved` is the workspace's choice, `default` is what the server picks until one is saved) and what it can be changed to (`options`: only connected integrations that can do the job, each with its models; `voice` also lists voices). `current` is null when nothing connected can do the job (`video` is null until Seedance is connected; its `current` carries the default `resolution` and `watermark`). `replaced` shows the saved choice that could no longer be used (its integration was disconnected or disabled), and `current` is the default that took its place. Every Posts AI call that is not given `integrationId` + `model` uses this choice. Free: no model call. Allowed in a workspace whose plan has expired. Example: no input.",
      tags: ["Posts"],
    })
    .input(getAiChoicesFields)
    .output(getAiChoicesResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context }) => await getAiChoicesFor(context.workspace.id),
    ),

  updateAiChoices: settingsWriteAPI
    .route({
      method: "PUT",
      path: "/v1/posts/ai/choices",
      summary: "Choose AI for one Posts job",
      description:
        'Saves the AI one job uses from now on, for the whole workspace (the app, the API and agents share it). Send `task`, an `integrationId` and a `model` from `getAiChoices` `options`; for `voice` also a `voice` (an OpenAI voice name, default `alloy`; for `elevenlabs` a `voiceId` of `elevenlabs.listVoices`, required; its `model` is `eleven_flash_v2_5` or `eleven_v3`); for `video` (integration `seedance`, a model of `options`) optionally the default `resolution` (one the model makes) and `watermark` of new AI videos. Only that job changes: the others keep their choice. 404 for an integration of another workspace or one that is not connected; 422 for an integration that cannot do the job (`image` needs OpenAI, Gemini or Muse; `voice` needs OpenAI or ElevenLabs; `video` needs Seedance), a model that is not one of that provider\'s models, a voice outside the list or the ElevenLabs account, a `resolution` the model does not make, or a `resolution` or `watermark` on a job other than `video`. Nothing is paid for. A single call can still override the choice with `integrationId` + `model`. Needs a token with the `settings` scope. Example: `{"task":"image","integrationId":"gemini","model":"gemini-3.1-flash-image"}`.',
      tags: ["Posts"],
    })
    .input(updateAiChoicesFields)
    .output(updateAiChoicesResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(
      async ({ context, input }) =>
        await updateAiChoicesFor(context.workspace.id, input),
    ),

  listOccasions: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/posts/ai/occasions",
      summary: "List occasions AI writes posts about",
      description:
        "Returns `ownDates` (the shop's own dates: an anniversary, a market day; at most 50) and `upcoming` (every day AI may write about in the next 90 days: the international days, the days of the workspace's country when it has a list, and the own dates). Free: no model call. Allowed in a workspace whose plan has expired. Example: no input.",
      tags: ["Posts"],
    })
    .input(listOccasionsFields)
    .output(listOccasionsResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context }) => await listOccasionsFor(context.workspace)),

  saveOccasion: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/occasions",
      summary: "Add or change own date",
      description:
        'Adds a date the seller wants posts about, or changes one when `id` is sent. A date with `repeatsYearly: true` (default) happens every year on its `month` and `day` (29 February only in a leap year); with `repeatsYearly: false` it happens once, in `year` (required then). 422 for a day the month does not have (31 April); 409 `ownDatesLimitReached` at 50 dates (delete one with `deleteOccasion`); 404 for an `id` of another workspace. Free: no model call. Example: `{"name":"Shop anniversary","month":3,"day":5}`.',
      tags: ["Posts"],
    })
    .input(saveOccasionFields)
    .output(ownDateResource)
    .errors(possibleErrorsOnSavingOccasion)
    .handler(
      async ({ context, input }) =>
        await saveOccasionFor(context.workspace.id, input),
    ),

  deleteOccasion: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/posts/ai/occasions/{id}",
      summary: "Delete own date",
      description:
        'Deletes one of the shop\'s own dates; it cannot be undone. Deleting a date that is already gone is not an error. The built-in days cannot be deleted. Allowed in a workspace whose plan has expired. Example: `{"id":"123"}`.',
      tags: ["Posts"],
    })
    .input(deleteOccasionFields)
    .output(deleteOccasionResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(
      async ({ context, input }) =>
        await deleteOccasionFor(context.workspace.id, input),
    ),

  createMedia: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/media",
      summary: "Create AI image or video for post",
      description:
        'Queues the work and returns its `id` at once; read it with `getMedia` (or wait for the `aiMediaJobChanged` realtime event). Nothing is saved to a post or published: when the job is `ready`, its `resultFileIds` are Media Library files you attach with `socialPosts.create`. `kind: "image"` makes one image from the post `text` (and an optional `prompt`) in an `aspect` (`1:1` default, `4:5`, `9:16`). An optional `direction` (up to 300 characters of hints such as `wooden background, bright light`) is folded in by the AI that writes the prompt from the post `text` and the page profile; an own `prompt` skips that writing and wins over `direction` when both are sent. An optional `style` (`studio`, `lifestyle`, `flatLay`, `minimal`, `seasonal`) sets the look; omit it to let the AI choose. When the image AI refuses the prompt or the picture on safety grounds the job fails with `contentRejected` (not retried; `errorDetail` lists the provider\'s safety categories when it names any): change the `prompt` or the picture instead of asking again. `kind: "video"` (only when `ai.canMakeVideo` of `getStatus` is true, else 501 `mediaKindUnavailable`) renders a slideshow from 3 up to the most this server allows (`limits.maxScenes` of `getStatus`, 6 by default, at most 12) `scenes`, each a sentence of at most 120 characters and an optional Media Library image of this workspace (`mediaFileId`, else the AI makes one); `voice: true` reads the sentences aloud (uses OpenAI, ElevenLabs or AI Platform; without one the video has no sound) in the workspace\'s saved voice, or in the one named in `voiceName` (a voice of `getAiChoices` for OpenAI, a `voiceId` of `elevenlabs.listVoices` for ElevenLabs; any other answers 422). `aspect` is the shape: `9:16` vertical (default, 1080x1920), `1:1` square (1080x1080) or `4:5` Instagram feed (1080x1350); `transitions` (default true) fades from one scene to the next instead of cutting; `captions` (default true) shows each sentence on the picture, and with a voice-over only while it is spoken. The text is sent to the selected AI provider, paid with the selected key or AI Platform credits. A scene may name a public image address in `url` instead of `mediaFileId`: the server downloads it for free (the same guarded importer posts use) before the job starts and uses a temporary copy for the video, removed when the job ends unless a post uses it, so a product picture needs no AI drawing; a scene with neither is drawn by the AI, which is paid. `kind: "carousel"` draws one 1080x1350 image per slide from 2 to 8 `slides` (each a `headline` of at most 60 characters, an optional `body` of at most 140, and a background: a Media Library `mediaFileId`, or a public image `url` imported for free like a video scene; a slide with neither gets an AI image, which is paid and labelled as AI, described in the optional `language` (a BCP-47 code; the page\'s when omitted)); get the slides from `suggestCarousel`. `resultFileIds` are the slide images in order. One carousel job at a time per workspace (409 `mediaJobInProgress`); 9 slides or 1 slide answer 422. `attachToSocialPostId` names a draft of this workspace: when the job finishes the file is attached to it even if nobody has the post open (an image as the files of the post when it has none; a video as the own file of each destination that takes video only), never to a post that was edited meanwhile or is no longer a draft (422 for a post that is not a draft, 404 for a post of another workspace). Limits: one video job and three image jobs queued or running per workspace (409 `mediaJobInProgress`, with a `fix`); 3 up to `limits.maxScenes` scenes; a `mediaFileId` that is not an image of this workspace (404 or 422). `kind: "aiVideo"` asks the video provider the workspace connected (Seedance) to film a short video from a `prompt` (the shot description; `writeVideoPrompt` writes one), optionally starting from one Media Library image (`startMediaFileId`) or a public image address (`startImageUrl`, a product picture the server downloads for free and keeps as a temporary copy removed when the job ends, or at once when the limits below refuse the request after the download; never both), then the frame follows the picture, for `seconds` (default 5) in an `aspect` (default `9:16`), with or without `audio`, at a `resolution` (one of `ai.aiVideo.model.resolutions` of `getStatus`; default `720p`; 1080p costs more and not every model makes them) and with or without the provider\'s `watermark` (default false). It is charged to the seller\'s own provider account, so `confirmedCost: true` is required (send it only after the seller agreed; without it 422) and making it again is charged again. It takes minutes: poll `getMedia`; the file is saved in the Media Library and labelled as AI. One AI video at a time per workspace (409 `mediaJobInProgress`), at most `limits.aiVideosPerDay` a day counted from midnight in the workspace time zone (429 `aiVideoDailyLimit`), 409 `aiVideoNotConnected` without an account (connect it with `connections.create`, provider `seedance`), 409 `aiVideoDisabled` when the server turned it off, 422 `videoOptionUnsupported` for a length or frame the connected model does not make (`ai.aiVideo.model` of `getStatus` lists what it allows). A failed job has an `errorCode`: `resultUnknown` (the request may have reached the provider and may have been charged: check the provider account, it is not sent again), `videoTimeout` (still waiting at the provider after 60 minutes: asked to stop, not sent again), `videoModelNotOpen` (activate the model in your BytePlus account), `videoAccountOverdue` (top up the BytePlus account), `videoQuotaExceeded` (the usage, trial or queue quota is used up), `videoRealFaceRejected` (the start picture shows a real person), `videoContentRejected` (the prompt, picture or result may be sensitive or copyrighted), `videoStartImageInvalid` (the start picture is not 300 to 6000 px per side, width/height 0.4 to 2.5, under 30 MB, in a format Seedance reads: nothing was sent), `videoFailed`, `integrationUnavailable` (the key was rejected), `rateLimited`, `videoRejected`, `videoDownloadFailed` (the video was made and charged but could not be saved). 501 `mediaKindUnavailable` when this server cannot make that kind yet. The same call (same credential, same request) repeated within 10 minutes returns the job already made, so a retry never pays twice; send a new `idempotencyKey` to get a new result. With an `idempotencyKey`, the same key and request returns that job whatever its status (a failed or canceled job too, so a repeated send never pays twice; send a new key to try again), and the same key with a different request answers 422 `idempotencyKeyReused`. Not allowed in a workspace whose plan has expired: 403 `trialExpired` (or 402 `workspaceBlocked`). Example: `{"kind":"video","scenes":[{"text":"Salted coffee is here"},{"text":"Cold, creamy, a little salty"},{"text":"Try it this weekend"}],"voice":false}`.',
      tags: ["Posts"],
    })
    .input(createMediaRequest)
    .output(createMediaResource)
    .errors(possibleErrorsOnCreatingMedia)
    .handler(
      async ({ context, input }) =>
        await createMedia({
          // A token has no user; a mobile caller's member is the actor.
          actorId: context.user?.id ?? null,
          caller: `token:${context.apiToken.id}`,
          request: input,
          workspace: context.workspace,
        }),
    ),

  getMedia: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/posts/ai/media/{id}",
      summary: "Read AI media job",
      description:
        'Returns the status (`queued`, `running`, `ready`, `failed`, `canceled`), the progress (`done` of `total` scenes, slides or images; `voiceSkippedReason` when a video asked to have a voice-over was made without sound: `voiceNotConnected`, `voiceTextTooLong`, `voiceKeyInvalid`, `voiceQuotaExceeded`, `voiceNotFound`, `voiceRateLimited` or `voiceFailed`) and, when `ready`, the Media Library file ids in `resultFileIds` and the same files with their `url`, `name` and `mimeType` in `resultFiles` (a file deleted since is left out of `resultFiles`). Each file has `aiGenerated`: true when it contains AI content (an AI picture, an AI-drawn slide background or an AI voice-over), and then it is labelled as made by AI wherever it is shown; false for a file made only from your own pictures. A job that no worker is going to finish reads as `failed` with `errorCode: "workerUnavailable"`; create it again. Allowed in a workspace whose plan has expired.',
      tags: ["Posts"],
    })
    .input(mediaJobIdFields)
    .output(mediaJobResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await aiMediaJobService.get({
          id: input.id,
          workspaceId: context.workspace.id,
        }),
    ),

  cancelMedia: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: AI_MEDIA_CANCEL_TOKEN_PATH,
      summary: "Cancel AI media job",
      description:
        "Cancels a job that is `queued` or `running`; this cannot be undone, and anything it already made is deleted. A job that is already `ready`, `failed` or `canceled` is returned unchanged. Allowed in a workspace whose plan has expired.",
      tags: ["Posts"],
    })
    .input(mediaJobIdFields)
    .output(mediaJobResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(
      async ({ context, input }) =>
        await aiMediaJobService.cancel({
          id: input.id,
          workspaceId: context.workspace.id,
        }),
    ),

  getPageProfile: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/posts/ai/page-profile",
      summary: "Read what AI understands about page",
      description:
        "Returns what the AI knows about one destination (`destinationId` from `publishDestinations.list`): `sells`, `voice`, `contact` (each with `value`, `sources` and `editedByUser`), `commonQuestions` the customers ask, the seller's standing `instructions` and `builtAt`. `status`: `notRead` when the page was never read and has no profile (call `rebuildPageProfile`, or run an AI action), `building` while it is being read for the first time, `thin` when the page has too little to learn from (ask the seller what they sell and send it with `updatePageProfile`), `failed` when the first read failed (call `rebuildPageProfile`), else `ready`. This request only reads: it makes no model call, queues nothing and saves nothing. A profile that is missing, older than 7 days or failed is read by the AI only when an AI action that uses it runs (an idea, a draft, a plan, a series run) or when you call `rebuildPageProfile`; until then `status` stays `notRead` or `failed`. 404 for a destination of another workspace. Allowed in a workspace whose plan has expired. Example: `?destinationId=123`.",
      tags: ["Posts"],
    })
    .input(getPageProfileFields)
    .output(pageProfileResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await getPageProfileFor(context.workspace.id, input),
    ),

  updatePageProfile: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/posts/ai/page-profile",
      summary: "Correct what AI understands about page",
      description:
        'Use it when the AI got the page wrong or the seller wants to tell it something. `fields` changes `sells`, `voice` or `contact` (up to 500 characters each): every field you send becomes the seller\'s own (`editedByUser: true`) and is never replaced when the page is read again. `instructions` is the WHOLE list of standing notes ("no emoji", "always end with the address"): at most 20, each at most 120 characters, and it replaces the current list, so send every note to keep (an empty list clears them); omit it to leave them alone. Send at least one of the two (422 otherwise). Works for a page that was never read: the edit creates the profile and the next read fills the rest around it. Returns the profile as `getPageProfile` does. 404 for a destination of another workspace; 409 `pageProfileWriteConflict` when it kept changing under three tries (call again). Makes no model call. Example: `{"destinationId":"123","fields":{"sells":"Salted coffee and pastries"},"instructions":["No emoji"]}`.',
      tags: ["Posts"],
    })
    .input(updatePageProfileRequest)
    .output(pageProfileResource)
    .errors(possibleErrorsOnUpdatingPageProfile)
    .handler(
      async ({ context, input }) =>
        await updatePageProfileFor(context.workspace.id, input),
    ),

  rebuildPageProfile: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/page-profile/rebuild",
      successStatus: 202,
      summary: "Read page again",
      description:
        'Queues a new read of the destination\'s page and posts and returns 202 at once; read `getPageProfile` later for the result (or wait for the `pageProfileChanged` realtime event). Fields the seller edited are kept. A read already waiting or running counts as this one, so calling it twice queues one. Refused with 429 `pageProfileRebuildTooSoon` (and a `fix`) when the profile was read less than 10 minutes ago. The worker makes a paid model call with the selected AI integration or AI Platform credits, so it is not allowed in a workspace whose plan has expired (403 `trialExpired` or 402 `workspaceBlocked`). 404 for a destination of another workspace. Example: `{"destinationId":"123"}`.',
      tags: ["Posts"],
    })
    .input(rebuildPageProfileFields)
    .output(rebuildPageProfileResource)
    .errors(possibleErrorsOnRebuildingPageProfile)
    .handler(
      async ({ context, input }) =>
        await rebuildPageProfileFor(context.workspace.id, input),
    ),
}
