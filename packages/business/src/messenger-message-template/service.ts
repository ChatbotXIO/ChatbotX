import {
  and,
  type DatabaseClient,
  db,
  eq,
  ilike,
  inArray,
  sql,
} from "@chatbotx.io/database/client"
import {
  type ContentSet,
  type ContentSetCandidate,
  type ContentSetCoverage,
  type ContentSetCoverageFilter,
  type ContentSetRow,
  contentSetKey,
  contentSetRowTemplateKey,
  groupContentSetsByName,
  isEditableMessengerTemplateStatus,
  isSameContentSetName,
  MAX_CONTENT_SET_NAME_LENGTH,
  MAX_CONTENT_SETS,
  type MessengerTemplateStatus,
  messengerTemplateStatusSchema,
} from "@chatbotx.io/database/partials"
import { messengerMessageTemplateRepository } from "@chatbotx.io/database/repositories"
import { messengerMessageTemplateModel } from "@chatbotx.io/database/schema"
import {
  getPaginationWithDefaults,
  likeContains,
} from "@chatbotx.io/database/utils"
import {
  describeMessengerTemplateParameters,
  type MessengerTemplateComponent,
  messengerTemplateSignature,
  type TemplateParameterSpec,
} from "@chatbotx.io/flow-config"
import { createId } from "@chatbotx.io/utils"
import { BaseService } from "../base.service"
import { notFoundException, validationException } from "../errors"

type MessengerMessageTemplateListWhere = {
  workspaceId: string
  inboxId?: string
  integrationMessengerId?: string
  status?: MessengerTemplateStatus
  name?: string
}

/** Meta's message-template shape, as returned by `listMessageTemplates`. */
export type MetaMessengerTemplate = {
  id: string
  name: string
  language: string
  category: string
  status: string
  parameter_format?: string
  components: unknown
}

export type UpdateContentSetResult = {
  /** Templates whose content sets changed. */
  updated: number
  /** Targets that already held exactly this result. */
  unchanged: number
}

/** One Page's copy of a template, as the content sets group lists it. */
export type MessengerTemplateContentSetCopy = {
  templateId: string
  integrationMessengerId: string
  pageName: string
  status: string
  /** The copy's sets, limited to the keys it still has. */
  contentSets: ContentSet[]
  /** True when the copy has exactly the template's fields, so it can share its sets. */
  compatible: boolean
}

/** How many compatible Pages have a set of this name. */
export type MessengerTemplateContentSetCoverage = {
  name: string
  pageCount: number
}

export type MessengerTemplateContentSetsGroup = {
  template: { id: string; name: string; language: string }
  /** The fields to fill, the keys of a set's `params`. */
  parameters: TemplateParameterSpec[]
  copies: MessengerTemplateContentSetCopy[]
  /** The set names found on compatible copies, with their coverage. */
  sets: MessengerTemplateContentSetCoverage[]
}

/** One row of a Page's Content sets list: a template with its group's coverage. */
export type MessengerTemplateContentSetsOverviewRow = {
  templateId: string
  name: string
  language: string
  status: string
  parameterFormat: string
  components: unknown
  parameters: TemplateParameterSpec[]
  /** Pages (this one included) whose copy has exactly this template's fields. */
  pageCount: number
  /** Of those Pages, how many have at least one set. */
  filledCount: number
  /** None, some or all of those Pages have a set; the one coverage rule is in SQL. */
  coverage: ContentSetCoverage
  /** The set names found on those Pages. */
  setNames: string[]
  /** A set of the same name holds different values on different Pages. */
  hasMixedValues: boolean
  /** Another copy with the same name and language has different fields. */
  hasOtherVersions: boolean
}

export type MessengerTemplateContentSetsOverview = {
  rows: MessengerTemplateContentSetsOverviewRow[]
  pageCount: number
  /** Templates per chip over the whole Page (not the search or page). */
  counts: Record<ContentSetCoverageFilter, number>
}

/**
 * Most copies one candidate read accepts: 20 rows times a thousand Pages, far
 * above the Pages of one workspace. More is a 422, never a silent cut.
 */
const MAX_CONTENT_SET_CANDIDATES = 20_000

/** Most Page copies one group read returns; far above the Pages of one workspace. */
const MAX_GROUP_COPIES = 1000

