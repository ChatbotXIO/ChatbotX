"use client"

import { USER_AUTH_INJECTION_LOCATIONS } from "@chatbotx.io/business/meta-business-agent/constants"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { useMutation } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import type {
  ConnectorResource,
  UserAuthInjectionLocation,
} from "../lib/connection-types"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import { formatConnectionDate } from "../lib/format-connection-date"
import { OptionSelect, type SelectOption } from "./option-select"

type InjectionDraft = {
  enabled: boolean
  location: UserAuthInjectionLocation
  fieldName: string
  prefix: string
}

export const injectionDraftOf = (
  connector: ConnectorResource | null,
): InjectionDraft => ({
  enabled: connector?.userAuthInjection != null,
  location: connector?.userAuthInjection?.location ?? "headers",
  fieldName: connector?.userAuthInjection?.fieldName ?? "",
  prefix: connector?.userAuthInjection?.prefix ?? "",
})

/** The API value: `null` when the feature is off. */
export const injectionOf = (draft: InjectionDraft) =>
  draft.enabled
    ? {
        location: draft.location,
        fieldName: draft.fieldName.trim(),
        prefix: draft.prefix,
      }
    : null

export const isInjectionIncomplete = (draft: InjectionDraft): boolean =>
  draft.enabled && draft.fieldName.trim() === ""

const INJECTION_LOCATION_LABEL_KEYS = {
  body: "metaBusinessAgent.connectionEditor.advanced.injectionLocations.body",
  headers:
    "metaBusinessAgent.connectionEditor.advanced.injectionLocations.headers",
  path: "metaBusinessAgent.connectionEditor.advanced.injectionLocations.path",
  query: "metaBusinessAgent.connectionEditor.advanced.injectionLocations.query",
} as const satisfies Record<UserAuthInjectionLocation, string>

const PEM_PREFIX = "-----BEGIN"

type PemFieldProps = {
  label: string
  value: string
  onChange: (value: string) => void
  disabled: boolean
}

/** Paste PEM text or load it from a file. */
function PemField({ label, value, onChange, disabled }: PemFieldProps) {
  const t = useTranslations()
  return (
    <div className="flex flex-col gap-1">
      <Label>{label}</Label>
      <Textarea
        aria-label={label}
        className="font-mono text-xs"
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        rows={4}
        value={value}
      />
      <Input
        accept=".pem,.crt,.cer,.key,text/plain"
        aria-label={t("metaBusinessAgent.connectionEditor.advanced.loadFile", {
          name: label,
        })}
        disabled={disabled}
        onChange={async (event) => {
          const file = event.target.files?.[0]
          if (file) {
            onChange(await file.text())
          }
        }}
        type="file"
      />
    </div>
  )
}

type CertificateBlockProps = {
  workspaceId: string
  inboxId: string
  connectorId: string
  onDone: () => void
}

