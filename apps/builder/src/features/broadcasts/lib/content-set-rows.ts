import {
  type ContentSetCandidate,
  type ContentSetRow,
  contentSetKey,
  contentSetRowTemplateKey,
  type EffectiveContentSetRow,
  effectiveRowByPage,
  isSameContentSetName,
} from "@chatbotx.io/database/partials"
import {
  extractMessengerFlowButtons,
  type MessengerTemplateComponent,
  type MessengerTemplateParams,
} from "@chatbotx.io/flow-config"
import {
  type CardSetChoice,
  describeBroadcastContentSet,
  expectedSetOf,
  seedContentSetParams,
} from "@/features/integration-messenger/message-templates/lib/content-sets"
import type { ListMessengerMessageTemplatesResponse } from "@/features/integration-messenger/message-templates/schema/query"
import type { BroadcastTargetRequest } from "../schema/action"
import { SENDABLE_MESSENGER_TEMPLATE_STATUS } from "./broadcast-targets"

type MessengerTemplate = ListMessengerMessageTemplatesResponse[number]

/**
 * A broadcast card as the form holds it: the target plus UI-only state the
 * server never sees (the action schema strips it).
 */
export type ContentSetTarget = BroadcastTargetRequest & {
  /** The set chosen on the card itself. */
  contentSet?: CardSetChoice
  /** The Page was added by a content set row, so removing that row removes it. */
  rowOwned?: boolean
  /** The user changed the card's template, set or values by hand. */
  manual?: boolean
}

/** What a change of the rows does to the form, as complete payloads. */
export type RowTransitionPlan = {
  /** Targets of Pages the rows add. */
  add: ContentSetTarget[]
  /** Pages a row added that no row covers any more. */
  remove: string[]
  /** Complete replacements of the cards of Pages whose deciding row changed. */
  replace: ContentSetTarget[]
  /** Suppressed Pages the newly chosen row adds back. */
  readdedFromSuppression: string[]
  /** Hand-edited cards the change replaces or removes. */
  confirmCount: number
  /** Identifies exactly those cards and their replacements, to ask again when they change. */
  snapshotKey: string
}

/** The sendable templates of the eligible Pages, as the rows see them. */
export const toContentSetCandidates = (
  templates: readonly MessengerTemplate[],
  eligibleInboxIds: ReadonlySet<string>,
): ContentSetCandidate[] =>
  templates
    .filter(
      (template) =>
        template.status === SENDABLE_MESSENGER_TEMPLATE_STATUS &&
        eligibleInboxIds.has(template.integrationMessenger.inboxId),
    )
    .map((template) => ({
      inboxId: template.integrationMessenger.inboxId,
      templateId: template.id,
      name: template.name,
      language: template.language,
      contentSets: template.contentSets,
    }))

/** A template's params with the set filled in over its default set, and its buttons without flows. */
export const seedMessengerTarget = (
  template: MessengerTemplate,
  setName: string | undefined,
): Pick<BroadcastTargetRequest, "templateData" | "buttons"> => ({
  templateData: seedContentSetParams(template, setName),
  buttons: extractMessengerFlowButtons(
    template.components as MessengerTemplateComponent[],
  ).map((button) => ({ id: button.id, label: button.label, flowId: "" })),
})

/** One row the picker offers, with how many Pages it covers. */
export type ContentSetRowChoice = { row: ContentSetRow; pages: number }

/** A row's identity: its template (name + language) and set, compared like the stored keys. */
export const contentSetRowKey = (row: ContentSetRow): string =>
  `${contentSetRowTemplateKey(row)}\u0000${contentSetKey(row.setName)}`

/** Every "template (name + language) · set" pair the candidates hold, with its Page count. */
export const listContentSetRowChoices = (
  candidates: readonly ContentSetCandidate[],
): ContentSetRowChoice[] => {
  const choices = new Map<
    string,
    { row: ContentSetRow; inboxIds: Set<string> }
  >()
  for (const candidate of candidates) {
    for (const set of candidate.contentSets ?? []) {
      const row: ContentSetRow = {
        templateName: candidate.name,
        language: candidate.language,
        setName: set.name,
      }
      const choice = choices.get(contentSetRowKey(row)) ?? {
        row,
        inboxIds: new Set<string>(),
      }
      choice.inboxIds.add(candidate.inboxId)
      choices.set(contentSetRowKey(row), choice)
    }
  }
  return [...choices.values()]
    .map(({ row, inboxIds }) => ({ row, pages: inboxIds.size }))
    .sort(
      (left, right) =>
        left.row.templateName.localeCompare(right.row.templateName) ||
        left.row.language.localeCompare(right.row.language) ||
        left.row.setName.localeCompare(right.row.setName),
    )
}

