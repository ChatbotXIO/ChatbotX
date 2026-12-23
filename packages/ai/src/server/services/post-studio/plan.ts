import type {
  StudioProfile,
  StudioSources,
} from "@chatbotx.io/business/social-post-ai/studio-shared"
import { normalizeForMatch } from "@chatbotx.io/utils/normalize-for-match"
import type { PostIdea, PostIdeaSource } from "@chatbotx.io/utils/post-idea"
import type { IdeaClaimFacts } from "@chatbotx.io/utils/post-idea-claims"
import type { PostLanguage } from "@chatbotx.io/utils/post-language"
import type { Occasion } from "@chatbotx.io/utils/post-occasions"
import {
  assignPlanFormats,
  type PostPlanSuggestion,
} from "@chatbotx.io/utils/post-plan"
import type { PostPlanFormat } from "@chatbotx.io/utils/post-plan-format"
import type { PlanSlot } from "@chatbotx.io/utils/posting-slots"
import type { LanguageModel } from "ai"
import { z } from "zod"
import {
  allowedIdeaSources,
  CLAIMS_USED_RULE,
  dataBlocks,
  type IdeasProps,
  ideaWireFields,
  toIdea,
  verifiedLines,
  withChosenProductOnly,
} from "./ideas"
import {
  askForJson,
  block,
  languageLine,
  PostStudioOutputError,
} from "./shared"

const BASE_OUTPUT_TOKENS = 400
/** One idea is about 100 tokens of JSON; non-English text takes up to three times as many, so allow 350 each. */
const OUTPUT_TOKENS_PER_SLOT = 350
const MAX_OUTPUT_TOKENS = 12_000

/** What the model is asked to send: the idea fields plus the slot number it is for; every field required (strict mode). */
const planWireSchema = z.object({
  ideas: z.array(z.object({ ...ideaWireFields, slot: z.number() })),
})
/** Read back item by item, so one bad idea does not cost the others. */
const looseItems = z.object({ ideas: z.array(z.unknown()) })
const slotNumber = z.object({ slot: z.number().int() })

type PlanProps = {
  claimFacts: IdeaClaimFacts
  excludeTitles: readonly string[]
  /** What the plan's posts may be made of, in turn (one format means every slot has it). */
  formats: readonly PostPlanFormat[]
  model: LanguageModel
  occasions: readonly Occasion[]
  /** The post's language, else the page's (`resolvePostLanguage`); null when neither is known. */
  language: PostLanguage | null
  profile: StudioProfile
  signal?: AbortSignal
  slots: readonly PlanSlot[]
  sources: StudioSources
}

type Slot = PlanSlot & {
  format: PostPlanFormat
  /** 1-based, as the model sees it. */
  number: number
  occasion: Occasion | null
}

const buildPrompt = (
  slots: readonly Slot[],
  ideasProps: IdeasProps,
  exclude: readonly string[],
): string =>
  [
    `Task: Write one post idea for each of the ${slots.length} SLOTS below, for the next posts of this page.`,
    languageLine(ideasProps.language),
    `Each idea is {"slot":<the slot number>,"title":"<short title>","source":"<one of: ${allowedIdeaSources(ideasProps.sources, ideasProps.claimFacts, []).join(", ")}, or occasion for an OCCASION slot>","brief":"<one or two sentences: what the post is about>","needsInput":<null, or one short question when a fact such as a price or date is missing>,"productId":<id from PRODUCTS or null>,"channelPostId":<id from PAST_POSTS or null>,"commentIndexes":[<numbers from COMMENTS the idea is built on, or empty>],"claimsUsed":[<claims the idea makes, or empty>]}.`,
    CLAIMS_USED_RULE,
    'Use a source only when its block exists; fill what the sources cannot cover with "pageFit" ideas that fit what the page is about. Do not invent products, prices, dates or customer quotes.',
    "A slot marked OCCASION is on that day: its idea has source occasion and a needsInput question asking the seller how the page wants to mark that day (a message, a wish, an offer if it has one): never assume the page sells anything or that the day is a sales day. No other slot has source occasion.",
    "Each slot says what its post is made of (image, carousel or video): shape the idea for it. Spread products and angles across the slots; never use the same title twice.",
    ...verifiedLines(ideasProps),
    "Do not repeat any title in the ALREADY_SHOWN block.",
    `Reply with JSON: {"ideas":[...]} with exactly one item for each slot, ${slots.length} in all.`,
    "",
    [
      ...dataBlocks(ideasProps, exclude),
      block(
        "SLOTS",
        slots
          .map(
            (slot) =>
              `${slot.number} | ${slot.date} ${slot.time} | ${slot.format}${slot.occasion ? ` | OCCASION: ${slot.occasion.name}` : ""}`,
          )
          .join("\n"),
      ),
    ].join("\n\n"),
  ].join("\n")

