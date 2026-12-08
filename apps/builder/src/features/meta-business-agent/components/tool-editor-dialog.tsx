"use client"

import { TOOL_METHODS } from "@chatbotx.io/business/meta-business-agent/constants"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Loader2Icon, PlusIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import type { ToolResource } from "../lib/connection-types"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import {
  draftSignature,
  draftToRequest,
  emptyParam,
  emptyToolDraft,
  METHODS_WITH_BODY,
  pathPlaceholders,
  type ToolDraft,
  type ToolIssueCode,
  toolToDraft,
  validateToolDraft,
} from "../lib/tool-draft"
import { OptionSelect } from "./option-select"
import { ToolInputsTable } from "./tool-inputs-table"
import { ToolParamTree } from "./tool-param-tree"
import { ToolTestPanel } from "./tool-test-panel"

// A path example, not a translatable sentence.
const PATH_PLACEHOLDER = "/orders/{id}"

const ISSUE_KEYS = {
  nameRequired: "metaBusinessAgent.toolEditor.issues.nameRequired",
  descriptionRequired:
    "metaBusinessAgent.toolEditor.issues.descriptionRequired",
  pathMustStartWithSlash:
    "metaBusinessAgent.toolEditor.issues.pathMustStartWithSlash",
  placeholderWithoutInput:
    "metaBusinessAgent.toolEditor.issues.placeholderWithoutInput",
  inputWithoutPlaceholder:
    "metaBusinessAgent.toolEditor.issues.inputWithoutPlaceholder",
  inputNameRequired: "metaBusinessAgent.toolEditor.issues.inputNameRequired",
  inputNameDuplicate: "metaBusinessAgent.toolEditor.issues.inputNameDuplicate",
  fixedValueInvalid: "metaBusinessAgent.toolEditor.issues.fixedValueInvalid",
} as const satisfies Record<ToolIssueCode, string>

type ToolEditorFormProps = {
  /** The saved action, or null to create one. */
  initial: ToolResource | null
  workspaceId: string
  inboxId: string
  connectorId: string
  onClose: () => void
}