const parameterKeysOf = (components: unknown): string[] =>
  describeMessengerTemplateParameters(
    components as MessengerTemplateComponent[],
  ).map((parameter) => parameter.key)

/**
 * SQL for the upsert's `set`: the stored `contentSets` with each set's params
 * limited to these keys, a set left with no value dropped, and null when no set
 * is left. When the default set is dropped the first remaining set becomes the
 * default. A template that did not change keeps every value.
 */
const keepContentSetsForKeys = (keys: string[]) =>
  sql`(
    SELECT jsonb_agg(
      jsonb_set(
        jsonb_set(live.elem, '{params}', live.kept),
        '{isDefault}',
        to_jsonb(live.was_default OR (NOT live.has_default AND live.place = 1))
      ) ORDER BY live.ord
    )
    FROM (
      SELECT
        pruned.elem,
        pruned.ord,
        pruned.kept,
        coalesce((pruned.elem ->> 'isDefault') = 'true', false) AS was_default,
        bool_or(coalesce((pruned.elem ->> 'isDefault') = 'true', false)) OVER () AS has_default,
        row_number() OVER (ORDER BY pruned.ord) AS place
      FROM (
        SELECT
          sets.elem,
          sets.ord,
          (
            SELECT jsonb_object_agg(param.key, param.value)
            FROM jsonb_each(sets.elem -> 'params') AS param
            WHERE param.key = ANY(ARRAY[${sql.join(
              keys.map((key) => sql`${key}`),
              sql`, `,
            )}]::text[])
          ) AS kept
        FROM jsonb_array_elements(${messengerMessageTemplateModel.contentSets})
          WITH ORDINALITY AS sets(elem, ord)
      ) AS pruned
      WHERE pruned.kept IS NOT NULL
    ) AS live
  )`

const nonBlankParams = (params: Record<string, string>) =>
  Object.fromEntries(Object.entries(params).filter(([, value]) => value.trim()))

/** The ids of `targets`, refusing a template listed twice. Undefined without targets. */
const distinctTargetIds = (
  targets: { templateId: string }[] | undefined,
): string[] | undefined => {
  const ids = targets?.map((target) => target.templateId)
  if (ids && new Set(ids).size !== ids.length) {
    throw validationException(
      "targets",
      "A template is listed twice in targets",
    )
  }
  return ids
}

/** The sets as a canonical string, so equal sets compare equal whatever their key order. */
const canonicalSets = (sets: ContentSet[] | null): string =>
  JSON.stringify(
    [...(sets ?? [])]
      .sort((left, right) =>
        contentSetKey(left.name) < contentSetKey(right.name) ? -1 : 1,
      )
      .map((set) => [
        set.name,
        set.isDefault,
        Object.entries(set.params).sort(([a], [b]) => (a < b ? -1 : 1)),
      ]),
  )

const unknownKeysOf = (
  params: Record<string, string>,
  components: unknown,
): string[] => {
  const validKeys = new Set(parameterKeysOf(components))
  return Object.keys(params).filter((key) => !validKeys.has(key))
}

/** A set name as stored (trimmed, NFC), or a 422 when it is empty or too long. */
const validSetName = (raw: string): string => {
  const name = raw.trim().normalize("NFC")
  if (name.length === 0 || name.length > MAX_CONTENT_SET_NAME_LENGTH) {
    throw validationException(
      "name",
      `A set name has 1 to ${MAX_CONTENT_SET_NAME_LENGTH} characters`,
    )
  }
  return name
}

/** A 422 unless these values hold something and use only the template's keys. */
const assertUsableSetParams = (
  params: Record<string, string>,
  components: unknown,
  field: string,
): void => {
  if (Object.keys(params).length === 0) {
    throw validationException(
      field,
      "A set needs at least one value on every Page; delete the set to clear it",
    )
  }
  const unknownKeys = unknownKeysOf(params, components)
  if (unknownKeys.length > 0) {
    throw validationException(
      field,
      `Unknown keys: ${unknownKeys.join(", ")}. Valid keys: ${parameterKeysOf(components).join(", ") || "none"}`,
    )
  }
}

/** Whether the copies' sets of this name hold more than one value on any field; a blank field counts as none. */
const hasMixedValues = (sets: ContentSet[]): boolean =>
  [...new Set(sets.flatMap((set) => Object.keys(set.params)))].some(
    (key) =>
      new Set(sets.map((set) => set.params[key]).filter((v) => v?.trim()))
        .size > 1,
  )

