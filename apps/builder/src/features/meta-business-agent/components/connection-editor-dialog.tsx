"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { useMutation } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import type {
  ConnectorProtocol,
  ConnectorResource,
} from "../lib/connection-types"
import {
  getErrorCode,
  useMetaBusinessAgentErrorMessage,
} from "../lib/error-message"
import {
  ConnectionAdvancedSection,
  injectionDraftOf,
  injectionOf,
  isInjectionIncomplete,
} from "./connection-advanced-section"
import {
  buildCreateAuth,
  buildReplacement,
  ConnectionCredentialsForm,
  CREDENTIAL_ISSUE_KEYS,
  type CredentialsIssue,
  credentialsDraftFor,
  credentialsIssues,
  emptyCredentialsDraft,
  KIND_OF_AUTH,
} from "./connection-credentials-form"
import { ConnectionToolsList } from "./connection-tools-list"
import { OptionSelect, type SelectOption } from "./option-select"

const NAME_PATTERN = /^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*$/
const ALL_KINDS = ["apiKey", "oauthClientCredentials", "none"] as const
const NAME_TAKEN_CODE = "metaBusinessAgentNameTaken"

type ConnectionIssue =
  | "nameInvalid"
  | "descriptionRequired"
  | "baseUrlNotHttps"
  | "injectionIncomplete"
  | CredentialsIssue

const ISSUE_KEYS = {
  nameInvalid: "metaBusinessAgent.connectionEditor.issues.nameInvalid",
  descriptionRequired:
    "metaBusinessAgent.connectionEditor.issues.descriptionRequired",
  baseUrlNotHttps: "metaBusinessAgent.connectionEditor.issues.baseUrlNotHttps",
  injectionIncomplete:
    "metaBusinessAgent.connectionEditor.issues.injectionIncomplete",
  ...CREDENTIAL_ISSUE_KEYS,
} as const satisfies Record<ConnectionIssue, string>

type SignInSummaryProps = { connector: ConnectorResource }

/** One line on what the connection sends today; secrets are never shown. */
function useSignInSummary({ connector }: SignInSummaryProps): string {
  const t = useTranslations()
  const { auth } = connector
  switch (auth.type) {
    case "apiKey":
      return t("metaBusinessAgent.connectionEditor.signIn.apiKey", {
        keys: auth.apiKeyFields
          .map(
            (field) =>
              `${field.location} ${field.name}${field.prefix ? `: ${field.prefix}` : ""} ••••••••`,
          )
          .join(", "),
      })
    case "oauthClientCredentials":
      return auth.oauthCredentials === "set"
        ? t("metaBusinessAgent.connectionEditor.signIn.oauthSet")
        : t("metaBusinessAgent.connectionEditor.signIn.oauth")
    case "none":
      return t("metaBusinessAgent.connectionEditor.signIn.none")
    default:
      return t("metaBusinessAgent.connectionEditor.signIn.other")
  }
}

type ConnectionEditorFormProps = {
  open: boolean
  workspaceId: string
  inboxId: string
  /** The saved connection, or null to create one. */
  connector: ConnectorResource | null
  startWithCredentials: boolean
  onClose: () => void
}

