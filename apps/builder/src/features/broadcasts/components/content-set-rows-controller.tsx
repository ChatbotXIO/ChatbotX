"use client"

import {
  type ContentSetCandidate,
  type ContentSetRow,
  effectiveRowByPage,
} from "@chatbotx.io/database/partials"
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { useFormContext, useWatch } from "react-hook-form"
import { useFlowTemplate } from "@/features/flows/react-flow/stores/flow-template-store-provider"
import {
  type CardSetChoice,
  expectedSetOf,
} from "@/features/integration-messenger/message-templates/lib/content-sets"
import { syncTargetsWithInboxIds } from "../lib/broadcast-targets"
import {
  applyRowTransition,
  type ContentSetRowChoice,
  type ContentSetTarget,
  cardsForAddedPages,
  editedCardInboxIds,
  isSameContentSetRow,
  listContentSetRowChoices,
  planRowTransition,
  rowSetFor,
  seedMessengerTarget,
  stripCardState,
  suppressedAfterManualChange,
  toContentSetCandidates,
  withManualFlags,
} from "../lib/content-set-rows"
import { useConnectedInboxes } from "../lib/use-connected-inboxes"
import type { BroadcastTargetRequest } from "../schema/action"

/** A row change waiting for the user to accept replacing or removing hand-edited cards. */
type PendingRowChange = {
  rows: ContentSetRow[]
  newRow?: ContentSetRow
  /** The cards the change affects, as last shown to the user. */
  snapshotKey: string
  count: number
}

export type ContentSetRowsController = {
  /** The rows chosen this session, in order: a later row wins on a shared Page. */
  rows: readonly ContentSetRow[]
  /** Every pair the eligible Pages offer. */
  choices: readonly ContentSetRowChoice[]
  /** The sendable templates of the eligible Pages. */
  candidates: readonly ContentSetCandidate[]
  /** Hand-edited cards the pending row change would replace or remove; null when none waits. */
  pendingCount: number | null
  selectRow: (row: ContentSetRow) => void
  removeRow: (index: number) => void
  moveRow: (index: number, step: 1 | -1) => void
  confirmPending: () => void
  cancelPending: () => void
  /**
   * The user picked a template on a card. `previousTemplateId` is the template
   * the card held before the pick (the form already holds the new one).
   */
  pickTemplate: (
    inboxId: string,
    templateId: string,
    previousTemplateId: string | undefined,
  ) => void
  /** The user picked a set (or the template's default) on a card. */
  pickSet: (inboxId: string, choice: CardSetChoice) => void
  /** The user restored a card's content sets content. */
  restoreCard: (inboxId: string) => void
  /** Restores every hand-edited card to its set, in one write. */
  restoreAllEdited: () => void
  /** The Pages among `cards` whose values were edited away from their set. */
  editedInboxIdsOf: (cards: readonly ContentSetTarget[]) => string[]
  /** The user edited a card's values. */
  markManual: (inboxId: string) => void
  /** The set the Page's row fills the card's template from, if any. */
  rowSetOf: (
    inboxId: string,
    templateId: string | undefined,
  ) => string | undefined
  /** Counts the rewrites of each card, so only that card re-renders its editors. */
  seedRuns: {
    subscribe: (listener: () => void) => () => void
    get: (inboxId: string) => number
  }
}

const ContentSetRowsContext = createContext<ContentSetRowsController | null>(
  null,
)

export const useContentSetRows = (): ContentSetRowsController => {
  const controller = useContext(ContentSetRowsContext)
  if (!controller) {
    throw new Error("useContentSetRows needs an ContentSetRowsProvider")
  }
  return controller
}

/**
 * How many times the card was rewritten by the controller. A param editor reads
 * the form value only when it mounts, so the card keys its editors by this.
 */
export const useSeedRun = (inboxId: string): number => {
  const { seedRuns } = useContentSetRows()
  return useSyncExternalStore(
    seedRuns.subscribe,
    () => seedRuns.get(inboxId),
    () => 0,
  )
}

const move = <T,>(list: readonly T[], index: number, step: 1 | -1): T[] => {
  const next = [...list]
  const target = index + step
  const current = next[index]
  const neighbour = next[target]
  if (current === undefined || neighbour === undefined) {
    return next
  }
  next[index] = neighbour
  next[target] = current
  return next
}