/** An idea fits its slot when an occasion day has an occasion idea with a question, and no other day has one. */
const fitsSlot = (idea: PostIdea, slot: Slot): boolean =>
  slot.occasion
    ? idea.source === "occasion" && idea.needsInput !== null
    : idea.source !== "occasion"

/**
 * One idea for each of `slots`, in slot order, each with the format it is made
 * of. The server assigns the formats (in turn, from `formats`) and the
 * occasion days; the model writes only the ideas. An idea that does not fit
 * its slot, repeats a title, or claims what the page's data does not support
 * is dropped, and one more call asks for just the slots still empty. Throws
 * `PostStudioOutputError` when that still leaves a slot empty.
 */
export async function suggestPlan(
  props: PlanProps,
): Promise<PostPlanSuggestion[]> {
  const formats = assignPlanFormats(props.formats, props.slots.length)
  const slots: Slot[] = props.slots.map((slot, index) => ({
    ...slot,
    format: formats[index],
    number: index + 1,
    occasion: props.occasions.find((o) => o.date === slot.date) ?? null,
  }))
  const slotOccasions = slots.flatMap((slot) =>
    slot.occasion ? [slot.occasion] : [],
  )
  // A plan has no product the seller chose: the catalog is never a source.
  const ideasProps = withChosenProductOnly({
    claimFacts: props.claimFacts,
    excludeTitles: props.excludeTitles,
    language: props.language,
    model: props.model,
    occasions: slotOccasions,
    profile: props.profile,
    signal: props.signal,
    sources: props.sources,
  })
  const taken = new Set(
    props.excludeTitles.map((title) => normalizeForMatch(title).trim()),
  )
  const found = new Map<number, PostIdea>()

  const ask = async (open: readonly Slot[]): Promise<void> => {
    const answer = looseItems.safeParse(
      await askForJson({
        maxOutputTokens: Math.min(
          BASE_OUTPUT_TOKENS + OUTPUT_TOKENS_PER_SLOT * open.length,
          MAX_OUTPUT_TOKENS,
        ),
        model: props.model,
        prompt: buildPrompt(open, ideasProps, [
          ...props.excludeTitles,
          ...[...found.values()].map((idea) => idea.title),
        ]),
        schema: planWireSchema,
        signal: props.signal,
      }),
    )
    if (!answer.success) {
      return
    }
    for (const raw of answer.data.ideas) {
      const asked = slotNumber.safeParse(raw)
      const slot = asked.success
        ? open.find((candidate) => candidate.number === asked.data.slot)
        : undefined
      if (!slot || found.has(slot.number)) {
        continue
      }
      const allowed: PostIdeaSource[] = [
        ...allowedIdeaSources(ideasProps.sources, ideasProps.claimFacts, []),
        ...(slot.occasion ? (["occasion"] as const) : []),
      ]
      const idea = toIdea(raw, ideasProps, allowed)
      const key = idea ? normalizeForMatch(idea.title).trim() : ""
      if (idea && fitsSlot(idea, slot) && !taken.has(key)) {
        taken.add(key)
        found.set(slot.number, idea)
      }
    }
  }

  await ask(slots)
  const missing = slots.filter((slot) => !found.has(slot.number))
  if (missing.length > 0) {
    await ask(missing)
  }
  const suggestions: PostPlanSuggestion[] = []
  for (const slot of slots) {
    const idea = found.get(slot.number)
    if (idea) {
      suggestions.push({
        date: slot.date,
        format: slot.format,
        idea,
        time: slot.time,
      })
    }
  }
  if (suggestions.length < slots.length) {
    throw new PostStudioOutputError(
      `${suggestions.length} of ${slots.length} plan ideas`,
    )
  }
  return suggestions
}