/**
 * The set names of a group (one per name as compared, first spelling, in copy
 * order) and whether any name holds different values across its Pages.
 * `groupSets` is the distinct sets of the group, so each stands for one Page's
 * copy of its name.
 */
const summarizeGroupSets = (
  groupSets: ContentSet[],
): Pick<
  MessengerTemplateContentSetsOverviewRow,
  "setNames" | "hasMixedValues"
> => {
  const groups = groupContentSetsByName(groupSets)
  return {
    setNames: groups.map((group) => group.name),
    hasMixedValues: groups.some((group) => hasMixedValues(group.sets)),
  }
}

class MessengerMessageTemplateService extends BaseService {
  private async resolveIntegrationMessengerId({
    tx,
    where,
  }: {
    tx: DatabaseClient
    where: MessengerMessageTemplateListWhere
  }) {
    let resolvedIntegrationMessengerId = where.integrationMessengerId

    if (!resolvedIntegrationMessengerId && where.inboxId) {
      const integration = await tx.query.integrationMessengerModel.findFirst({
        where: {
          workspaceId: where.workspaceId,
          inboxId: where.inboxId,
        },
        columns: { id: true },
      })
      resolvedIntegrationMessengerId = integration?.id
    }

    return resolvedIntegrationMessengerId
  }

  async list(props: {
    tx?: DatabaseClient
    where: MessengerMessageTemplateListWhere
  }) {
    const { tx = db, where } = props

    // Resolve integrationMessengerId from inboxId when only inboxId is given.
    // Relying on nested relational filtering for inboxId is fragile and ORM-
    // version-sensitive because messengerMessageTemplateModel has no direct
    // inboxId column.
    const resolvedIntegrationMessengerId =
      await this.resolveIntegrationMessengerId({ tx, where })
    // An inbox that is not a Messenger Page of the workspace matches nothing
    // (not "every template").
    if (where.inboxId && !resolvedIntegrationMessengerId) {
      return []
    }

    const templates = await tx.query.messengerMessageTemplateModel.findMany({
      where: {
        status: where.status,
        integrationMessengerId: resolvedIntegrationMessengerId,
        integrationMessenger: {
          workspaceId: where.workspaceId,
        },
      },
      with: {
        integrationMessenger: {
          // The list reaches client components: never load the credentials.
          columns: { auth: false, capiAccessToken: false },
        },
      },
      orderBy: { id: "desc" },
    })
    return templates
  }

  /**
   * The copies a broadcast can send for these rows, in one bounded query: the
   * workspace's templates whose name and language match a row, on its connected
   * Messenger Pages (the Pages the broadcast Page list offers), in the status a
   * broadcast sends (approved). A Page, its template, name, language and sets; the
   * caller resolves the rows over them with `effectiveRowByPage`.
   */
  async listContentSetCandidates(props: {
    workspaceId: string
    rows: readonly ContentSetRow[]
  }): Promise<ContentSetCandidate[]> {
    const templates = new Map(
      props.rows.map((row) => [
        contentSetRowTemplateKey(row),
        { name: row.templateName, language: row.language },
      ]),
    )
    const copies =
      await messengerMessageTemplateRepository.listOnConnectedPages({
        workspaceId: props.workspaceId,
        templates: [...templates.values()],
        status: messengerTemplateStatusSchema.enum.APPROVED,
        limit: MAX_CONTENT_SET_CANDIDATES + 1,
      })
    if (copies.length > MAX_CONTENT_SET_CANDIDATES) {
      throw validationException(
        "contentSets",
        "These rows match too many Pages; narrow them or send targets",
      )
    }
    return copies
  }

  /** Labels (`name (language)`) for templates of the workspace by id; an id that is gone is absent. */
  async listLabelsByIds(props: {
    workspaceId: string
    ids: string[]
  }): Promise<{ id: string; name: string }[]> {
    if (props.ids.length === 0) {
      return []
    }
    const rows = await db.query.messengerMessageTemplateModel.findMany({
      where: {
        id: { in: props.ids },
        integrationMessenger: { workspaceId: props.workspaceId },
      },
      columns: { id: true, name: true, language: true },
    })
    return rows.map((row) => ({
      id: row.id,
      name: `${row.name} (${row.language})`,
    }))
  }