function AdvancedReadOnly({ tool }: { tool: ToolResource }) {
  const t = useTranslations()
  if (!(tool.transformationSpec || tool.userAuthAction)) {
    return null
  }
  return (
    <Collapsible>
      <CollapsibleTrigger className="font-medium text-sm">
        {t("metaBusinessAgent.toolEditor.advanced")}
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2 flex flex-col gap-1 text-muted-foreground text-sm">
        {tool.transformationSpec ? (
          <p>
            {t("metaBusinessAgent.toolEditor.responseShaping", {
              count: tool.transformationSpec.steps.length,
            })}
          </p>
        ) : null}
        {tool.userAuthAction ? (
          <p>{t("metaBusinessAgent.toolEditor.signInAction")}</p>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  )
}

function ToolEditorForm({
  initial,
  workspaceId,
  inboxId,
  connectorId,
  onClose,
}: ToolEditorFormProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const [draft, setDraft] = useState<ToolDraft>(() =>
    initial ? toolToDraft(initial) : emptyToolDraft(),
  )
  const [baseline] = useState(() => draftSignature(draft))
  const [hasSubmitted, setHasSubmitted] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const isEdit = initial !== null

  const mutationCallbacks = {
    onSuccess: async () => {
      await invalidate("connections")
      toast.success(t("messages.savedSuccessfully"))
      onClose()
    },
    onError: async (error: Error) => {
      setFailure(errorMessage(error))
      await invalidate("connections")
    },
  }
  const create = useMutation(
    orpc.metaBusinessAgentAPIs.createTool.mutationOptions(mutationCallbacks),
  )
  const update = useMutation(
    orpc.metaBusinessAgentAPIs.updateTool.mutationOptions(mutationCallbacks),
  )
  const isPending = create.isPending || update.isPending

  const edit = (change: Partial<ToolDraft>) =>
    setDraft((previous) => ({ ...previous, ...change }))
  const issues = validateToolDraft(draft, { requireName: !isEdit })
  const missingPlaceholders = pathPlaceholders(draft.path).filter(
    (name) =>
      !draft.params.some(
        (param) => param.location === "path" && param.name.trim() === name,
      ),
  )

  const save = () => {
    setHasSubmitted(true)
    setFailure(null)
    if (issues.length > 0) {
      return
    }
    const ids = { workspaceId, inboxId, connectorId }
    const fields = {
      description: draft.description.trim(),
      request: draftToRequest(draft),
      requiresUserAuth: draft.requiresUserAuth,
    }
    if (initial) {
      update.mutate({ ...ids, toolId: initial.id, ...fields })
    } else {
      create.mutate({ ...ids, name: draft.name.trim(), ...fields })
    }
  }

  return (
    <>
      <div
        className={
          isEdit
            ? "grid gap-6 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]"
            : ""
        }
      >
        <div className="flex flex-col gap-4">
          {isEdit ? null : (
            <div className="flex flex-col gap-1">
              <Label htmlFor="mba-tool-name">
                {t("metaBusinessAgent.toolEditor.name")}
              </Label>
              <Input
                disabled={isPending}
                id="mba-tool-name"
                onChange={(event) => edit({ name: event.target.value })}
                value={draft.name}
              />
            </div>
          )}
          <div className="flex flex-col gap-1">
            <Label htmlFor="mba-tool-description">
              {t("metaBusinessAgent.toolEditor.description")}
            </Label>
            <Textarea
              disabled={isPending}
              id="mba-tool-description"
              onChange={(event) => edit({ description: event.target.value })}
              rows={2}
              value={draft.description}
            />
          </div>
          <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
            <OptionSelect
              ariaLabel={t("metaBusinessAgent.toolEditor.method")}
              className="w-full"
              disabled={isPending}
              onChange={(method) => edit({ method })}
              options={TOOL_METHODS.map((method) => ({
                value: method,
                label: method,
              }))}
              value={draft.method}
            />
            <Input
              aria-label={t("metaBusinessAgent.toolEditor.path")}
              className="font-mono"
              disabled={isPending}
              onChange={(event) => edit({ path: event.target.value })}
              placeholder={PATH_PLACEHOLDER}
              value={draft.path}
            />
          </div>
          {missingPlaceholders.map((name) => (
            <Button
              className="self-start"
              disabled={isPending}
              key={name}
              onClick={() =>
                edit({ params: [...draft.params, emptyParam("path", name)] })
              }
              size="sm"
              type="button"
              variant="outline"
            >
              <PlusIcon />
              {t("metaBusinessAgent.toolEditor.addPlaceholder", { name })}
            </Button>
          ))}
          <div className="flex flex-col gap-2">
            <p className="font-semibold text-sm">
              {t("metaBusinessAgent.toolEditor.inputs")}
            </p>
            <ToolInputsTable
              disabled={isPending}
              onChange={(params) => edit({ params })}
              params={draft.params}
            />
          </div>
          {METHODS_WITH_BODY.includes(draft.method) ? (
            <div className="flex flex-col gap-2">
              <p className="font-semibold text-sm">
                {t("metaBusinessAgent.toolEditor.body.title")}
              </p>
              <p className="text-muted-foreground text-xs">
                {t("metaBusinessAgent.toolEditor.body.hint")}
              </p>
              <ToolParamTree
                disabled={isPending}
                fields={draft.bodyFields}
                onChange={(bodyFields) => edit({ bodyFields })}
              />
            </div>
          ) : null}
          <Label className="gap-2 font-normal text-sm">
            <Switch
              checked={draft.requiresUserAuth}
              disabled={isPending}
              onCheckedChange={(requiresUserAuth) => edit({ requiresUserAuth })}
            />
            {t("metaBusinessAgent.toolEditor.requiresUserAuth")}
          </Label>
          {initial ? <AdvancedReadOnly tool={initial} /> : null}
        </div>
        {initial ? (
          <ToolTestPanel
            connectorId={connectorId}
            hasUnsavedChanges={draftSignature(draft) !== baseline}
            inboxId={inboxId}
            tool={initial}
            workspaceId={workspaceId}
          />
        ) : null}
      </div>
      {hasSubmitted && issues.length > 0 ? (
        <ul className="list-disc ps-5 text-destructive text-sm" role="alert">
          {issues.map((issue) => (
            <li key={`${issue.code}:${issue.name}`}>
              {t(ISSUE_KEYS[issue.code], { name: issue.name })}
            </li>
          ))}
        </ul>
      ) : null}
      {failure ? (
        <p className="text-destructive text-sm" role="alert">
          {failure}
        </p>
      ) : null}
      <DialogFooter className="gap-2">
        <Button onClick={onClose} type="button" variant="outline">
          {t("actions.cancel")}
        </Button>
        <Button disabled={isPending} onClick={save} type="button">
          {isPending ? <Loader2Icon className="animate-spin" /> : null}
          {t("metaBusinessAgent.toolEditor.save")}
        </Button>
      </DialogFooter>
    </>
  )
}

type ToolEditorDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
  connectorId: string
  connectorName: string
  /** The action to edit, or null to add one. */
  toolId: string | null
}

/** Adds or edits one action (tool) of an HTTP connection, with a test panel for a saved action. */
export function ToolEditorDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
  connectorId,
  connectorName,
  toolId,
}: ToolEditorDialogProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const tool = useQuery(
    orpc.metaBusinessAgentAPIs.getTool.queryOptions({
      enabled: open && toolId !== null,
      input: { workspaceId, inboxId, connectorId, toolId: toolId ?? "" },
    }),
  )

  const isEdit = toolId !== null
  const close = () => onOpenChange(false)

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className={`max-h-[85vh] overflow-y-auto ${isEdit ? "sm:max-w-4xl" : "sm:max-w-2xl"}`}
      >
        <DialogHeader>
          <DialogTitle>
            {isEdit
              ? t("metaBusinessAgent.toolEditor.titleEdit", {
                  name: tool.data?.name ?? "",
                })
              : t("metaBusinessAgent.toolEditor.titleNew")}
          </DialogTitle>
          <DialogDescription>
            {t("metaBusinessAgent.toolEditor.subtitle", {
              name: connectorName,
            })}
          </DialogDescription>
        </DialogHeader>
        {isEdit && tool.isPending ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : null}
        {isEdit && tool.isError ? (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(tool.error)}
          </p>
        ) : null}
        {isEdit && tool.data ? (
          <ToolEditorForm
            connectorId={connectorId}
            inboxId={inboxId}
            initial={tool.data}
            key={tool.data.id}
            onClose={close}
            workspaceId={workspaceId}
          />
        ) : null}
        {isEdit ? null : (
          <ToolEditorForm
            connectorId={connectorId}
            inboxId={inboxId}
            initial={null}
            key="new"
            onClose={close}
            workspaceId={workspaceId}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
