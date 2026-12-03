"use client"

import { API_KEY_LOCATIONS } from "@chatbotx.io/business/meta-business-agent/constants"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { PlusIcon, Trash2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import type {
  ApiKeyLocation,
  ConnectorCredentials,
  ConnectorResource,
  CreateConnectorAuth,
} from "../lib/connection-types"
import { newDraftId } from "../lib/tool-draft"
import { OptionSelect, type SelectOption } from "./option-select"

// A typed row editor for a connection's sign-in. Secrets are write-only: they
// are never prefilled, and a hidden value (`****`) is never sent.

type CredentialsKind = "none" | "apiKey" | "oauthClientCredentials"
type TokenContentType = "form" | "json"

type ApiKeyRowDraft = {
  id: number
  location: ApiKeyLocation
  name: string
  prefix: string
  value: string
}
type OauthDraft = {
  tokenUrl: string
  clientId: string
  clientSecret: string
  scopes: string
  contentType: TokenContentType
}
type CredentialsDraft = {
  kind: CredentialsKind
  apiKeyRows: ApiKeyRowDraft[]
  oauth: OauthDraft
}
export type CredentialsIssue =
  | "keyIncomplete"
  | "keyHidden"
  | "oauthIncomplete"
  | "tokenUrlNotHttps"

const MAX_API_KEY_ROWS = 10
const HIDDEN_VALUE_PATTERN = /^\*+$/

const emptyRow = (): ApiKeyRowDraft => ({
  id: newDraftId(),
  location: "header",
  name: "",
  prefix: "",
  value: "",
})

const emptyOauth = (): OauthDraft => ({
  tokenUrl: "",
  clientId: "",
  clientSecret: "",
  scopes: "",
  contentType: "form",
})

export const emptyCredentialsDraft = (
  kind: CredentialsKind = "apiKey",
): CredentialsDraft => ({
  kind,
  apiKeyRows: [emptyRow()],
  oauth: emptyOauth(),
})

export const KIND_OF_AUTH = {
  none: "none",
  apiKey: "apiKey",
  oauthClientCredentials: "oauthClientCredentials",
  other: "none",
} as const satisfies Record<ConnectorResource["auth"]["type"], CredentialsKind>

/** Replacing credentials starts from what the connection sends (names, never values). */
export const credentialsDraftFor = (
  connector: ConnectorResource,
): CredentialsDraft => {
  const rows = connector.auth.apiKeyFields.map(
    (field): ApiKeyRowDraft => ({
      id: newDraftId(),
      location: field.location,
      name: field.name,
      prefix: field.prefix ?? "",
      value: "",
    }),
  )
  return {
    kind: KIND_OF_AUTH[connector.auth.type],
    apiKeyRows: rows.length > 0 ? rows : [emptyRow()],
    oauth: emptyOauth(),
  }
}

export const credentialsIssues = (
  draft: CredentialsDraft,
): CredentialsIssue[] => {
  if (draft.kind === "apiKey") {
    const rows = draft.apiKeyRows
    if (rows.some((row) => row.name.trim() === "" || row.value === "")) {
      return ["keyIncomplete"]
    }
    return rows.some((row) => HIDDEN_VALUE_PATTERN.test(row.value))
      ? ["keyHidden"]
      : []
  }
  if (draft.kind === "oauthClientCredentials") {
    const { tokenUrl, clientId, clientSecret } = draft.oauth
    if (!(tokenUrl.trim() && clientId.trim() && clientSecret)) {
      return ["oauthIncomplete"]
    }
    return tokenUrl.trim().startsWith("https://") ? [] : ["tokenUrlNotHttps"]
  }
  return []
}

const SCOPE_SEPARATOR = /[\s,]+/

export const buildCreateAuth = (
  draft: CredentialsDraft,
): CreateConnectorAuth => {
  if (draft.kind === "apiKey") {
    return {
      type: "apiKey",
      fields: draft.apiKeyRows.map((row) => ({
        location: row.location,
        name: row.name.trim(),
        prefix: row.prefix === "" ? null : row.prefix,
        value: row.value,
      })),
    }
  }
  if (draft.kind === "oauthClientCredentials") {
    const { tokenUrl, clientId, clientSecret, scopes, contentType } =
      draft.oauth
    return {
      type: "oauthClientCredentials",
      tokenUrl: tokenUrl.trim(),
      clientId: clientId.trim(),
      clientSecret,
      scopes: scopes.split(SCOPE_SEPARATOR).filter(Boolean),
      tokenRequestContentType: contentType,
    }
  }
  return { type: "none" }
}

/** What `setConnectorCredentials` accepts: a credential kind, never "none". */
export const buildReplacement = (
  draft: CredentialsDraft,
): ConnectorCredentials | null => {
  const auth = buildCreateAuth(draft)
  return auth.type === "none" ? null : auth
}

const KIND_LABEL_KEYS = {
  none: "metaBusinessAgent.connectionEditor.credentials.kinds.none",
  apiKey: "metaBusinessAgent.connectionEditor.credentials.kinds.apiKey",
  oauthClientCredentials:
    "metaBusinessAgent.connectionEditor.credentials.kinds.oauth",
} as const satisfies Record<CredentialsKind, string>

const LOCATION_LABEL_KEYS = {
  header: "metaBusinessAgent.connectionEditor.credentials.locations.header",
  query: "metaBusinessAgent.connectionEditor.credentials.locations.query",
  body: "metaBusinessAgent.connectionEditor.credentials.locations.body",
} as const satisfies Record<ApiKeyLocation, string>

const CONTENT_TYPE_LABEL_KEYS = {
  form: "metaBusinessAgent.connectionEditor.credentials.contentTypes.form",
  json: "metaBusinessAgent.connectionEditor.credentials.contentTypes.json",
} as const satisfies Record<TokenContentType, string>

export const CREDENTIAL_ISSUE_KEYS = {
  keyIncomplete:
    "metaBusinessAgent.connectionEditor.credentials.issues.keyIncomplete",
  keyHidden: "metaBusinessAgent.connectionEditor.credentials.issues.keyHidden",
  oauthIncomplete:
    "metaBusinessAgent.connectionEditor.credentials.issues.oauthIncomplete",
  tokenUrlNotHttps:
    "metaBusinessAgent.connectionEditor.credentials.issues.tokenUrlNotHttps",
} as const satisfies Record<CredentialsIssue, string>

type ConnectionCredentialsFormProps = {
  draft: CredentialsDraft
  onChange: (draft: CredentialsDraft) => void
  /** The sign-in kinds on offer: one when the connection's kind is fixed. */
  kinds: readonly CredentialsKind[]
  disabled: boolean
  /** True when it replaces saved credentials: shows the whole-set warning. */
  isReplacement: boolean
}

export function ConnectionCredentialsForm({
  draft,
  onChange,
  kinds,
  disabled,
  isReplacement,
}: ConnectionCredentialsFormProps) {
  const t = useTranslations()
  const kindOptions: SelectOption<CredentialsKind>[] = kinds.map((kind) => ({
    value: kind,
    label: t(KIND_LABEL_KEYS[kind]),
  }))
  const locationOptions: SelectOption<ApiKeyLocation>[] = API_KEY_LOCATIONS.map(
    (location) => ({
      value: location,
      label: t(LOCATION_LABEL_KEYS[location]),
    }),
  )
  const contentTypeOptions: SelectOption<TokenContentType>[] = [
    { value: "form", label: t(CONTENT_TYPE_LABEL_KEYS.form) },
    { value: "json", label: t(CONTENT_TYPE_LABEL_KEYS.json) },
  ]
  const patchRow = (id: number, change: Partial<ApiKeyRowDraft>) =>
    onChange({
      ...draft,
      apiKeyRows: draft.apiKeyRows.map((row) =>
        row.id === id ? { ...row, ...change } : row,
      ),
    })
  const patchOauth = (change: Partial<OauthDraft>) =>
    onChange({ ...draft, oauth: { ...draft.oauth, ...change } })

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <Label>
          {t("metaBusinessAgent.connectionEditor.credentials.kind")}
        </Label>
        <OptionSelect
          ariaLabel={t("metaBusinessAgent.connectionEditor.credentials.kind")}
          className="w-full"
          disabled={disabled || kinds.length === 1}
          onChange={(kind) => onChange({ ...draft, kind })}
          options={kindOptions}
          value={draft.kind}
        />
      </div>
      {draft.kind === "apiKey" ? (
        <div className="flex flex-col gap-2">
          {draft.apiKeyRows.map((row, index) => (
            <div
              className="grid grid-cols-[6rem_minmax(0,1fr)_5rem_minmax(0,1fr)_auto] items-center gap-1.5"
              data-testid="api-key-row"
              key={row.id}
            >
              <OptionSelect
                ariaLabel={t(
                  "metaBusinessAgent.connectionEditor.credentials.sendIn",
                )}
                className="w-full"
                disabled={disabled}
                onChange={(location) => patchRow(row.id, { location })}
                options={locationOptions}
                value={row.location}
              />
              <Input
                aria-label={t(
                  "metaBusinessAgent.connectionEditor.credentials.keyName",
                )}
                disabled={disabled}
                onChange={(event) =>
                  patchRow(row.id, { name: event.target.value })
                }
                value={row.name}
              />
              <Input
                aria-label={t(
                  "metaBusinessAgent.connectionEditor.credentials.prefix",
                )}
                disabled={disabled}
                onChange={(event) =>
                  patchRow(row.id, { prefix: event.target.value })
                }
                value={row.prefix}
              />
              <Input
                aria-label={t(
                  "metaBusinessAgent.connectionEditor.credentials.keyValue",
                )}
                autoComplete="new-password"
                disabled={disabled}
                onChange={(event) =>
                  patchRow(row.id, { value: event.target.value })
                }
                placeholder={t(
                  "metaBusinessAgent.connectionEditor.credentials.newValue",
                )}
                type="password"
                value={row.value}
              />
              <Button
                aria-label={t(
                  "metaBusinessAgent.connectionEditor.credentials.removeKey",
                  {
                    position: index + 1,
                  },
                )}
                disabled={disabled || draft.apiKeyRows.length === 1}
                onClick={() =>
                  onChange({
                    ...draft,
                    apiKeyRows: draft.apiKeyRows.filter((r) => r.id !== row.id),
                  })
                }
                size="icon"
                type="button"
                variant="ghost"
              >
                <Trash2Icon />
              </Button>
            </div>
          ))}
          <Button
            className="self-start"
            disabled={disabled || draft.apiKeyRows.length >= MAX_API_KEY_ROWS}
            onClick={() =>
              onChange({
                ...draft,
                apiKeyRows: [...draft.apiKeyRows, emptyRow()],
              })
            }
            size="sm"
            type="button"
            variant="outline"
          >
            <PlusIcon />
            {t("metaBusinessAgent.connectionEditor.credentials.addKey")}
          </Button>
        </div>
      ) : null}
      {draft.kind === "oauthClientCredentials" ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="flex flex-col gap-1 sm:col-span-2">
            <Label htmlFor="mba-oauth-token-url">
              {t("metaBusinessAgent.connectionEditor.credentials.tokenUrl")}
            </Label>
            <Input
              disabled={disabled}
              id="mba-oauth-token-url"
              onChange={(event) => patchOauth({ tokenUrl: event.target.value })}
              value={draft.oauth.tokenUrl}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="mba-oauth-client-id">
              {t("metaBusinessAgent.connectionEditor.credentials.clientId")}
            </Label>
            <Input
              autoComplete="off"
              disabled={disabled}
              id="mba-oauth-client-id"
              onChange={(event) => patchOauth({ clientId: event.target.value })}
              value={draft.oauth.clientId}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="mba-oauth-client-secret">
              {t("metaBusinessAgent.connectionEditor.credentials.clientSecret")}
            </Label>
            <Input
              autoComplete="new-password"
              disabled={disabled}
              id="mba-oauth-client-secret"
              onChange={(event) =>
                patchOauth({ clientSecret: event.target.value })
              }
              type="password"
              value={draft.oauth.clientSecret}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="mba-oauth-scopes">
              {t("metaBusinessAgent.connectionEditor.credentials.scopes")}
            </Label>
            <Input
              disabled={disabled}
              id="mba-oauth-scopes"
              onChange={(event) => patchOauth({ scopes: event.target.value })}
              value={draft.oauth.scopes}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label>
              {t("metaBusinessAgent.connectionEditor.credentials.contentType")}
            </Label>
            <OptionSelect
              ariaLabel={t(
                "metaBusinessAgent.connectionEditor.credentials.contentType",
              )}
              className="w-full"
              disabled={disabled}
              onChange={(contentType) => patchOauth({ contentType })}
              options={contentTypeOptions}
              value={draft.oauth.contentType}
            />
          </div>
        </div>
      ) : null}
      {isReplacement && draft.kind === "apiKey" ? (
        <p className="text-amber-700 text-xs dark:text-amber-400" role="note">
          {t("metaBusinessAgent.connectionEditor.credentials.replaceWarning")}
        </p>
      ) : null}
      {isReplacement && draft.kind === "oauthClientCredentials" ? (
        <p className="text-amber-700 text-xs dark:text-amber-400" role="note">
          {t(
            "metaBusinessAgent.connectionEditor.credentials.replaceOauthWarning",
          )}
        </p>
      ) : null}
    </div>
  )
}