  /** Templates of the workspace by id in one query, as stored; an id that is gone is absent. */
  async listByIdsForWorkspace(props: { workspaceId: string; ids: string[] }) {
    if (props.ids.length === 0) {
      return []
    }
    const templates = await db.query.messengerMessageTemplateModel.findMany({
      where: {
        id: { in: props.ids },
        integrationMessenger: { workspaceId: props.workspaceId },
      },
    })
    return templates
  }

  async listPaginated(props: {
    tx?: DatabaseClient
    where: MessengerMessageTemplateListWhere
    page?: number
    perPage?: number
  }) {
    const { tx = db, where } = props
    const resolvedIntegrationMessengerId =
      await this.resolveIntegrationMessengerId({ tx, where })
    if (where.inboxId && !resolvedIntegrationMessengerId) {
      return { data: [], pageCount: 1 }
    }
    const queryWhere = {
      name: where.name ? { ilike: likeContains(where.name) } : undefined,
      status: where.status,
      integrationMessengerId: resolvedIntegrationMessengerId,
      integrationMessenger: {
        workspaceId: where.workspaceId,
      },
    }
    const pagination = getPaginationWithDefaults({
      page: props.page,
      perPage: props.perPage,
    })

    const [data, total] = await Promise.all([
      tx.query.messengerMessageTemplateModel.findMany({
        where: queryWhere,
        with: {
          integrationMessenger: {
            // The list reaches client components: never load the credentials.
            columns: { auth: false, capiAccessToken: false },
          },
        },
        orderBy: { id: "desc" },
        limit: pagination.limit,
        offset: pagination.offset,
      }),
      tx.$count(
        messengerMessageTemplateModel,
        and(
          where.name
            ? ilike(
                messengerMessageTemplateModel.name,
                likeContains(where.name),
              )
            : undefined,
          where.status
            ? eq(messengerMessageTemplateModel.status, where.status)
            : undefined,
          resolvedIntegrationMessengerId
            ? eq(
                messengerMessageTemplateModel.integrationMessengerId,
                resolvedIntegrationMessengerId,
              )
            : undefined,
        ),
      ),
    ])

    return {
      data,
      pageCount: Math.max(1, Math.ceil(total / pagination.limit)),
    }
  }

  /** One template of the workspace, with its Page, or undefined. */
  async findByIdForWorkspace(props: { id: string; workspaceId: string }) {
    return await db.query.messengerMessageTemplateModel.findFirst({
      where: {
        id: props.id,
        integrationMessenger: { workspaceId: props.workspaceId },
      },
      with: { integrationMessenger: true },
    })
  }

  /**
   * The workspace's template (with its Page) that Meta lets us edit: 404 when it
   * is not the workspace's, 422 when its status (e.g. PENDING, under review)
   * does not allow editing. Name, language and category never change.
   */
  async findEditableForWorkspace(props: { id: string; workspaceId: string }) {
    const template = await this.findByIdForWorkspace(props)
    if (!template) {
      throw notFoundException("Template not found")
    }
    if (!isEditableMessengerTemplateStatus(template.status)) {
      throw validationException(
        "status",
        `A template that is ${template.status} cannot be edited: only APPROVED, REJECTED or PAUSED templates can`,
      )
    }
    return template
  }

  /** Marks one of the workspace's templates PENDING (Meta has it under review); false when it is not the workspace's. */
  async markPending(props: {
    id: string
    workspaceId: string
  }): Promise<boolean> {
    return await messengerMessageTemplateRepository.setStatusInWorkspace({
      ...props,
      status: "PENDING",
    })
  }

  /** Local id of the mirrored copy of a Meta template, or null when absent. */
  async findIdBySourceId(props: {
    integrationMessengerId: string
    sourceId: string
  }): Promise<string | null> {
    const template = await db.query.messengerMessageTemplateModel.findFirst({
      where: {
        integrationMessengerId: props.integrationMessengerId,
        sourceId: props.sourceId,
      },
      columns: { id: true },
    })
    return template?.id ?? null
  }

  async findByIdForIntegration(props: {
    id: string
    integrationMessengerId: string
    workspaceId: string
  }) {
    return await db.query.messengerMessageTemplateModel.findFirst({
      where: {
        id: props.id,
        integrationMessengerId: props.integrationMessengerId,
        integrationMessenger: { workspaceId: props.workspaceId },
      },
    })
  }

