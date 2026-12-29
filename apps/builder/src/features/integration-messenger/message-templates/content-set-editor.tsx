"use client"

import {
  isSameContentSetName,
  MAX_CONTENT_SET_NAME_LENGTH,
  messengerParameterFormatOf,
} from "@chatbotx.io/database/partials"
import {
  applyMessengerTemplateParameterValues,
  flattenMessengerTemplateParams,
  type MessengerTemplateComponent,
  type MessengerTemplateParams,
} from "@chatbotx.io/flow-config"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { useQueryClient } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useEffect, useId, useState } from "react"
import { useForm, useWatch } from "react-hook-form"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { upsertMessengerTemplateContentSetAction } from "./actions/content-sets"
import { MessengerTemplateParamsForm } from "./components/template-params-form"
import { MessengerTemplatePreview } from "./components/template-preview"
import { ContentSetDeleteDialog } from "./content-set-delete-dialog"
import {
  type ContentSetScope,
  ContentSetsPageList,
} from "./content-sets-page-list"
import {
  type ContentSetCopy,
  type ContentSetPageMode,
  type ContentSetValues,
  compatibleCopies,
  holdsOtherThanStart,
  isDefaultLocked,
  isNameTaken,
  sameValues,
  setNamed,
} from "./lib/content-sets"
import type {
  MessengerTemplateContentSetsGroupResponse,
  MessengerTemplateContentSetsOverviewRowResource,
} from "./schema/query"

type ContentSetRow = MessengerTemplateContentSetsOverviewRowResource

type ContentSetEditorProps = {
  workspaceId: string
  row: ContentSetRow
  group: MessengerTemplateContentSetsGroupResponse
  /** The set being edited, or null for a new one. */
  setName: string | null
  onDirtyChange: (dirty: boolean) => void
  /** Called with the name as it is typed, so the set list can show it. */
  onNameChange: (name: string) => void
  /** Called with the saved name once the set is saved or after it is deleted (null). */
  onChanged: (savedName: string | null) => void
  onClose: () => void
}

type SetFormValues = {
  name: string
  isDefault: boolean
  params: MessengerTemplateParams
  /** The own params of Pages with their own content, by `pageKey`. */
  pages: Record<string, MessengerTemplateParams>
}

/** A form-path segment for a Page: a bare number would be read as an array index. */
const pageKey = (templateId: string): string => `p${templateId}`

const formParams = (
  row: ContentSetRow,
  values: ContentSetValues,
): MessengerTemplateParams =>
  applyMessengerTemplateParameterValues(
    row.components as MessengerTemplateComponent[],
    messengerParameterFormatOf(row.parameterFormat),
    values,
  ).params