/** Whether two rows are the same pair (set names compared without regard to case). */
export const isSameContentSetRow = (
  left: ContentSetRow,
  right: ContentSetRow,
): boolean => contentSetRowKey(left) === contentSetRowKey(right)

/** How many Pages the row covers; 0 when its template or set is gone. */
export const rowPageCount = (
  row: ContentSetRow,
  candidates: readonly ContentSetCandidate[],
): number => effectiveRowByPage([row], candidates).size

const sameDecision = (
  left: EffectiveContentSetRow | undefined,
  right: EffectiveContentSetRow | undefined,
): boolean =>
  left !== undefined &&
  right !== undefined &&
  left.candidate.templateId === right.candidate.templateId &&
  isSameContentSetName(left.row.setName, right.row.setName)

/** The card's UI-only state removed, as the server would see it. */
export const stripCardState = ({
  contentSet: _contentSet,
  rowOwned: _rowOwned,
  manual: _manual,
  ...target
}: ContentSetTarget): BroadcastTargetRequest => target

const holdsHandWork = (card: ContentSetTarget): boolean =>
  card.manual === true && Boolean(card.templateId)

/**
 * What a change of the rows does to the form, as complete payloads:
 * - add: only the newly chosen row adds Pages: those it covers that are not in the
 *   broadcast, including Pages the user removed by hand (`suppressed`);
 * - replace: Pages whose deciding row changed get the whole card of that row
 *   (its template; the set over the template's default set; buttons kept only
 *   when the template is the same). A Page whose deciding row did not change
 *   is left alone, so hand changes survive;
 * - remove: Pages a row added that no row covers any more. Pages the user kept
 *   by hand stay, and so does a Page that lost its coverage.
 * `confirmCount` counts the hand-edited cards the change replaces or removes.
 */
export const planRowTransition = (input: {
  rows: readonly ContentSetRow[]
  prevRows: readonly ContentSetRow[]
  /** The broadcast's cards, `manual` already resolved (a reopened draft's are manual). */
  cards: readonly ContentSetTarget[]
  candidates: readonly ContentSetCandidate[]
  templates: ReadonlyMap<string, MessengerTemplate>
  suppressed: ReadonlySet<string>
  /** The row the user just chose, when the change is a choice. */
  newRow?: ContentSetRow
}): RowTransitionPlan => {
  const next = effectiveRowByPage(input.rows, input.candidates)
  const previous = effectiveRowByPage(input.prevRows, input.candidates)
  const newlyCovered = input.newRow
    ? effectiveRowByPage([input.newRow], input.candidates)
    : new Map<string, EffectiveContentSetRow>()
  const cardByInboxId = new Map(input.cards.map((card) => [card.inboxId, card]))

  const add: ContentSetTarget[] = []
  const readdedFromSuppression: string[] = []
  const replace: ContentSetTarget[] = []
  const handWork: {
    before: ContentSetTarget
    after: ContentSetTarget | null
  }[] = []

  for (const [inboxId, decided] of next) {
    const template = input.templates.get(decided.candidate.templateId)
    if (!template) {
      continue
    }
    const seed = seedMessengerTarget(template, decided.row.setName)
    const card = cardByInboxId.get(inboxId)
    if (!card) {
      // Only the row the user just chose adds Pages: a reorder or a removal
      // never does, even for a Page a refetch newly made covered.
      if (!newlyCovered.has(inboxId)) {
        continue
      }
      if (input.suppressed.has(inboxId)) {
        readdedFromSuppression.push(inboxId)
      }
      add.push({
        inboxId,
        templateId: template.id,
        templateData: seed.templateData,
        buttons: seed.buttons,
        rowOwned: true,
        manual: false,
      })
      continue
    }
    if (sameDecision(previous.get(inboxId), decided)) {
      continue
    }
    const { contentSet: _contentSet, ...kept } = card
    const replacement: ContentSetTarget = {
      ...kept,
      templateId: template.id,
      templateData: seed.templateData,
      buttons: card.templateId === template.id ? card.buttons : seed.buttons,
      manual: false,
    }
    replace.push(replacement)
    if (holdsHandWork(card)) {
      handWork.push({ before: card, after: replacement })
    }
  }

  const remove = input.cards
    .filter((card) => card.rowOwned === true && !next.has(card.inboxId))
    .map((card) => {
      if (holdsHandWork(card)) {
        handWork.push({ before: card, after: null })
      }
      return card.inboxId
    })

  const snapshot = handWork
    .map(({ before, after }) => ({
      inboxId: before.inboxId,
      before: [
        before.templateId,
        before.templateData,
        before.buttons,
        before.contentSet,
      ],
      // Button ids of a replacement are generated anew by each plan.
      after: after && [
        after.templateId,
        after.templateData,
        after.buttons?.map((button) => [button.label, button.flowId]),
      ],
    }))
    .sort((left, right) => left.inboxId.localeCompare(right.inboxId))

  return {
    add,
    remove,
    replace,
    readdedFromSuppression,
    confirmCount: handWork.length,
    snapshotKey: JSON.stringify(snapshot),
  }
}

