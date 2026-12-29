import {
  type ContentSet,
  isSameContentSetName,
  messengerParameterFormatOf,
  pickNamedContentSet,
  resolveContentSetValues,
} from "@chatbotx.io/database/partials"
import {
  applyMessengerTemplateParameterValues,
  describeMessengerTemplateParameters,
  flattenMessengerTemplateParams,
  type MessengerTemplateComponent,
  type MessengerTemplateParams,
} from "@chatbotx.io/flow-config"
import type { MessengerTemplateContentSetsGroupResponse } from "../schema/query"

/** Saved or edited values by flat key, the shape a set's `params` has. */
export type ContentSetValues = Record<string, string>

/** One Page's copy of a template as the group read returns it. */
export type ContentSetCopy =
  MessengerTemplateContentSetsGroupResponse["copies"][number]

/** What saving a set does to a Page, shown in the Page checklist. */
export type ContentSetPageEffect =
  | "fill"
  | "update"
  | "replaceSeparateEdits"
  | "unchanged"

/** How a Page takes the set in the editor: the shared values, or its own. */
export type ContentSetPageMode = "shared" | "custom"

/** The message text a row shows, from the template's body. */
export const templateExcerpt = (components: unknown): string =>
  (components as MessengerTemplateComponent[] | undefined)?.find(
    (component) => component.type?.toUpperCase() === "BODY",
  )?.text ?? ""

/** The set of this name on a copy, or undefined. */
export const setNamed = (
  copy: ContentSetCopy,
  name: string,
): ContentSet | undefined =>
  copy.contentSets.find((set) => isSameContentSetName(set.name, name))

const nonBlank = (values: ContentSetValues): ContentSetValues =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim()))

export const sameValues = (
  left: ContentSetValues,
  right: ContentSetValues,
): boolean => {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
  return [...keys].every((key) => (left[key] ?? "") === (right[key] ?? ""))
}

/**
 * Whether the Page holds the set `name` with other values than the shared ones
 * the editor opened with (`start`): it was edited on its own.
 */
export const holdsOtherThanStart = (props: {
  copy: ContentSetCopy
  name: string
  start: ContentSetValues
}): boolean => {
  const held = setNamed(props.copy, props.name)?.params
  return held !== undefined && !sameValues(held, nonBlank(props.start))
}

/**
 * What saving `next` as the set `name` does to a Page, judged against the values
 * the editor opened with (`start`), never against what the user typed:
 * - fill: the Page has no such set yet;
 * - unchanged: the Page already holds `next`;
 * - update: the Page still holds `start`, so it follows the edit silently;
 * - replaceSeparateEdits: the Page holds other values (it was edited on its own,
 *   or has a different set of the same name), which the save would overwrite.
 */
export const effectOn = (props: {
  copy: ContentSetCopy
  name: string
  start: ContentSetValues
  next: ContentSetValues
}): ContentSetPageEffect => {
  const current = setNamed(props.copy, props.name)
  if (!current) {
    return "fill"
  }
  if (sameValues(current.params, nonBlank(props.next))) {
    return "unchanged"
  }
  return holdsOtherThanStart(props) ? "replaceSeparateEdits" : "update"
}

/**
 * Whether saving moves this Page's default to the set: the user ticked
 * "default" and the Page's current default is another set. Shown as a tag on
 * the Page's row; it never asks for a confirmation.
 */
export const movesDefaultOn = (props: {
  copy: ContentSetCopy
  name: string
  makesDefault: boolean
}): boolean => {
  const current = props.copy.contentSets.find((set) => set.isDefault)
  return (
    props.makesDefault &&
    current !== undefined &&
    !isSameContentSetName(current.name, props.name)
  )
}

/**
 * Whether the set is the default of one of these Pages while that Page has
 * other sets: the server refuses to unset it there.
 */
export const isDefaultLocked = (
  copies: ContentSetCopy[],
  name: string,
): boolean =>
  copies.some(
    (copy) =>
      copy.contentSets.length > 1 && setNamed(copy, name)?.isDefault === true,
  )

/** Copies that can share the sets, anchor first. */
export const compatibleCopies = (
  copies: ContentSetCopy[],
  anchorId: string,
): ContentSetCopy[] =>
  copies
    .filter((copy) => copy.compatible)
    .sort(
      (left, right) =>
        Number(right.templateId === anchorId) -
        Number(left.templateId === anchorId),
    )

/**
 * Whether another set of this template already has the name (ignoring case and
 * Unicode form), so the editor can refuse it before the server does.
 * `exceptName` is the set being renamed.
 */
export const isNameTaken = (
  sets: ContentSet[],
  name: string,
  exceptName: string | null,
): boolean =>
  sets.some(
    (set) =>
      isSameContentSetName(set.name, name) &&
      (exceptName === null || !isSameContentSetName(set.name, exceptName)),
  )