  /**
   * Locks the targets (and the anchor) in id order and checks they are all in
   * the anchor's group: the same workspace, name, language and exact fields.
   * Nothing is written by the caller unless this returns. Without
   * `targetIds` only the anchor is a target; when sent they are the
   * complete set.
   */
  private async lockGroupTargets(props: {
    workspaceId: string
    id: string
    targetIds?: string[]
    tx: DatabaseClient
  }) {
    const targetIds = props.targetIds ?? [props.id]
    const locked =
      await messengerMessageTemplateRepository.lockByIdsInWorkspace(
        {
          workspaceId: props.workspaceId,
          ids: [...new Set([props.id, ...targetIds])],
        },
        props.tx,
      )
    const byId = new Map(locked.map((row) => [row.id, row]))
    const anchor = byId.get(props.id)
    if (!anchor) {
      throw notFoundException("Template not found")
    }
    const signature = messengerTemplateSignature(anchor)
    const outsideGroup = targetIds.filter((id) => {
      const target = byId.get(id)
      return (
        !target ||
        target.name !== anchor.name ||
        target.language !== anchor.language ||
        messengerTemplateSignature(target) !== signature
      )
    })
    if (outsideGroup.length > 0) {
      throw validationException(
        "targets",
        `Not templates of this workspace with the same name, language and fields: ${outsideGroup.join(", ")}`,
      )
    }
    return {
      anchor,
      targets: targetIds.map((id) => byId.get(id)).filter((row) => !!row),
    }
  }

  /**
   * Writes each target's new sets: targets whose result is identical are left
   * alone, and targets that end with the same sets share one statement.
   */
  private async writeContentSets(
    results: {
      id: string
      before: ContentSet[] | null
      after: ContentSet[] | null
    }[],
    tx: DatabaseClient,
  ): Promise<UpdateContentSetResult> {
    const changed = results.filter(
      (result) => canonicalSets(result.before) !== canonicalSets(result.after),
    )
    const bySets = new Map<
      string,
      { sets: ContentSet[] | null; ids: string[] }
    >()
    for (const result of changed) {
      const key = canonicalSets(result.after)
      const entry = bySets.get(key) ?? { sets: result.after, ids: [] }
      entry.ids.push(result.id)
      bySets.set(key, entry)
    }
    for (const entry of bySets.values()) {
      await messengerMessageTemplateRepository.setContentSets(
        { ids: entry.ids, contentSets: entry.sets },
        tx,
      )
    }
    return {
      updated: changed.length,
      unchanged: results.length - changed.length,
    }
  }

  /**
   * Adds or replaces the content set `name` on the template `id` or, with
   * `targets`, on exactly those templates (same name, language and fields; all
   * or nothing, in one transaction, rows locked in id order). A target gets the
   * shared `params` unless it carries its own `params` (a Page with its own
   * content for this set). Keys of every `params` must be the template's
   * `parameters` keys (422 listing them), blank values are dropped and each
   * target needs at least one value. `renameFrom` renames the set of that name instead
   * of adding one; `isDefault` makes it the template's only default. The only
   * set of a template is always its default. Sets are matched by name without
   * regard to case, at most 20 per template.
   */
  async upsertContentSet(props: {
    workspaceId: string
    id: string
    name: string
    /** The shared values, for every target without its own `params`. */
    params: Record<string, string>
    isDefault?: boolean
    renameFrom?: string
    targets?: { templateId: string; params?: Record<string, string> }[]
  }): Promise<UpdateContentSetResult> {
    const name = validSetName(props.name)
    const targetIds = distinctTargetIds(props.targets)
    const shared = nonBlankParams(props.params)
    const ownParams = new Map<string, Record<string, string>>()
    for (const target of props.targets ?? []) {
      if (target.params) {
        ownParams.set(target.templateId, nonBlankParams(target.params))
      }
    }
    return await db.transaction(async (tx) => {
      const { anchor, targets } = await this.lockGroupTargets({
        workspaceId: props.workspaceId,
        id: props.id,
        targetIds,
        tx,
      })
      const paramsOf = (target: { id: string }) =>
        ownParams.get(target.id) ?? shared
      ;(props.targets ?? []).forEach((target, index) => {
        const own = ownParams.get(target.templateId)
        if (own) {
          assertUsableSetParams(
            own,
            anchor.components,
            `targets.${index}.params`,
          )
        }
      })
      if (targets.some((target) => !ownParams.has(target.id))) {
        assertUsableSetParams(shared, anchor.components, "params")
      }
      const results = targets.map((target) => ({
        id: target.id,
        pageName: target.pageName,
        before: target.contentSets,
        after: this.withSet({
          sets: target.contentSets ?? [],
          name,
          params: paramsOf(target),
          isDefault: props.isDefault,
          renameFrom: props.renameFrom,
          pageName: target.pageName,
        }),
      }))
      // Unsetting the default of a template that has other sets would leave it
      // with none, the state deleting the default is refused for.
      const withoutDefault = results.filter(
        (result) =>
          result.before?.some((set) => set.isDefault) &&
          (result.after?.length ?? 0) > 1 &&
          !result.after?.some((set) => set.isDefault),
      )
      if (withoutDefault.length > 0) {
        throw validationException(
          "isDefault",
          `"${name}" is the default set on ${withoutDefault.map((result) => result.pageName).join(", ")} and other sets exist there: make another set the default instead`,
        )
      }
      return await this.writeContentSets(results, tx)
    })
  }