/** The form's `inboxIds` and `targets` after the plan: replaced in place, removed, added last. */
export const applyRowTransition = (
  form: { inboxIds: readonly string[]; targets: readonly ContentSetTarget[] },
  plan: RowTransitionPlan,
): { inboxIds: string[]; targets: ContentSetTarget[] } => {
  const removed = new Set(plan.remove)
  const replacements = new Map(
    plan.replace.map((target) => [target.inboxId, target]),
  )
  return {
    inboxIds: [
      ...form.inboxIds.filter((inboxId) => !removed.has(inboxId)),
      ...plan.add.map((target) => target.inboxId),
    ],
    targets: [
      ...form.targets
        .filter((target) => !removed.has(target.inboxId))
        .map((target) => replacements.get(target.inboxId) ?? target),
      ...plan.add,
    ],
  }
}

/**
 * The suppressed Pages after the user changed the Page selection by hand:
 * a Page they removed that a row covers is suppressed, a Page they added is not.
 */
export const suppressedAfterManualChange = (input: {
  prevInboxIds: readonly string[]
  inboxIds: readonly string[]
  rows: readonly ContentSetRow[]
  candidates: readonly ContentSetCandidate[]
  suppressed: ReadonlySet<string>
}): Set<string> => {
  const now = new Set(input.inboxIds)
  const before = new Set(input.prevInboxIds)
  const covered = effectiveRowByPage(input.rows, input.candidates)
  const suppressed = new Set(input.suppressed)
  for (const inboxId of before) {
    if (!now.has(inboxId) && covered.has(inboxId)) {
      suppressed.add(inboxId)
    }
  }
  for (const inboxId of now) {
    if (!before.has(inboxId)) {
      suppressed.delete(inboxId)
    }
  }
  return suppressed
}

/** `cards` with `manual` filled in: every card of a reopened draft is the user's own. */
export const withManualFlags = (
  cards: readonly ContentSetTarget[],
  reopenedInboxIds: ReadonlySet<string>,
): ContentSetTarget[] =>
  cards.map((card) => ({
    ...card,
    manual: card.manual ?? reopenedInboxIds.has(card.inboxId),
  }))

/**
 * The cards of Pages the user just added by hand that a chosen row covers: each
 * gets the template and values of the row that decides it. They stay the user's
 * Pages (not `rowOwned`), so no row change ever removes them.
 */
export const cardsForAddedPages = (input: {
  inboxIds: readonly string[]
  rows: readonly ContentSetRow[]
  candidates: readonly ContentSetCandidate[]
  templates: ReadonlyMap<string, MessengerTemplate>
}): ContentSetTarget[] => {
  const decided = effectiveRowByPage(input.rows, input.candidates)
  return input.inboxIds.flatMap((inboxId) => {
    const row = decided.get(inboxId)
    const template = row && input.templates.get(row.candidate.templateId)
    return row && template
      ? [
          {
            inboxId,
            templateId: template.id,
            ...seedMessengerTarget(template, row.row.setName),
            manual: false,
          },
        ]
      : []
  })
}

/** The set the Page's row fills a card holding `templateId` from, if any. */
export const rowSetFor = (
  decided: EffectiveContentSetRow | undefined,
  templateId: string | undefined,
): string | undefined =>
  decided && decided.candidate.templateId === templateId
    ? decided.row.setName
    : undefined

/**
 * The cards whose values no longer equal the set they are expected to hold
 * (their own choice, else their row's set): the ones "Restore" puts back.
 */
export const editedCardInboxIds = (input: {
  cards: readonly ContentSetTarget[]
  templates: ReadonlyMap<string, MessengerTemplate>
  effective: ReadonlyMap<string, EffectiveContentSetRow>
}): string[] =>
  input.cards.flatMap((card) => {
    const template = card.templateId
      ? input.templates.get(card.templateId)
      : undefined
    return template &&
      describeBroadcastContentSet({
        template,
        setName: expectedSetOf({
          card: card.contentSet,
          row: rowSetFor(input.effective.get(card.inboxId), card.templateId),
        }),
        templateData: card.templateData as MessengerTemplateParams | undefined,
      }).origin === "edited"
      ? [card.inboxId]
      : []
  })
