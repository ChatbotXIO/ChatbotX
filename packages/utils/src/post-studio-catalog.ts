/**
 * What the Posts AI studio offers, declared once: the structures of a
 * several-image post (the kinds of idea are `postIdeaSources` in
 * `post-idea.ts`). The API's schema, the prompts and the screens read this
 * list, so adding an entry is one change here (plus its i18n key). Pure data and no import of a Node module (AGENTS.md invariant 25):
 * `post-studio-catalog.test.ts` and the Edge graph test hold both. The voices
 * come from `aiTextToSpeechVoiceTypes` (flow-config, which depends on this
 * package) and are not declared here.
 */

/** The structures a carousel's slides can follow. */
export const carouselKinds = [
  "sales",
  "educational",
  "story",
  "fromPhotos",
] as const
export type CarouselKind = (typeof carouselKinds)[number]

export type CarouselKindSpec = {
  id: CarouselKind
  /** Needs the seller's own photos: offered only with two or more (one slide per photo). */
  requiresOwnPhotos: boolean
  /** What each slide is, in order, as words the prompt puts after "In order:". */
  slideRoles: readonly string[]
}

export const POST_STUDIO_CAROUSEL_KINDS: readonly CarouselKindSpec[] = [
  {
    id: "sales",
    requiresOwnPhotos: false,
    slideRoles: [
      "the hook",
      "the problem",
      "the solution",
      "the proof",
      "the call to buy",
    ],
  },
  {
    id: "educational",
    requiresOwnPhotos: false,
    slideRoles: [
      "the hook",
      "one tip on each following slide",
      "a short summary on the last slide",
    ],
  },
  {
    id: "story",
    requiresOwnPhotos: false,
    slideRoles: [
      "the opening",
      "the situation",
      "the climax",
      "the ending",
      "the invitation",
    ],
  },
  {
    id: "fromPhotos",
    requiresOwnPhotos: true,
    slideRoles: [
      "one short caption line per photo, in the order of the photos",
    ],
  },
]

/** The fewest slides a carousel has, and so the fewest photos a kind that needs the seller's own photos takes. */
export const CAROUSEL_MIN_SLIDES = 2

/** The kinds a seller with `photoCount` photos may use, in catalog order. */
export const carouselKindsFor = (photoCount: number) =>
  POST_STUDIO_CAROUSEL_KINDS.filter(
    (kind) => !kind.requiresOwnPhotos || photoCount >= CAROUSEL_MIN_SLIDES,
  )

/** The looks a seller can ask an AI picture for; none asked keeps the AI's own choice. */
export const postImageStyles = [
  "studio",
  "lifestyle",
  "flatLay",
  "minimal",
  "seasonal",
] as const
export type PostImageStyle = (typeof postImageStyles)[number]