/** A Messenger template's name-independent parts the broadcast form needs. */
type ContentSetTemplate = {
  components: unknown
  parameterFormat: string
  contentSets: ContentSet[] | null
}

/**
 * The template's blank params with the content set `setName` filled in over
 * the template's default set; blanks when it has neither.
 */
export const seedContentSetParams = (
  template: ContentSetTemplate,
  setName: string | undefined,
): MessengerTemplateParams =>
  applyMessengerTemplateParameterValues(
    template.components as MessengerTemplateComponent[],
    messengerParameterFormatOf(template.parameterFormat),
    resolveContentSetValues(template.contentSets, setName),
  ).params

/** Whether the card's values are exactly what filling it from the set `setName` would write. */
const holdsRequestedValues = (
  template: ContentSetTemplate,
  setName: string | undefined,
  templateData: MessengerTemplateParams | undefined,
): boolean => {
  const components = template.components as MessengerTemplateComponent[]
  return sameValues(
    flattenMessengerTemplateParams(components, templateData ?? {}),
    flattenMessengerTemplateParams(
      components,
      seedContentSetParams(template, setName),
    ),
  )
}

/** Where a broadcast card's values stand against the template's sets. */
type BroadcastContentSetOrigin = "autoFilled" | "edited"

export type BroadcastContentSetState = {
  /** Null when no set fills this template and none matches the values. */
  origin: BroadcastContentSetOrigin | null
  /**
   * The set whose values the card holds: the one it uses or the default when
   * the values still match it, else any set they match. Undefined when they
   * match none (the card was edited by hand).
   */
  matchedSet: string | undefined
  /** A set was asked for but this template does not have it, so its default set was used. */
  usedDefaultInstead: boolean
  /** Required fields still blank on the card. */
  remaining: number
}

/**
 * Derived from the card's current values and ALL of the template's sets
 * (nothing is stored): "autoFilled" while the values equal a set of the
 * template (the expected one first, then the default, then any), "edited" when
 * they match none although a set would have filled it, whether the chosen set
 * was missing, and how many required fields are still blank. A reopened draft
 * whose values equal a set is therefore "autoFilled" with that set, not edited.
 */
export const describeBroadcastContentSet = (props: {
  template: ContentSetTemplate
  /** The set the card is expected to hold (its own choice, else its row's); none when unknown. */
  setName: string | undefined
  templateData: MessengerTemplateParams | undefined
}): BroadcastContentSetState => {
  const components = props.template.components as MessengerTemplateComponent[]
  const current = flattenMessengerTemplateParams(
    components,
    props.templateData ?? {},
  )
  const sets = props.template.contentSets ?? []
  const asked = pickNamedContentSet(sets, props.setName) ?? undefined
  // The card is that set's own only while it equals everything the seed would
  // have written for it: the set merged over the default set, with every other
  // field blank. A field edited by hand anywhere makes it "edited".
  const holds = (set: ContentSet | undefined): boolean =>
    set !== undefined &&
    holdsRequestedValues(props.template, set.name, props.templateData)
  const candidates = [asked, sets.find((set) => set.isDefault), ...sets].filter(
    (set) => set !== undefined,
  )
  const matched = candidates.find(holds)
  let origin: BroadcastContentSetOrigin | null = null
  if (matched) {
    origin = "autoFilled"
  } else if (
    Object.keys(
      resolveContentSetValues(props.template.contentSets, props.setName),
    ).length > 0
  ) {
    origin = "edited"
  }
  return {
    origin,
    matchedSet: matched?.name,
    // Only when a default set exists and stood in for the missing one.
    usedDefaultInstead:
      props.setName !== undefined &&
      sets.some((set) => set.isDefault) &&
      !asked,
    remaining: describeMessengerTemplateParameters(components).filter(
      (field) => field.required && !current[field.key],
    ).length,
  }
}

/**
 * What a card's own set select holds: a named set, or "use the template's
 * default set", which differs from no choice at all (no choice follows the
 * set of the Page's row). Form state only, never saved in a broadcast.
 */
export type CardSetChoice =
  | { kind: "named"; name: string }
  | { kind: "templateDefault" }

/** The set a card is filled from: its own choice, else the set of its row. */
export const expectedSetOf = (props: {
  card: CardSetChoice | undefined
  row: string | undefined
}): string | undefined => {
  if (props.card?.kind === "named") {
    return props.card.name
  }
  return props.card?.kind === "templateDefault" ? undefined : props.row
}

/**
 * The set a card's select shows: its own choice, else the set its values match,
 * else (values edited by hand) the set it is expected to hold, when the template
 * has it.
 */
export const shownSetOf = (props: {
  card: CardSetChoice | undefined
  matched: string | undefined
  expected: string | undefined
  sets: ContentSet[]
}): string | undefined => {
  if (props.card !== undefined) {
    return props.card.kind === "named" ? props.card.name : undefined
  }
  return props.matched ?? pickNamedContentSet(props.sets, props.expected)?.name
}