/** The editor of one set: its name, default flag, values, preview, and the Pages it applies to. */
export function ContentSetEditor({
  workspaceId,
  row,
  group,
  setName,
  onDirtyChange,
  onNameChange,
  onChanged,
  onClose,
}: ContentSetEditorProps) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const nameId = useId()
  const defaultId = useId()
  const anchorId = row.templateId
  const keys = group.parameters.map((field) => field.key)
  const usable = compatibleCopies(group.copies, anchorId)
  const incompatible = group.copies.filter((copy) => !copy.compatible)
  const anchor = usable.find((copy) => copy.templateId === anchorId)
  const anchorSet = setName && anchor ? setNamed(anchor, setName) : undefined
  const isFirstSet = group.sets.length === 0
  // What the editor opened with, captured once: "changed" is judged against
  // this, never against the form's own defaults (a reset would move those).
  const [start] = useState(() => {
    // The shared fields start from this Page's own set, else its default set.
    const initialValues: ContentSetValues =
      anchorSet?.params ??
      anchor?.contentSets.find((set) => set.isDefault)?.params ??
      {}
    // An existing set that other Pages hold opens on all of them, so saving
    // without touching "Apply to" cannot leave the Pages apart.
    const holders =
      setName === null
        ? []
        : usable.filter(
            (copy) =>
              copy.templateId === anchorId ||
              setNamed(copy, setName) !== undefined,
          )
    const shared = holders.some((copy) => copy.templateId !== anchorId)
    return {
      scope: shared ? ("many" as const) : ("one" as const),
      selected: new Set(
        shared ? holders.map((copy) => copy.templateId) : [anchorId],
      ),
      name:
        setName ??
        (isFirstSet
          ? t("messenger.messageTemplate.contentSets.defaultSetName")
          : ""),
      isDefault: anchorSet?.isDefault ?? (setName === null && isFirstSet),
      values: initialValues,
    }
  })
  const form = useForm<SetFormValues>({
    defaultValues: {
      name: start.name,
      isDefault: start.isDefault,
      params: formParams(row, start.values),
      pages: {},
    },
  })
  const [scope, setScope] = useState<ContentSetScope>(start.scope)
  const [selected, setSelected] = useState<Set<string>>(start.selected)
  // The user's own choice per Page; a Page without one follows what it holds.
  const [modes, setModes] = useState<Record<string, ContentSetPageMode>>({})
  const [openId, setOpenId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)

  const name = useWatch({ control: form.control, name: "name" })
  const isDefault = useWatch({ control: form.control, name: "isDefault" })
  const params = useWatch({ control: form.control, name: "params" })
  const pages = useWatch({ control: form.control, name: "pages" })
  const values = flattenMessengerTemplateParams(
    row.components as MessengerTemplateComponent[],
    params ?? {},
  )
  const trimmedName = name.trim()
  // Renaming applies only where the set exists: other Pages cannot take part.
  const renaming =
    setName !== null && !isSameContentSetName(setName, trimmedName)
  const selectedCopies = usable.filter(
    (copy) =>
      selected.has(copy.templateId) && (!renaming || setNamed(copy, setName)),
  )
  const touchedDefault = isDefault !== start.isDefault
  // A default that is the default of a selected Page with other sets cannot be unset.
  const defaultLocked =
    setName !== null && isDefaultLocked(selectedCopies, setName)

  // Dirty means the user changed something, compared as values rather than with
  // the form's own dirty flag: the value editors re-emit their text (and the
  // params form adds a `type`) without any edit, which would flag it falsely.
  const baseline = flattenMessengerTemplateParams(
    row.components as MessengerTemplateComponent[],
    formParams(row, start.values),
  )
  // The name the other Pages hold this set under: the old one while renaming.
  const lookupName = renaming ? setName : trimmedName
  // The mode a Page has when the editor opens: its own while it holds other values.
  const startingModeOf = (copy: ContentSetCopy): ContentSetPageMode =>
    copy.templateId !== anchorId &&
    holdsOtherThanStart({ copy, name: lookupName, start: start.values })
      ? "custom"
      : "shared"
  const components = row.components as MessengerTemplateComponent[]
  const heldBy = (copy: ContentSetCopy) => setNamed(copy, lookupName)?.params
  // Once opened the form holds a Page's own values (they survive collapsing);
  // before that it is what the Page holds.
  const ownValuesOf = (copy: ContentSetCopy): ContentSetValues => {
    const entry = pages?.[pageKey(copy.templateId)]
    return entry
      ? flattenMessengerTemplateParams(components, entry)
      : (heldBy(copy) ?? values)
  }
  // A Page's own values start as it holds them, else as the shared ones.
  const ownEdited = (copy: ContentSetCopy): boolean =>
    pages?.[pageKey(copy.templateId)] !== undefined &&
    !sameValues(ownValuesOf(copy), heldBy(copy) ?? start.values)
  const dirty =
    trimmedName !== start.name.trim() ||
    touchedDefault ||
    !sameValues(values, baseline) ||
    usable.some((copy) => {
      const mode = modes[copy.templateId]
      return (
        (mode !== undefined && mode !== startingModeOf(copy)) || ownEdited(copy)
      )
    })
  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])
  useEffect(() => {
    onNameChange(trimmedName)
  }, [trimmedName, onNameChange])

  const nameTaken = isNameTaken(anchor?.contentSets ?? [], trimmedName, setName)
  const hasValues = Object.keys(values).length > 0

  // A Page that holds other values than the shared ones the editor opened with
  // starts with its own content, so a save never overwrites it silently.
  const isCustom = (copy: ContentSetCopy): boolean =>
    copy.templateId !== anchorId &&
    (modes[copy.templateId] ?? startingModeOf(copy)) === "custom"
  const seedOwn = (copy: ContentSetCopy) => {
    if (!pages?.[pageKey(copy.templateId)]) {
      form.setValue(
        `pages.${pageKey(copy.templateId)}`,
        formParams(row, ownValuesOf(copy)),
      )
    }
  }
  const editOwn = (copy: ContentSetCopy) => {
    const id = copy.templateId
    if (isCustom(copy) && openId === id) {
      setOpenId(null)
      return
    }
    seedOwn(copy)
    setModes((current) => ({ ...current, [id]: "custom" }))
    setOpenId(id)
  }
  const useShared = (copy: ContentSetCopy) => {
    form.setValue(
      "pages",
      Object.fromEntries(
        Object.entries(form.getValues("pages")).filter(
          ([key]) => key !== pageKey(copy.templateId),
        ),
      ),
    )
    setModes((current) => ({ ...current, [copy.templateId]: "shared" }))
    setOpenId((current) => (current === copy.templateId ? null : current))
  }
  const useSharedAll = () => {
    form.setValue("pages", {})
    setModes(
      Object.fromEntries(
        usable
          .filter((copy) => copy.templateId !== anchorId)
          .map((copy) => [copy.templateId, "shared" as const]),
      ),
    )
    setOpenId(null)
  }
  const customValues = new Map(
    usable
      .filter(isCustom)
      .map((copy) => [copy.templateId, ownValuesOf(copy)] as const),
  )
  const customSelected = selectedCopies.filter((copy) =>
    customValues.has(copy.templateId),
  )
  const emptyCustomCount = customSelected.filter(
    (copy) => Object.keys(ownValuesOf(copy)).length === 0,
  ).length

  const changeScope = (next: ContentSetScope) => {
    setScope(next)
    setSelected(
      new Set(
        next === "many" ? usable.map((copy) => copy.templateId) : [anchorId],
      ),
    )
  }

  const { execute, isPending } = useAction(
    upsertMessengerTemplateContentSetAction.bind(null, workspaceId, anchorId),
    {
      async onSuccess({ data }) {
        toast.success(
          t("messenger.messageTemplate.contentSets.saved", {
            count: data?.updated ?? 0,
            total: selectedCopies.length,
          }),
        )
        // The editor restarts from the saved values, so read them first.
        await queryClient.invalidateQueries({
          queryKey: orpc.messengerMessageTemplateAPIs.key(),
        })
        onChanged(trimmedName)
      },
      onError({ error }) {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  const save = () =>
    execute({
      name: trimmedName,
      params: values,
      // Only a change the user made: otherwise the Pages keep their own default.
      isDefault: touchedDefault ? isDefault : undefined,
      renameFrom: renaming ? setName : undefined,
      targets: selectedCopies.map((copy) =>
        customValues.has(copy.templateId)
          ? { templateId: copy.templateId, params: ownValuesOf(copy) }
          : { templateId: copy.templateId },
      ),
    })

  const count = selectedCopies.length
  const canSave =
    !isPending &&
    count > 0 &&
    trimmedName.length > 0 &&
    !nameTaken &&
    hasValues &&
    emptyCustomCount === 0
  let hint = t("messenger.messageTemplate.contentSets.summary.one", {
    page: anchor?.pageName ?? "",
  })
  if (nameTaken) {
    hint = t("messenger.messageTemplate.contentSets.setNameTaken")
  } else if (!hasValues) {
    hint = t("messenger.messageTemplate.contentSets.needsAValue")
  } else if (emptyCustomCount > 0) {
    hint = t("messenger.messageTemplate.contentSets.pages.customEmpty", {
      count: emptyCustomCount,
    })
  } else if (scope === "many") {
    hint = t("messenger.messageTemplate.contentSets.summary.many", {
      count,
      shared: count - customSelected.length,
      custom: customSelected.length,
    })
  }

  return (
    <>
      <Form {...form}>
        <div className="grid flex-1 gap-6 overflow-y-auto p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
          <section className="flex flex-col gap-3">
            <h3 className="font-semibold text-sm">
              {t("messenger.messageTemplate.contentSets.contentTitle")}
            </h3>
            <div className="flex flex-col gap-2">
              <Label htmlFor={nameId}>
                {t("messenger.messageTemplate.contentSets.setName")}
              </Label>
              <Input
                id={nameId}
                maxLength={MAX_CONTENT_SET_NAME_LENGTH}
                {...form.register("name")}
              />
              <div className="flex items-center gap-2">
                <Checkbox
                  checked={isDefault}
                  disabled={defaultLocked && start.isDefault && isDefault}
                  id={defaultId}
                  onCheckedChange={(checked) =>
                    form.setValue("isDefault", checked === true, {
                      shouldDirty: true,
                    })
                  }
                />
                <Label className="font-normal" htmlFor={defaultId}>
                  {t("messenger.messageTemplate.contentSets.makeDefault")}
                </Label>
              </div>
              {defaultLocked && start.isDefault && isDefault && (
                <p className="text-muted-foreground text-xs">
                  {t("messenger.messageTemplate.contentSets.defaultLocked")}
                </p>
              )}
            </div>
            <MessengerTemplateParamsForm
              components={row.components as MessengerTemplateComponent[]}
              parameterFormat={messengerParameterFormatOf(row.parameterFormat)}
              parentName="params"
            />
            <p className="text-muted-foreground text-xs">
              {t("messenger.messageTemplate.contentSets.fieldHint")}
            </p>
          </section>
          <aside
            aria-label={t("messenger.messageTemplate.contentSets.previewTitle")}
            className="flex flex-col gap-2"
          >
            <h3 className="font-semibold text-sm">
              {t("messenger.messageTemplate.contentSets.previewTitle")}
            </h3>
            <MessengerTemplatePreview
              bodyParams={params?.body ?? []}
              buttonParams={params?.button ?? []}
              components={row.components as MessengerTemplateComponent[]}
              headerParams={params?.header ?? []}
            />
            <p className="text-muted-foreground text-xs">
              {t("messenger.messageTemplate.contentSets.previewNote")}
            </p>
          </aside>
          <div className="lg:col-span-2">
            <ContentSetsPageList
              anchorId={anchorId}
              customValues={customValues}
              incompatible={incompatible}
              keys={keys}
              makesDefault={touchedDefault && isDefault}
              next={values}
              onEdit={editOwn}
              onScopeChange={changeScope}
              onSelectedChange={setSelected}
              onUseShared={useShared}
              onUseSharedAll={useSharedAll}
              openId={openId}
              renameFrom={renaming ? setName : null}
              renderFields={(copy) => (
                <MessengerTemplateParamsForm
                  components={components}
                  parameterFormat={messengerParameterFormatOf(
                    row.parameterFormat,
                  )}
                  parentName={`pages.${pageKey(copy.templateId)}`}
                />
              )}
              scope={scope}
              selected={selected}
              setName={lookupName}
              start={start.values}
              usable={usable}
            />
          </div>
        </div>
      </Form>

      <div className="flex flex-col gap-2 border-t p-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-muted-foreground text-sm">{hint}</p>
        <div className="flex flex-wrap gap-2">
          {setName && (
            <Button
              onClick={() => setDeleting(true)}
              type="button"
              variant="ghost"
            >
              {t("messenger.messageTemplate.contentSets.deleteSet", {
                name: setName,
              })}
            </Button>
          )}
          <Button onClick={onClose} type="button" variant="outline">
            {t("actions.cancel")}
          </Button>
          <Button disabled={!canSave} onClick={save} type="button">
            {isPending && <Loader2 className="animate-spin" />}
            {scope === "many"
              ? t("messenger.messageTemplate.contentSets.saveMany", { count })
              : t("actions.save")}
          </Button>
        </div>
      </div>

      {setName && (
        <ContentSetDeleteDialog
          anchorId={anchorId}
          copies={usable}
          onClose={() => setDeleting(false)}
          onDeleted={() => {
            setDeleting(false)
            onChanged(null)
          }}
          open={deleting}
          setName={setName}
          workspaceId={workspaceId}
        />
      )}
    </>
  )
}