/**
 * The one writer of `inboxIds` and `targets` for content set rows and for a
 * card's manual template or set change. Rows are session-local commands over
 * concrete cards: a change is planned as complete payloads (planRowTransition),
 * confirmed once when it would replace or remove hand-edited cards, then written
 * in one batch. Nothing reads the rows back to seed a card.
 *
 * It is inert unless `enabled` (a Messenger template broadcast): turning it off
 * drops the rows, the suppression and the seed counts, as leaving the mode does.
 *
 * Its callbacks read the latest state through a ref, so they keep their identity
 * and the context value changes only when the rows, the choices or the question do.
 */
const useContentSetRowsController = (
  hydratedTargets: BroadcastTargetRequest[] | undefined,
  enabled: boolean,
): ContentSetRowsController => {
  const { control, getValues, setValue } = useFormContext()
  const templates = useFlowTemplate((state) => state.messengerTemplates)
  const connected = useConnectedInboxes("messenger")
  const inboxIds = (useWatch({ control, name: "inboxIds" }) ?? []) as string[]

  const candidates = useMemo(
    () =>
      toContentSetCandidates(
        templates,
        new Set(connected.map((inbox) => inbox.id)),
      ),
    [templates, connected],
  )
  const templatesById = useMemo(
    () => new Map(templates.map((template) => [template.id, template])),
    [templates],
  )
  const choices = useMemo(
    () => listContentSetRowChoices(candidates),
    [candidates],
  )

  const [rows, setRows] = useState<ContentSetRow[]>([])
  const [pending, setPending] = useState<PendingRowChange | null>(null)
  const suppressed = useRef<ReadonlySet<string>>(new Set())
  const knownInboxIds = useRef<readonly string[]>(inboxIds)
  const reopenedInboxIds = useMemo(
    () => new Set(hydratedTargets?.map((target) => target.inboxId)),
    [hydratedTargets],
  )
  const effective = useMemo(
    () => effectiveRowByPage(rows, candidates),
    [rows, candidates],
  )
  const latest = useRef({
    rows,
    pending,
    candidates,
    templatesById,
    reopenedInboxIds,
    effective,
  })
  latest.current = {
    rows,
    pending,
    candidates,
    templatesById,
    reopenedInboxIds,
    effective,
  }

  const seedRunCounts = useRef(new Map<string, number>())
  const seedRunListeners = useRef(new Set<() => void>())
  const seedRuns = useMemo(
    () => ({
      subscribe: (listener: () => void) => {
        seedRunListeners.current.add(listener)
        return () => {
          seedRunListeners.current.delete(listener)
        }
      },
      get: (inboxId: string) => seedRunCounts.current.get(inboxId) ?? 0,
    }),
    [],
  )
  const bump = useCallback((ids: readonly string[]) => {
    for (const id of ids) {
      seedRunCounts.current.set(id, (seedRunCounts.current.get(id) ?? 0) + 1)
    }
    for (const listener of seedRunListeners.current) {
      listener()
    }
  }, [])

  const currentForm = useCallback(
    () => ({
      inboxIds: (getValues("inboxIds") ?? []) as string[],
      targets: (getValues("targets") ?? []) as ContentSetTarget[],
    }),
    [getValues],
  )

  // Entering the mode: a card of an earlier visit carries no meaning now (the
  // rows are gone), so the cards are plain Pages. Leaving it: drop the session.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the mode is entered or left
  useEffect(() => {
    if (!enabled) {
      setRows([])
      setPending(null)
      suppressed.current = new Set()
      seedRunCounts.current.clear()
      return
    }
    const { targets } = currentForm()
    if (
      targets.some(
        (target) =>
          target.rowOwned !== undefined ||
          target.manual !== undefined ||
          target.contentSet !== undefined,
      )
    ) {
      setValue("targets", targets.map(stripCardState))
    }
  }, [enabled])

  // The Pages the user selects or removes by hand (not the controller's writes).
  // A Page added while a row covers it takes that row's template and values.
  const inboxIdsKey = inboxIds.join(",")
  // biome-ignore lint/correctness/useExhaustiveDependencies: `inboxIdsKey` stands in for `inboxIds` by value
  useEffect(() => {
    if (!enabled || knownInboxIds.current.join(",") === inboxIdsKey) {
      knownInboxIds.current = inboxIds
      return
    }
    const known = new Set(knownInboxIds.current)
    const current = latest.current
    suppressed.current = suppressedAfterManualChange({
      prevInboxIds: knownInboxIds.current,
      inboxIds,
      rows: current.rows,
      candidates: current.candidates,
      suppressed: suppressed.current,
    })
    knownInboxIds.current = inboxIds
    const filled = cardsForAddedPages({
      inboxIds: inboxIds.filter((inboxId) => !known.has(inboxId)),
      rows: current.rows,
      candidates: current.candidates,
      templates: current.templatesById,
    })
    if (filled.length === 0) {
      return
    }
    // The form's own sync of `targets` with `inboxIds` runs after this effect,
    // so build the same list here and it finds nothing left to do.
    const synced = syncTargetsWithInboxIds(
      currentForm().targets,
      inboxIds,
    ) as ContentSetTarget[]
    const filledByInboxId = new Map(filled.map((card) => [card.inboxId, card]))
    setValue(
      "targets",
      synced.map((card) => filledByInboxId.get(card.inboxId) ?? card),
      { shouldValidate: true },
    )
    bump(filled.map((card) => card.inboxId))
  }, [inboxIdsKey, enabled])

  const planFor = useCallback(
    (nextRows: ContentSetRow[], newRow: ContentSetRow | undefined) => {
      const current = latest.current
      return planRowTransition({
        rows: nextRows,
        prevRows: current.rows,
        cards: withManualFlags(currentForm().targets, current.reopenedInboxIds),
        candidates: current.candidates,
        templates: current.templatesById,
        suppressed: suppressed.current,
        newRow,
      })
    },
    [currentForm],
  )

  const commit = useCallback(
    (nextRows: ContentSetRow[], plan: ReturnType<typeof planRowTransition>) => {
      const next = applyRowTransition(currentForm(), plan)
      const nextSuppressed = new Set(suppressed.current)
      for (const inboxId of plan.readdedFromSuppression) {
        nextSuppressed.delete(inboxId)
      }
      suppressed.current = nextSuppressed
      knownInboxIds.current = next.inboxIds
      setValue("inboxIds", next.inboxIds, { shouldDirty: true })
      setValue("targets", next.targets, {
        shouldDirty: true,
        shouldValidate: true,
      })
      setRows(nextRows)
      bump([
        ...plan.replace.map((target) => target.inboxId),
        ...plan.add.map((target) => target.inboxId),
      ])
    },
    [currentForm, setValue, bump],
  )

  const transition = useCallback(
    (nextRows: ContentSetRow[], newRow?: ContentSetRow) => {
      const plan = planFor(nextRows, newRow)
      if (plan.confirmCount > 0) {
        setPending({
          rows: nextRows,
          newRow,
          snapshotKey: plan.snapshotKey,
          count: plan.confirmCount,
        })
        return
      }
      commit(nextRows, plan)
    },
    [planFor, commit],
  )

  const confirmPending = useCallback(() => {
    const { pending: question } = latest.current
    if (!question) {
      return
    }
    // The form may have changed since the question was shown: plan again, and
    // ask again when other cards would be touched.
    const plan = planFor(question.rows, question.newRow)
    if (plan.snapshotKey !== question.snapshotKey) {
      setPending(
        plan.confirmCount > 0
          ? {
              ...question,
              snapshotKey: plan.snapshotKey,
              count: plan.confirmCount,
            }
          : null,
      )
      if (plan.confirmCount === 0) {
        commit(question.rows, plan)
      }
      return
    }
    commit(question.rows, plan)
    setPending(null)
  }, [planFor, commit])

  const selectRow = useCallback(
    (row: ContentSetRow) => {
      const { rows: current } = latest.current
      if (current.some((existing) => isSameContentSetRow(existing, row))) {
        return
      }
      transition([...current, row], row)
    },
    [transition],
  )

  const removeRow = useCallback(
    (index: number) =>
      transition(latest.current.rows.filter((_, at) => at !== index)),
    [transition],
  )

  const moveRow = useCallback(
    (index: number, step: 1 | -1) =>
      transition(move(latest.current.rows, index, step)),
    [transition],
  )

  const writeCard = useCallback(
    (inboxId: string, write: (card: ContentSetTarget) => ContentSetTarget) => {
      const targets = currentForm().targets
      const index = targets.findIndex((target) => target.inboxId === inboxId)
      const card = targets[index]
      if (!card) {
        return
      }
      setValue(`targets.${index}`, write(card), {
        shouldDirty: true,
        shouldValidate: true,
      })
      bump([inboxId])
    },
    [currentForm, setValue, bump],
  )

  const rowSetOf = useCallback(
    (inboxId: string, templateId: string | undefined) =>
      rowSetFor(effective.get(inboxId), templateId),
    [effective],
  )

  const pickTemplate = useCallback(
    (
      inboxId: string,
      templateId: string,
      previousTemplateId: string | undefined,
    ) => {
      const template = latest.current.templatesById.get(templateId)
      if (!template || templateId === previousTemplateId) {
        return
      }
      writeCard(inboxId, (card) => {
        const { contentSet: _contentSet, ...kept } = card
        const seed = seedMessengerTarget(template, undefined)
        return {
          ...kept,
          templateId,
          templateData: seed.templateData,
          buttons: seed.buttons,
          manual: true,
        }
      })
    },
    [writeCard],
  )

  const pickSet = useCallback(
    (inboxId: string, choice: CardSetChoice) => {
      writeCard(inboxId, (card) => {
        const template = card.templateId
          ? latest.current.templatesById.get(card.templateId)
          : undefined
        if (!template) {
          return card
        }
        return {
          ...card,
          templateData: seedMessengerTarget(
            template,
            choice.kind === "named" ? choice.name : undefined,
          ).templateData,
          contentSet: choice,
          manual: true,
        }
      })
    },
    [writeCard],
  )

  /** The card with the values of the set it is expected to hold, as no hand edit. */
  const restored = useCallback((card: ContentSetTarget): ContentSetTarget => {
    const template = card.templateId
      ? latest.current.templatesById.get(card.templateId)
      : undefined
    if (!template) {
      return card
    }
    return {
      ...card,
      templateData: seedMessengerTarget(
        template,
        expectedSetOf({
          card: card.contentSet,
          row: rowSetFor(
            latest.current.effective.get(card.inboxId),
            card.templateId,
          ),
        }),
      ).templateData,
      // Back to what the set writes: no hand edit left.
      manual: false,
    }
  }, [])

  const restoreCard = useCallback(
    (inboxId: string) => writeCard(inboxId, restored),
    [writeCard, restored],
  )

  const editedInboxIdsOf = useCallback(
    (cards: readonly ContentSetTarget[]) =>
      editedCardInboxIds({
        cards,
        templates: latest.current.templatesById,
        effective: latest.current.effective,
      }),
    [],
  )

  const restoreAllEdited = useCallback(() => {
    const { targets } = currentForm()
    const edited = new Set(editedInboxIdsOf(targets))
    if (edited.size === 0) {
      return
    }
    setValue(
      "targets",
      targets.map((card) => (edited.has(card.inboxId) ? restored(card) : card)),
      { shouldDirty: true, shouldValidate: true },
    )
    bump([...edited])
  }, [currentForm, editedInboxIdsOf, restored, setValue, bump])

  const markManual = useCallback(
    (inboxId: string) => {
      const targets = currentForm().targets
      const index = targets.findIndex((target) => target.inboxId === inboxId)
      if (index >= 0 && targets[index]?.manual !== true) {
        setValue(`targets.${index}.manual`, true)
      }
    },
    [currentForm, setValue],
  )

  return useMemo(
    () => ({
      rows,
      choices,
      candidates,
      pendingCount: pending?.count ?? null,
      selectRow,
      removeRow,
      moveRow,
      confirmPending,
      cancelPending: () => setPending(null),
      pickTemplate,
      pickSet,
      restoreCard,
      restoreAllEdited,
      editedInboxIdsOf,
      markManual,
      rowSetOf,
      seedRuns,
    }),
    [
      rows,
      choices,
      candidates,
      pending?.count,
      selectRow,
      removeRow,
      moveRow,
      confirmPending,
      pickTemplate,
      pickSet,
      restoreCard,
      restoreAllEdited,
      editedInboxIdsOf,
      markManual,
      rowSetOf,
      seedRuns,
    ],
  )
}

/** Gives the cards and the picker of a Messenger template broadcast the one controller. */
export function ContentSetRowsProvider({
  hydratedTargets,
  enabled,
  children,
}: {
  hydratedTargets: BroadcastTargetRequest[] | undefined
  /** Only a Messenger template broadcast uses rows; otherwise the controller stays idle. */
  enabled: boolean
  children: ReactNode
}) {
  const controller = useContentSetRowsController(hydratedTargets, enabled)
  return (
    <ContentSetRowsContext.Provider value={controller}>
      {children}
    </ContentSetRowsContext.Provider>
  )
}