  /**
   * Gives a template (a fresh clone) the whole collection of sets in one
   * transaction: it is checked once against the template's own fields (at most
   * 20 sets, distinct names, known keys, a value in each) and written in one
   * statement, so either every set is copied or none is. The set flagged as
   * the default (else the first) is the only default.
   */
  async copyContentSets(props: {
    workspaceId: string
    id: string
    sets: ContentSet[]
  }): Promise<UpdateContentSetResult> {
    if (props.sets.length > MAX_CONTENT_SETS) {
      throw validationException(
        "sets",
        `A template keeps at most ${MAX_CONTENT_SETS} content sets`,
      )
    }
    const defaultIndex = Math.max(
      0,
      props.sets.findIndex((set) => set.isDefault),
    )
    return await db.transaction(async (tx) => {
      const { anchor } = await this.lockGroupTargets({
        workspaceId: props.workspaceId,
        id: props.id,
        tx,
      })
      const names = new Set<string>()
      const copied = props.sets.map((set, index): ContentSet => {
        const name = validSetName(set.name)
        const params = nonBlankParams(set.params)
        assertUsableSetParams(params, anchor.components, "sets")
        if (names.has(contentSetKey(name))) {
          throw validationException(
            "sets",
            `A set named "${name}" is listed twice`,
          )
        }
        names.add(contentSetKey(name))
        return { name, isDefault: index === defaultIndex, params }
      })
      return await this.writeContentSets(
        [
          {
            id: anchor.id,
            before: anchor.contentSets,
            after: copied.length > 0 ? copied : null,
          },
        ],
        tx,
      )
    })
  }

  /** The sets with `name` added or replaced (see `upsertContentSet`), or a 422. */
  private withSet(props: {
    sets: ContentSet[]
    name: string
    params: Record<string, string>
    isDefault: boolean | undefined
    renameFrom: string | undefined
    pageName: string
  }): ContentSet[] {
    const { sets, name } = props
    if (
      props.renameFrom &&
      !sets.some((set) =>
        isSameContentSetName(set.name, props.renameFrom ?? ""),
      )
    ) {
      throw validationException(
        "renameFrom",
        `There is no set named "${props.renameFrom}" to rename on ${props.pageName}`,
      )
    }
    const replacing = sets.find((set) =>
      isSameContentSetName(set.name, props.renameFrom ?? name),
    )
    const clash = sets.find(
      (set) => set !== replacing && isSameContentSetName(set.name, name),
    )
    if (clash) {
      throw validationException(
        "name",
        `A set named "${clash.name}" already exists on ${props.pageName}`,
      )
    }
    // A sole set is always the default, whatever was asked: a template with
    // sets has exactly one, and one without it gets no values on a broadcast.
    const isSoleSet = sets.every((set) => set === replacing)
    const isDefault =
      isSoleSet ||
      (props.isDefault ??
        replacing?.isDefault ??
        !sets.some((set) => set.isDefault))
    const next: ContentSet = { name, isDefault, params: props.params }
    // Only one default: making this one the default clears the others.
    const clearedDefault = (set: ContentSet): ContentSet =>
      isDefault ? { ...set, isDefault: false } : set
    // A replaced set keeps its place; a new one goes last.
    const result = replacing
      ? sets.map((set) => (set === replacing ? next : clearedDefault(set)))
      : [...sets.map(clearedDefault), next]
    if (result.length > MAX_CONTENT_SETS) {
      throw validationException(
        "name",
        `A template keeps at most ${MAX_CONTENT_SETS} content sets (${props.pageName} has ${sets.length})`,
      )
    }
    return result
  }