function CertificateBlock({
  workspaceId,
  inboxId,
  connectorId,
  onDone,
}: CertificateBlockProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const [clientCertificate, setClientCertificate] = useState("")
  const [clientKey, setClientKey] = useState("")
  const [caCertificate, setCaCertificate] = useState("")
  const [failure, setFailure] = useState<string | null>(null)

  const save = useMutation(
    orpc.metaBusinessAgentAPIs.setConnectorCertificate.mutationOptions({
      onSuccess: async () => {
        await invalidate("connections")
        toast.success(t("messages.savedSuccessfully"))
        onDone()
      },
      onError: async (error) => {
        setFailure(errorMessage(error))
        await invalidate("connections")
      },
    }),
  )

  const submit = () => {
    setFailure(null)
    if (
      !(
        clientCertificate.trim().startsWith(PEM_PREFIX) &&
        clientKey.trim().startsWith(PEM_PREFIX)
      ) ||
      (caCertificate.trim() !== "" &&
        !caCertificate.trim().startsWith(PEM_PREFIX))
    ) {
      setFailure(
        t("metaBusinessAgent.connectionEditor.advanced.certificateInvalid"),
      )
      return
    }
    save.mutate({
      workspaceId,
      inboxId,
      connectorId,
      clientCertificate: clientCertificate.trim(),
      clientKey: clientKey.trim(),
      ...(caCertificate.trim() ? { caCertificate: caCertificate.trim() } : {}),
    })
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border border-dashed p-3">
      <PemField
        disabled={save.isPending}
        label={t(
          "metaBusinessAgent.connectionEditor.advanced.clientCertificate",
        )}
        onChange={setClientCertificate}
        value={clientCertificate}
      />
      <PemField
        disabled={save.isPending}
        label={t("metaBusinessAgent.connectionEditor.advanced.clientKey")}
        onChange={setClientKey}
        value={clientKey}
      />
      <PemField
        disabled={save.isPending}
        label={t("metaBusinessAgent.connectionEditor.advanced.caCertificate")}
        onChange={setCaCertificate}
        value={caCertificate}
      />
      {failure ? (
        <p className="text-destructive text-sm" role="alert">
          {failure}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button
          disabled={save.isPending}
          onClick={onDone}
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
          {t("metaBusinessAgent.connectionEditor.advanced.saveCertificate")}
        </Button>
      </div>
    </div>
  )
}

type ConnectionAdvancedSectionProps = {
  workspaceId: string
  inboxId: string
  /** The saved connection; null while creating one. */
  connector: ConnectorResource | null
  requiresCertificate: boolean
  onRequiresCertificateChange: (value: boolean) => void
  injection: InjectionDraft
  onInjectionChange: (draft: InjectionDraft) => void
  disabled: boolean
}

/** Client certificate and "pass the customer's sign-in to your API". */
export function ConnectionAdvancedSection({
  workspaceId,
  inboxId,
  connector,
  requiresCertificate,
  onRequiresCertificateChange,
  injection,
  onInjectionChange,
  disabled,
}: ConnectionAdvancedSectionProps) {
  const t = useTranslations()
  const [isUploading, setIsUploading] = useState(false)
  const locationOptions: SelectOption<UserAuthInjectionLocation>[] =
    USER_AUTH_INJECTION_LOCATIONS.map((location) => ({
      value: location,
      label: t(INJECTION_LOCATION_LABEL_KEYS[location]),
    }))
  const certificate = connector?.certificate ?? null

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label className="gap-2 font-normal text-sm">
          <Switch
            checked={requiresCertificate}
            disabled={disabled}
            onCheckedChange={onRequiresCertificateChange}
          />
          {t("metaBusinessAgent.connectionEditor.advanced.requiresCertificate")}
        </Label>
        {certificate ? (
          <p className="truncate text-muted-foreground text-sm">
            {t(
              "metaBusinessAgent.connectionEditor.advanced.certificateSummary",
              {
                subject: certificate.subject ?? "",
                fingerprint: certificate.fingerprint ?? "",
                expires: certificate.expiresAt
                  ? formatConnectionDate(certificate.expiresAt)
                  : "",
              },
            )}
          </p>
        ) : null}
        {connector && !isUploading ? (
          <Button
            className="self-start"
            disabled={disabled}
            onClick={() => setIsUploading(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            {certificate
              ? t(
                  "metaBusinessAgent.connectionEditor.advanced.replaceCertificate",
                )
              : t("metaBusinessAgent.connectionEditor.advanced.addCertificate")}
          </Button>
        ) : null}
        {connector && isUploading ? (
          <CertificateBlock
            connectorId={connector.id}
            inboxId={inboxId}
            onDone={() => setIsUploading(false)}
            workspaceId={workspaceId}
          />
        ) : null}
      </div>
      <div className="flex flex-col gap-2">
        <Label className="gap-2 font-normal text-sm">
          <Switch
            checked={injection.enabled}
            disabled={disabled}
            onCheckedChange={(enabled) =>
              onInjectionChange({ ...injection, enabled })
            }
          />
          {t("metaBusinessAgent.connectionEditor.advanced.userAuth")}
        </Label>
        {injection.enabled ? (
          <div className="grid gap-2 sm:grid-cols-3">
            <OptionSelect
              ariaLabel={t(
                "metaBusinessAgent.connectionEditor.advanced.injectionLocation",
              )}
              className="w-full"
              disabled={disabled}
              onChange={(location) =>
                onInjectionChange({ ...injection, location })
              }
              options={locationOptions}
              value={injection.location}
            />
            <Input
              aria-label={t(
                "metaBusinessAgent.connectionEditor.advanced.injectionField",
              )}
              disabled={disabled}
              onChange={(event) =>
                onInjectionChange({
                  ...injection,
                  fieldName: event.target.value,
                })
              }
              value={injection.fieldName}
            />
            <Input
              aria-label={t(
                "metaBusinessAgent.connectionEditor.advanced.injectionPrefix",
              )}
              disabled={disabled}
              onChange={(event) =>
                onInjectionChange({ ...injection, prefix: event.target.value })
              }
              value={injection.prefix}
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}