function SignInSection({
  connector,
  workspaceId,
  inboxId,
  startWithCredentials,
  disabled,
}: {
  connector: ConnectorResource
  workspaceId: string
  inboxId: string
  startWithCredentials: boolean
  disabled: boolean
}) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const summary = useSignInSummary({ connector })
  const [isReplacing, setIsReplacing] = useState(startWithCredentials)
  const [draft, setDraft] = useState(() => credentialsDraftFor(connector))
  const [failure, setFailure] = useState<string | null>(null)
  const kind = KIND_OF_AUTH[connector.auth.type]

  const save = useMutation(
    orpc.metaBusinessAgentAPIs.setConnectorCredentials.mutationOptions({
      onSuccess: async () => {
        await invalidate("connections")
        toast.success(t("messages.savedSuccessfully"))
        setIsReplacing(false)
        setDraft(credentialsDraftFor(connector))
      },
      onError: async (error) => {
        setFailure(errorMessage(error))
        await invalidate("connections")
      },
    }),
  )

  const submit = () => {
    setFailure(null)
    const [issue] = credentialsIssues(draft)
    if (issue) {
      setFailure(t(CREDENTIAL_ISSUE_KEYS[issue]))
      return
    }
    const credentials = buildReplacement(draft)
    if (credentials) {
      save.mutate({
        workspaceId,
        inboxId,
        connectorId: connector.id,
        credentials,
      })
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-sm">
          {t("metaBusinessAgent.connectionEditor.signIn.title")}
        </span>
        <span className="truncate text-muted-foreground text-sm">
          {summary}
        </span>
      </div>
      {kind !== "none" && !isReplacing ? (
        <Button
          className="self-start"
          disabled={disabled}
          onClick={() => setIsReplacing(true)}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("metaBusinessAgent.connectionEditor.signIn.replace")}
        </Button>
      ) : null}
      {isReplacing ? (
        <div className="flex flex-col gap-3 border-t border-dashed pt-3">
          <ConnectionCredentialsForm
            disabled={save.isPending}
            draft={draft}
            isReplacement
            kinds={[kind]}
            onChange={setDraft}
          />
          {failure ? (
            <p className="text-destructive text-sm" role="alert">
              {failure}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              disabled={save.isPending}
              onClick={() => setIsReplacing(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("actions.cancel")}
            </Button>
            <Button
              disabled={save.isPending}
              onClick={submit}
              size="sm"
              type="button"
            >
              {save.isPending ? <Loader2Icon className="animate-spin" /> : null}
              {t("metaBusinessAgent.connectionEditor.signIn.saveCredentials")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function ConnectionEditorForm({
  open,
  workspaceId,
  inboxId,
  connector,
  startWithCredentials,
  onClose,
}: ConnectionEditorFormProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const [name, setName] = useState("")
  const [protocol, setProtocol] = useState<ConnectorProtocol>("http")
  const [description, setDescription] = useState(connector?.description ?? "")
  const [baseUrl, setBaseUrl] = useState(connector?.baseUrl ?? "")
  const [credentials, setCredentials] = useState(() => emptyCredentialsDraft())
  const [injection, setInjection] = useState(() => injectionDraftOf(connector))
  const [requiresCertificate, setRequiresCertificate] = useState(
    connector?.certificateRequired ?? false,
  )
  const [hasSubmitted, setHasSubmitted] = useState(false)
  const [nameTakenMessage, setNameTakenMessage] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false)
  const isEdit = connector !== null

  const callbacks = {
    onSuccess: async () => {
      await invalidate("connections")
      toast.success(t("messages.savedSuccessfully"))
      onClose()
    },
    onError: async (error: Error) => {
      if (getErrorCode(error) === NAME_TAKEN_CODE) {
        setNameTakenMessage(errorMessage(error))
      } else {
        setFailure(errorMessage(error))
      }
      await invalidate("connections")
    },
  }
  const create = useMutation(
    orpc.metaBusinessAgentAPIs.createConnector.mutationOptions(callbacks),
  )
  const update = useMutation(
    orpc.metaBusinessAgentAPIs.updateConnector.mutationOptions(callbacks),
  )
  const remove = useMutation(
    orpc.metaBusinessAgentAPIs.removeConnector.mutationOptions({
      onSuccess: async () => {
        await invalidate("connections")
        toast.success(t("messages.savedSuccessfully"))
        onClose()
      },
      onError: async (error) => {
        setIsConfirmingDelete(false)
        setFailure(errorMessage(error))
        await invalidate("connections")
      },
    }),
  )
  const isPending = create.isPending || update.isPending || remove.isPending

  const issues: ConnectionIssue[] = [
    ...(isEdit || NAME_PATTERN.test(name.trim())
      ? []
      : (["nameInvalid"] as const)),
    ...(description.trim() === "" ? (["descriptionRequired"] as const) : []),
    ...(baseUrl.trim().startsWith("https://")
      ? []
      : (["baseUrlNotHttps"] as const)),
    ...(isInjectionIncomplete(injection)
      ? (["injectionIncomplete"] as const)
      : []),
    ...(isEdit ? [] : credentialsIssues(credentials)),
  ]

  const save = () => {
    setHasSubmitted(true)
    setNameTakenMessage(null)
    setFailure(null)
    if (issues.length > 0) {
      return
    }
    const ids = { workspaceId, inboxId }
    const shared = {
      description: description.trim(),
      baseUrl: baseUrl.trim(),
      userAuthInjection: injectionOf(injection),
    }
    if (connector) {
      update.mutate({
        ...ids,
        connectorId: connector.id,
        ...shared,
        ...(requiresCertificate === (connector.certificateRequired ?? false)
          ? {}
          : { requiresCertificate }),
      })
    } else {
      create.mutate({
        ...ids,
        ...shared,
        name: name.trim(),
        protocol,
        auth: buildCreateAuth(credentials),
        ...(requiresCertificate ? { requiresCertificate } : {}),
      })
    }
  }

  const protocolOptions: SelectOption<ConnectorProtocol>[] = [
    {
      value: "http",
      label: t("metaBusinessAgent.connectionEditor.protocols.http"),
    },
    {
      value: "mcp",
      label: t("metaBusinessAgent.connectionEditor.protocols.mcp"),
    },
  ]
  const nameIssue = hasSubmitted && issues.includes("nameInvalid")

  return (
    <>
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor="mba-connection-name">
              {t("metaBusinessAgent.connectionEditor.name")}
            </Label>
            <Input
              aria-invalid={nameTakenMessage !== null || nameIssue}
              disabled={isPending || isEdit}
              id="mba-connection-name"
              onChange={(event) => {
                setName(event.target.value)
                setNameTakenMessage(null)
              }}
              value={isEdit ? connector.name : name}
            />
            {nameTakenMessage ? (
              <p className="text-destructive text-xs" role="alert">
                {nameTakenMessage}
              </p>
            ) : (
              <p className="text-muted-foreground text-xs">
                {t("metaBusinessAgent.connectionEditor.nameHint")}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-1">
            <Label>{t("metaBusinessAgent.connectionEditor.type")}</Label>
            <OptionSelect
              ariaLabel={t("metaBusinessAgent.connectionEditor.type")}
              className="w-full"
              disabled={isPending || isEdit}
              onChange={setProtocol}
              options={protocolOptions}
              value={connector?.protocol ?? protocol}
            />
            <p className="text-muted-foreground text-xs">
              {isEdit
                ? t("metaBusinessAgent.connectionEditor.typeLocked")
                : t("metaBusinessAgent.connectionEditor.typeHint")}
            </p>
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="mba-connection-description">
            {t("metaBusinessAgent.connectionEditor.description")}
          </Label>
          <Textarea
            disabled={isPending}
            id="mba-connection-description"
            onChange={(event) => setDescription(event.target.value)}
            rows={2}
            value={description}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="mba-connection-url">
            {t("metaBusinessAgent.connectionEditor.baseUrl")}
          </Label>
          <Input
            disabled={isPending}
            id="mba-connection-url"
            onChange={(event) => setBaseUrl(event.target.value)}
            value={baseUrl}
          />
          <p className="text-muted-foreground text-xs">
            {t("metaBusinessAgent.connectionEditor.baseUrlHint")}
          </p>
        </div>
        {connector ? (
          <SignInSection
            connector={connector}
            disabled={isPending}
            inboxId={inboxId}
            startWithCredentials={startWithCredentials}
            workspaceId={workspaceId}
          />
        ) : (
          <div className="flex flex-col gap-3 rounded-md border p-3">
            <span className="font-semibold text-sm">
              {t("metaBusinessAgent.connectionEditor.signIn.title")}
            </span>
            <ConnectionCredentialsForm
              disabled={isPending}
              draft={credentials}
              isReplacement={false}
              kinds={ALL_KINDS}
              onChange={setCredentials}
            />
          </div>
        )}
        <Collapsible>
          <CollapsibleTrigger className="font-semibold text-sm">
            {t("metaBusinessAgent.connectionEditor.advanced.title")}
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-3">
            <ConnectionAdvancedSection
              connector={connector}
              disabled={isPending}
              inboxId={inboxId}
              injection={injection}
              onInjectionChange={setInjection}
              onRequiresCertificateChange={setRequiresCertificate}
              requiresCertificate={requiresCertificate}
              workspaceId={workspaceId}
            />
          </CollapsibleContent>
        </Collapsible>
        {connector ? (
          <ConnectionToolsList
            connector={connector}
            inboxId={inboxId}
            open={open}
            workspaceId={workspaceId}
          />
        ) : null}
      </div>
      {hasSubmitted && issues.length > 0 ? (
        <ul className="list-disc ps-5 text-destructive text-sm" role="alert">
          {issues.map((issue) => (
            <li key={issue}>{t(ISSUE_KEYS[issue])}</li>
          ))}
        </ul>
      ) : null}
      {failure ? (
        <p className="text-destructive text-sm" role="alert">
          {failure}
        </p>
      ) : null}
      <DialogFooter className="gap-2 sm:justify-between">
        {connector ? (
          <Button
            className="text-destructive"
            disabled={isPending}
            onClick={() => setIsConfirmingDelete(true)}
            type="button"
            variant="outline"
          >
            {t("metaBusinessAgent.connectionEditor.delete")}
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button onClick={onClose} type="button" variant="outline">
            {t("actions.cancel")}
          </Button>
          <Button disabled={isPending} onClick={save} type="button">
            {create.isPending || update.isPending ? (
              <Loader2Icon className="animate-spin" />
            ) : null}
            {t("actions.save")}
          </Button>
        </div>
      </DialogFooter>
      {connector ? (
        <ConfirmDialog
          confirmLabel={t("actions.delete")}
          description={t(
            "metaBusinessAgent.connectionEditor.deleteDescription",
          )}
          destructive
          isPending={remove.isPending}
          onConfirm={() =>
            remove.mutate({ workspaceId, inboxId, connectorId: connector.id })
          }
          onOpenChange={setIsConfirmingDelete}
          open={isConfirmingDelete}
          title={t("metaBusinessAgent.connectionEditor.deleteTitle", {
            name: connector.name,
          })}
        />
      ) : null}
    </>
  )
}

type ConnectionEditorDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
  /** Writes are admin-only: a member gets nothing. */
  canManage: boolean
  /** The connection to edit, or null to create one. */
  connector: ConnectorResource | null
  /** Opens the "Replace credentials" block at once (the expired-key shortcut). */
  startWithCredentials?: boolean
}

/** Creates or edits one connection; its sign-in is changed only through the credentials block. */
export function ConnectionEditorDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
  canManage,
  connector,
  startWithCredentials = false,
}: ConnectionEditorDialogProps) {
  const t = useTranslations()
  if (!canManage) {
    return null
  }
  const close = () => onOpenChange(false)
  const isManaged = connector?.managedByChatbotx === true

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {connector
              ? t("metaBusinessAgent.connectionEditor.titleEdit")
              : t("metaBusinessAgent.connectionEditor.titleNew")}
          </DialogTitle>
        </DialogHeader>
        {isManaged ? (
          <>
            <p className="text-muted-foreground text-sm" role="note">
              {t("metaBusinessAgent.connectionEditor.managed")}
            </p>
            <DialogFooter>
              <Button onClick={close} type="button" variant="outline">
                {t("metaBusinessAgent.connectionEditor.close")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <ConnectionEditorForm
            connector={connector}
            inboxId={inboxId}
            key={connector?.id ?? "new"}
            onClose={close}
            open={open}
            startWithCredentials={startWithCredentials}
            workspaceId={workspaceId}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