  /**
   * Deletes the content set `name` from the template `id` or, with
   * `targets`, from exactly those templates (same rules as
   * `upsertContentSet`). A target without that set is `unchanged`. The default
   * set cannot be deleted while other sets exist on a target (422 listing those
   * Pages, nothing written); deleting the last remaining set is allowed.
   */
  async deleteContentSet(props: {
    workspaceId: string
    id: string
    name: string
    targets?: { templateId: string }[]
  }): Promise<UpdateContentSetResult> {
    return await db.transaction(async (tx) => {
      const { targets } = await this.lockGroupTargets({
        workspaceId: props.workspaceId,
        id: props.id,
        targetIds: distinctTargetIds(props.targets),
        tx,
      })
      const results = targets.map((target) => {
        const before = target.contentSets ?? []
        const remaining = before.filter(
          (set) => !isSameContentSetName(set.name, props.name),
        )
        return {
          id: target.id,
          pageName: target.pageName,
          isDefaultWithOthers:
            remaining.length > 0 &&
            before.some(
              (set) =>
                set.isDefault && isSameContentSetName(set.name, props.name),
            ),
          before: target.contentSets,
          after: remaining.length > 0 ? remaining : null,
        }
      })
      const blocked = results.filter((result) => result.isDefaultWithOthers)
      if (blocked.length > 0) {
        throw validationException(
          "name",
          `"${props.name}" is the default set on ${blocked.map((result) => result.pageName).join(", ")} and other sets exist there: make another set the default first, or delete the other sets`,
        )
      }
      return await this.writeContentSets(results, tx)
    })
  }

  /**
   * The Content sets list of a Page. The Page's templates are filtered (chip,
   * search), counted and paginated in SQL, with each group's coverage grouped by
   * `parameterSignature`, so the counts are exact however many templates and
   * Pages there are. The visible rows' set names and mixed-values flag come
   * from the same query, so nothing is capped or read per row.
   */
  async listContentSetsOverview(props: {
    workspaceId: string
    integrationMessengerId: string
    search?: string
    filter?: ContentSetCoverageFilter
    page?: number
    perPage?: number
  }): Promise<MessengerTemplateContentSetsOverview> {
    const perPage = Math.min(Math.max(props.perPage ?? 10, 1), 50)
    const page = Math.max(props.page ?? 1, 1)
    const search = props.search?.trim()
    const { rows, matching, counts } =
      await messengerMessageTemplateRepository.listOverview({
        workspaceId: props.workspaceId,
        integrationMessengerId: props.integrationMessengerId,
        filter: props.filter ?? "all",
        searchPattern: search ? likeContains(search) : undefined,
        limit: perPage,
        offset: (page - 1) * perPage,
      })
    return {
      rows: rows.map(
        (row): MessengerTemplateContentSetsOverviewRow => ({
          templateId: row.id,
          name: row.name,
          language: row.language,
          status: row.status,
          parameterFormat: row.parameterFormat,
          components: row.components,
          parameters: describeMessengerTemplateParameters(
            row.components as MessengerTemplateComponent[],
          ),
          pageCount: row.pages,
          filledCount: row.filled,
          coverage: row.coverage,
          ...summarizeGroupSets(row.groupSets),
          hasOtherVersions: row.otherVersions,
        }),
      ),
      pageCount: Math.max(1, Math.ceil(matching / perPage)),
      counts,
    }
  }

  /**
   * The Pages' copies of a template (same name and language), in one query,
   * with each copy's sets and whether it can share them. A copy of another
   * language is a different template and is not listed; a copy of the same
   * language with other fields is listed as not compatible.
   */
  async listContentSetsGroup(props: {
    workspaceId: string
    id: string
  }): Promise<MessengerTemplateContentSetsGroup> {
    const rows = await messengerMessageTemplateRepository.listGroupOfTemplate({
      workspaceId: props.workspaceId,
      id: props.id,
      limit: MAX_GROUP_COPIES,
    })
    const anchor = rows.find((row) => row.id === props.id)
    if (!anchor) {
      throw notFoundException("Template not found")
    }
    const signature = messengerTemplateSignature(anchor)
    const copies = rows.map((row): MessengerTemplateContentSetCopy => {
      const compatible = messengerTemplateSignature(row) === signature
      return {
        templateId: row.id,
        integrationMessengerId: row.integrationMessengerId,
        pageName: row.pageName,
        status: row.status,
        contentSets: row.contentSets ?? [],
        compatible,
      }
    })
    const sets = groupContentSetsByName(
      copies
        .filter((copy) => copy.compatible)
        .flatMap((copy) => copy.contentSets),
    ).map(
      (group): MessengerTemplateContentSetCoverage => ({
        name: group.name,
        pageCount: group.sets.length,
      }),
    )
    return {
      template: { id: anchor.id, name: anchor.name, language: anchor.language },
      parameters: describeMessengerTemplateParameters(
        anchor.components as MessengerTemplateComponent[],
      ),
      copies,
      sets,
    }
  }

  /** Approved-only template lookup for outbound template sends, scoped by workspace through the integration relation. */
  findApprovedByIdForIntegration(props: {
    id: string
    integrationMessengerId: string
    workspaceId: string
  }) {
    return db.query.messengerMessageTemplateModel.findFirst({
      where: {
        id: props.id,
        integrationMessengerId: props.integrationMessengerId,
        integrationMessenger: { workspaceId: props.workspaceId },
        status: "APPROVED",
      },
    })
  }

  async delete(props: {
    id: string
    integrationMessengerId: string
  }): Promise<void> {
    await db
      .delete(messengerMessageTemplateModel)
      .where(
        and(
          eq(messengerMessageTemplateModel.id, props.id),
          eq(
            messengerMessageTemplateModel.integrationMessengerId,
            props.integrationMessengerId,
          ),
        ),
      )
  }

  /**
   * Merges Meta's current template list into the local table for one
   * integration: an exact-match query (`templateId`/`templateName`/
   * `templateLanguage` all set) is a partial sync — only those templates are
   * upserted, existing rows outside the filter are left alone. A full sync
   * (no filter) also deletes local rows Meta no longer reports.
   */
  async syncFromMeta(props: {
    integrationMessengerId: string
    templates: MetaMessengerTemplate[]
    isPartialSync: boolean
  }): Promise<void> {
    await db.transaction(async (tx) => {
      if (!props.isPartialSync) {
        const existingTemplates = await tx
          .select({
            id: messengerMessageTemplateModel.id,
            sourceId: messengerMessageTemplateModel.sourceId,
          })
          .from(messengerMessageTemplateModel)
          .where(
            eq(
              messengerMessageTemplateModel.integrationMessengerId,
              props.integrationMessengerId,
            ),
          )

        const incomingSourceIds = new Set(props.templates.map((t) => t.id))
        const templatesToDelete = existingTemplates.filter(
          (t) => !incomingSourceIds.has(t.sourceId),
        )

        if (templatesToDelete.length > 0) {
          await tx.delete(messengerMessageTemplateModel).where(
            inArray(
              messengerMessageTemplateModel.id,
              templatesToDelete.map((t) => t.id),
            ),
          )
        }
      }

      for (const template of props.templates) {
        const parameterFormat = template.parameter_format ?? "POSITIONAL"
        const parameterSignature = messengerTemplateSignature({
          parameterFormat,
          components: template.components,
        })
        await tx
          .insert(messengerMessageTemplateModel)
          .values([
            {
              id: createId(),
              name: template.name,
              integrationMessengerId: props.integrationMessengerId,
              language: template.language,
              category: template.category,
              status: template.status,
              parameterFormat,
              sourceId: template.id,
              components: template.components,
              parameterSignature,
            },
          ])
          .onConflictDoUpdate({
            target: [
              messengerMessageTemplateModel.integrationMessengerId,
              messengerMessageTemplateModel.sourceId,
            ],
            set: {
              name: template.name,
              language: template.language,
              category: template.category,
              status: template.status,
              parameterFormat,
              components: template.components,
              parameterSignature,
              // Meta changed the template: keep the saved values only for the
              // fields it still has, in the same statement.
              contentSets: keepContentSetsForKeys(
                parameterKeysOf(template.components),
              ),
            },
          })
      }
    })
  }
}

export const messengerMessageTemplateService =
  new MessengerMessageTemplateService()
