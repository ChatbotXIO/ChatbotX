"use client"

import {
  contactLanguageOptions,
  contactTimezoneOptions,
  normalizeStoredTimezone,
  offsetFromStoredTimezone,
} from "@chatbotx.io/business/contact-locale"
import type {
  CustomFieldType,
  FillableContactKey,
} from "@chatbotx.io/database/partials"
import {
  channelTypes,
  customFieldTypes,
  FULL_NAME_MAX_LENGTH,
  fillableContactKeys,
} from "@chatbotx.io/database/partials"
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@chatbotx.io/ui/components/ui/avatar"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { CALL_CAPABLE_CHANNELS } from "@chatbotx.io/utils/channel"
import {
  DATE_FORMAT,
  type DatetimeDisplayFormatter,
  formatCustomFieldValueInTimeZone,
  isTemporalCustomFieldType,
  resolveTemporalCustomFieldFormValue,
} from "@chatbotx.io/utils/datetime"
import {
  AtSignIcon,
  ClockIcon,
  FingerprintIcon,
  IdCardIcon,
  LanguagesIcon,
  MegaphoneIcon,
  MessageSquareTextIcon,
  PhoneIcon,
  TextIcon,
  UserRoundIcon,
} from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { contactDisplayName } from "@/features/contacts/lib/contact-display-name"
import { RequestCallPermissionDialog } from "@/features/integration-whatsapp/calling/request-call-permission-dialog"
import { useOutboundCallMode } from "@/features/integration-whatsapp/calling/voip/use-outbound-call-mode"
import { useWhatsappCallStarter } from "@/features/integration-whatsapp/calling/voip/use-whatsapp-call-starter"
import { useOptionalWhatsappVoipCallContext } from "@/features/integration-whatsapp/calling/voip/whatsapp-voip-call-context"
import { useWorkspaceId } from "@/hooks/routing"
import { useChatStore } from "../chat/store/chat-store-provider"
import { getBrowserTimezone } from "../contact-filter/lib/timezone"
import type { ContactInboxResource } from "../contact-inboxes/schema/resource"
import { ContactCustomFieldManage } from "../custom-fields/contact-custom-field-manage"
import { formatCustomFieldDisplayValue } from "../custom-fields/lib/format-custom-field-display-value"
import { customFieldIconsMap } from "../custom-fields/provider/custom-field-hook"
import { useTimeDisplayFormat } from "../workspaces/provider/workspace-display-settings-provider"
import { MessagingWindowRow } from "./components/messaging-window-row"
import { EditContactField } from "./edit-contact-field"
import { useApplyUpdatedContact } from "./hooks/use-auto-refresh-contact-profile"
import { identityHint, resolveSourceIdentity } from "./lib/channel-identity"
import { toHttpUrl } from "./lib/http-url"
import {
  applyContactInboxProfile,
  buildScopedIdentityFields,
} from "./lib/scoped-identity-rows"
import { ResetContactCustomFieldsDialog } from "./reset-contact-custom-fields-dialog"
import type { GetContactResponse } from "./schema/query"
import type { ContactEditableField, ContactResource } from "./schema/resource"
import { useAvatarUrl } from "./utils"

const READ_ONLY_VALUE_CLASS =
  "inline-flex h-8 flex-1 items-center justify-start truncate rounded-md px-3 text-[12px]"

// Read-only field value: an external link when the field carries an `href`
// (e.g. the ad source URL), otherwise plain muted text.
function ReadOnlyFieldValue({
  href,
  children,
}: {
  href?: string | null
  children: React.ReactNode
}) {
  if (href) {
    return (
      <a
        className={`${READ_ONLY_VALUE_CLASS} text-primary underline hover:text-primary/80`}
        href={href}
        rel="noopener noreferrer"
        target="_blank"
      >
        {children}
      </a>
    )
  }
  return (
    <div className={`${READ_ONLY_VALUE_CLASS} text-muted-foreground`}>
      {children}
    </div>
  )
}

/**
 * The label column of a field row. It is a third of a narrow panel, so a long
 * label (or a long translation of one) is cut: hovering it shows the whole
 * label and, for an acronym such as BSUID, what it stands for. A label with a
 * meaning also takes keyboard focus, since that text is not on screen.
 */
function FieldLabel({
  description,
  icon: Icon,
  label,
}: Pick<ContactEditableField, "description" | "icon" | "label">) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            className="flex min-w-0 basis-1/3 items-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            tabIndex={description ? 0 : undefined}
          >
            <Icon aria-hidden className="size-4 shrink-0" />
            <div className="flex-1 truncate dark:text-gray-400">{label}</div>
          </div>
        }
      />
      <TooltipContent align="start" side="left">
        {description ? `${label}: ${description}` : label}
      </TooltipContent>
    </Tooltip>
  )
}

const formatGender = (
  gender: string | null | undefined,
  t: (key: string) => string,
) => {
  switch (gender) {
    case "male":
    case "female":
    case "unknown":
      return t(`fields.gender.${gender}`)
    default:
      return gender
  }
}

const formatTimezoneOffset = (timezone: string | null | undefined) => {
  const offset = offsetFromStoredTimezone(timezone)
  if (!offset) {
    return null
  }

  return offset.startsWith("-") || offset.startsWith("+")
    ? `UTC${offset}`
    : `UTC+${offset}`
}

const formatTimezoneLabel = (timezone: string | null | undefined) => {
  const normalizedTimezone = normalizeStoredTimezone(timezone)
  if (!normalizedTimezone) {
    return normalizedTimezone
  }

  const offsetLabel = formatTimezoneOffset(normalizedTimezone)
  return offsetLabel
    ? `${normalizedTimezone} (${offsetLabel})`
    : normalizedTimezone
}

const timezoneOptions = contactTimezoneOptions.map((option) => ({
  label: formatTimezoneLabel(option.value) ?? option.label,
  value: option.value,
}))

const getLanguageLabel = (
  language: string | null | undefined,
  t: (key: string) => string,
) => {
  const option = contactLanguageOptions.find((item) => item.value === language)
  return option ? t(option.labelKey) : language
}

const buildSourceIdField = (
  contactInbox: ContactInboxResource | undefined,
  t: (key: string) => string,
): ContactEditableField[] => {
  const identity = resolveSourceIdentity(contactInbox)
  if (!identity) {
    return []
  }
  return [
    {
      key: "sourceId",
      icon: FingerprintIcon,
      label: t(identity.labelKey),
      description: identityHint(identity.labelKey, t),
      value: identity.value,
      type: "shortText",
      readOnly: true,
    },
  ]
}

/**
 * Standalone per number so resolve/mount hooks only run for a number the
 * agent committed to. autoTrigger mode mounts only after picker selection
 * and fires the action with no control of its own. The picker itself never
 * renders a starter/dialog inside DropdownMenuContent, so close-on-click +
 * portal-unmount can't tear a dialog down mid-click.
 */
function ContactPanelCallEntry({
  autoTrigger,
  contactInboxId,
  inboxId,
  contactName,
  conversationId,
}: {
  autoTrigger?: boolean
  contactInboxId: string
  /**
   * The picked ContactInbox's inboxId — pins RequestCallPermissionDialog's send
   * to the number the agent actually picked. Without it, the action falls back
   * to any WhatsApp ContactInbox of the contact, which can send from the wrong
   * business number.
   */
  inboxId: string
  contactName?: string | null
  conversationId: string
}) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  // Read directly rather than via starter.voipCallContext (which needs
  // outboundCallMode first) so the mode query itself can be gated on it —
  // calling disabled for this workspace/member must never fire the action.
  const voipCallContext = useOptionalWhatsappVoipCallContext()
  const outboundCallModeQuery = useOutboundCallMode(
    workspaceId,
    conversationId,
    contactInboxId,
    { enabled: Boolean(voipCallContext) },
  )
  const starter = useWhatsappCallStarter({
    conversationId,
    contactInboxId,
    contactName,
    outboundCallMode: outboundCallModeQuery.data,
  })
  const needsPermissionRequest = starter.isVoipMode && !starter.canDialDirectly
  const hasAutoTriggeredRef = useRef(false)

  useEffect(() => {
    if (
      !(autoTrigger && voipCallContext) ||
      starter.isResolvingMode ||
      hasAutoTriggeredRef.current
    ) {
      return
    }
    hasAutoTriggeredRef.current = true
    // A number needing permission first renders RequestCallPermissionDialog
    // auto-opened below instead — dialing it would only bounce back with a
    // needsPermission alert.
    if (!needsPermissionRequest) {
      starter.handleClick()
    }
  }, [
    autoTrigger,
    voipCallContext,
    starter.isResolvingMode,
    starter.handleClick,
    needsPermissionRequest,
  ])

  // The mode query never surfaces feedback on its own (retries are off, so it
  // would sit resolving forever). Access denial no longer reaches here as a
  // thrown error — it's ordinary data handled by the shared starter's mode:
  // none path. What's left is the generic failure case (network failure,
  // unexpected throw), so any resolve error gets the same generic toast without
  // a string compare. Not gated on autoTrigger either, since that left the
  // button permanently disabled with no feedback.
  useEffect(() => {
    if (!outboundCallModeQuery.isError) {
      return
    }
    toast.error(t("whatsapp.calls.outbound.callFailed"))
  }, [outboundCallModeQuery.isError, t])

  // Calling disabled for this workspace/member — no control at all, same as
  // every other call trigger.
  if (!voipCallContext) {
    return null
  }

  if (starter.isResolvingMode) {
    if (outboundCallModeQuery.isError) {
      // A resolve failure never retries (a 403 never succeeds on retry), so
      // outboundCallMode would otherwise stay undefined and the button disabled
      // forever. Render it enabled instead; a click re-shows the failure toast.
      return autoTrigger ? null : (
        <Button
          aria-label={t("whatsapp.calls.startCall")}
          onClick={() => toast.error(t("whatsapp.calls.outbound.callFailed"))}
          size="icon"
          type="button"
          variant="ghost"
        >
          <PhoneIcon aria-hidden />
        </Button>
      )
    }
    return autoTrigger ? null : (
      <Button
        aria-label={t("whatsapp.calls.startCall")}
        disabled
        size="icon"
        type="button"
        variant="ghost"
      >
        <PhoneIcon aria-hidden />
      </Button>
    )
  }

  if (needsPermissionRequest) {
    return (
      <RequestCallPermissionDialog
        conversationId={conversationId}
        defaultOpen={autoTrigger}
        inboxId={inboxId}
        workspaceId={workspaceId}
      >
        <Button
          aria-label={t("whatsapp.calls.permissionRequestTitle")}
          className={autoTrigger ? "sr-only" : undefined}
          size="icon"
          type="button"
          variant="ghost"
        >
          <PhoneIcon aria-hidden />
        </Button>
      </RequestCallPermissionDialog>
    )
  }

  return (
    <>
      {!autoTrigger && (
        <Button
          aria-label={t("whatsapp.calls.startCall")}
          disabled={starter.isDialing || starter.isResolvingMode}
          onClick={starter.handleClick}
          size="icon"
          type="button"
          variant="ghost"
        >
          <PhoneIcon aria-hidden />
        </Button>
      )}
      {starter.dialogs}
    </>
  )
}

export const ContactDetail = ({
  activeConversationId,
  canViewEmailAndPhone,
  contact,
  onCustomFieldsReset = () => undefined,
}: {
  activeConversationId: string | null
  /** Without it the email and phone rows are left out: their values are hidden, and an empty row would invite overwriting them. */
  canViewEmailAndPhone: boolean
  contact: GetContactResponse | null
  onCustomFieldsReset?: () => void
}) => {
  const t = useTranslations()
  const formatter = useFormatter()
  const formatNumber = useCallback(
    (value: number) => formatter.number(value),
    [formatter],
  )

  const workspaceId = useWorkspaceId()
  const { conversations } = useChatStore((state) => state)
  const applyUpdatedContact = useApplyUpdatedContact()
  const avatarUrl = useAvatarUrl(contact)
  const [timezone, setTimezone] = useState("UTC")
  const { formatClock } = useTimeDisplayFormat()
  // Date part as stored (`yyyy-MM-dd`), time part in the workspace clock
  // format, both in the field's timezone.
  const formatDatetime = useCallback<DatetimeDisplayFormatter>(
    (instant, fieldTimezone) =>
      formatClock(instant, {
        datePattern: DATE_FORMAT,
        withSeconds: true,
        timeZone: fieldTimezone,
      }),
    [formatClock],
  )

  // The contact panel's call control: every contactInbox of this conversation's
  // contact on a channel that can carry calls, in list order. 0 → no control; 1
  // → direct-dial button; 2+ → a picker.
  const activeConversationForCall = conversations.find(
    (conversation) => conversation.id === activeConversationId,
  )
  const callableContactInboxes =
    activeConversationForCall?.contactInboxes.filter((contactInbox) =>
      CALL_CAPABLE_CHANNELS.some((channel) => channel === contactInbox.channel),
    ) ?? []
  // Instagram handle shown under the avatar; absent when the contact has no
  // Instagram inbox or the handle was never captured.
  const instagramUsername =
    activeConversationForCall?.contactInboxes.find(
      (contactInbox) =>
        contactInbox.channel === channelTypes.enum.instagram &&
        contactInbox.sourceUsername,
    )?.sourceUsername ?? null
  // Destructured behind the length check above so a single-number conversation
  // can never dial an empty-string contactInboxId.
  const [soleCallableContactInbox] =
    callableContactInboxes.length === 1 ? callableContactInboxes : []

  // The picker's committed selection — a token alongside the id so re-picking
  // the same row still remounts ContactPanelCallEntry and re-fires its auto-
  // trigger. inboxId is captured at pick time so RequestCallPermissionDialog
  // pins to the exact number picked instead of re-deriving it later.
  const [callSelection, setCallSelection] = useState<{
    contactInboxId: string
    inboxId: string
    token: number
  } | null>(null)

  // A stale selection from a prior conversation must never carry over — it
  // would resolve a foreign contactInbox against the newly active conversation.
  // Reset during render (React's "adjusting state when a prop changes"
  // pattern), not in an effect, so the stale combination is never even passed
  // down for one render.
  const [callSelectionConversationId, setCallSelectionConversationId] =
    useState(activeConversationId)
  if (activeConversationId !== callSelectionConversationId) {
    setCallSelectionConversationId(activeConversationId)
    setCallSelection(null)
  }

  const [selectedField, setSelectedField] =
    useState<ContactEditableField | null>(null)
  const [selectedFieldAnchor, setSelectedFieldAnchor] =
    useState<HTMLElement | null>(null)

  const openFieldEditor = (
    field: ContactEditableField,
    anchorElement: HTMLElement,
  ) => {
    setSelectedFieldAnchor(anchorElement)
    setSelectedField(field)
  }

  const closeFieldEditor = () => {
    setSelectedField(null)
    setSelectedFieldAnchor(null)
  }

  const [contactFields, setContactFields] = useState<ContactEditableField[]>([])

  useEffect(() => {
    setTimezone(getBrowserTimezone())
  }, [])

  const genderOptions = useMemo(
    () => [
      { label: t("fields.gender.male"), value: "male" },
      { label: t("fields.gender.female"), value: "female" },
      { label: t("fields.gender.unknown"), value: "unknown" },
    ],
    [t],
  )

  const languageOptions = useMemo(
    () =>
      contactLanguageOptions.map((option) => ({
        label: t(option.labelKey),
        value: option.value,
      })),
    [t],
  )

  const getContactFieldDisplayValue = (
    key: string,
    value: string,
    type: CustomFieldType,
  ) => {
    switch (key) {
      case "language":
        return getLanguageLabel(value, t)
      case "gender":
        return formatGender(value, t)
      case "timezone":
        return formatTimezoneLabel(value)
      default:
        return formatCustomFieldDisplayValue(
          type,
          value,
          timezone,
          {
            false: t("fields.boolean.false"),
            true: t("fields.boolean.true"),
          },
          formatDatetime,
        )
    }
  }

  const handleCustomFieldDeleted = (customFieldId: string) => {
    setContactFields((previous) =>
      previous.filter((field) => field.key !== customFieldId),
    )
  }

  // Reset clears every custom-field VALUE, so every custom-field row goes away
  // — same as deleting them one by one. Keyed on the row flag, not on
  // `contact.customFields`: a field added and saved in this session is not in
  // the cached contact yet, but its value is in the database and must reset.
  const handleCustomFieldsReset = () => {
    setContactFields((previous) =>
      previous.filter((field) => !field.isCustomField),
    )
    onCustomFieldsReset()
  }

  const handleCustomFieldUpdated = (
    fieldKey: string,
    value: string,
    storedContact?: ContactResource,
  ) => {
    // The save can answer after the member opened another contact: the panel's
    // rows belong to the contact on screen, the saved contact to whichever one
    // was edited.
    if (!storedContact || storedContact.id === contact?.id) {
      setContactFields((previous) =>
        previous.map((field) =>
          field.key === fieldKey
            ? {
                ...field,
                formValue: value,
                value: isTemporalCustomFieldType(field.type)
                  ? formatCustomFieldValueInTimeZone(
                      field.type,
                      value,
                      timezone,
                      formatDatetime,
                    )
                  : getContactFieldDisplayValue(fieldKey, value, field.type),
              }
            : field,
        ),
      )
    }
    // Only the contact's own columns live on ContactResource /
    // conversation.contact — arbitrary custom fields are stored separately and
    // never read from the chat store. The saved contact is shown everywhere at
    // once, with the name the database computed: a first or last name edit
    // changes the full name too, and the typed value alone would not show it.
    if (
      storedContact &&
      (fillableContactKeys.includes(fieldKey as FillableContactKey) ||
        fieldKey === "fullName")
    ) {
      applyUpdatedContact({
        contactId: storedContact.id,
        contact: storedContact,
      })
    }
  }

  const handleChooseCustomField = (field: {
    id: string
    name: string
    type: CustomFieldType
  }) => {
    setContactFields((previous) => [
      ...previous,
      {
        key: field.id,
        icon: customFieldIconsMap[field.type],
        label: field.name,
        value: "",
        type: field.type,
        isCustomField: true,
      },
    ])
  }

  useEffect(() => {
    if (activeConversationId) {
      const conversation = conversations.find(
        (item) => item.id === activeConversationId,
      )

      if (conversation?.contact) {
        const activeContactInbox = conversation.contactInboxes[0]
        // The ad the contact clicked from (any ad-attributed inbox), shown as
        // a link under the channel identity rows. Guarded to http(s) so a
        // non-navigable / `javascript:` referral value never becomes an anchor
        // href.
        const rawAdSourceUrl =
          conversation.contactInboxes.find(
            (contactInbox) => contactInbox.adReferral?.sourceUrl,
          )?.adReferral?.sourceUrl ??
          conversation.contactInboxes.find(
            (contactInbox) => contactInbox.tiktokAdReferral?.sourceUrl,
          )?.tiktokAdReferral?.sourceUrl
        const adSourceUrl = toHttpUrl(rawAdSourceUrl)
        const tmpContactFields: ContactEditableField[] = [
          {
            key: "contactId",
            icon: IdCardIcon,
            label: t("fields.contactId.label"),
            value: conversation.contact.id,
            type: "shortText",
            readOnly: true,
          },
          ...buildSourceIdField(activeContactInbox, t),
          ...buildScopedIdentityFields(
            applyContactInboxProfile(
              activeContactInbox,
              contact?.contactInboxProfiles,
            ),
            { t, formatNumber },
          ),
          ...(adSourceUrl
            ? [
                {
                  key: "adSource",
                  icon: MegaphoneIcon,
                  label: t("fields.adSource.label"),
                  value: adSourceUrl,
                  href: adSourceUrl,
                  type: "shortText" as const,
                  readOnly: true,
                },
              ]
            : []),
          {
            key: "smsOptIn",
            icon: MessageSquareTextIcon,
            label: t("fields.smsOptIn.label"),
            value: conversation.contact.smsOptIn
              ? t("condition.yes")
              : t("condition.no"),
            type: "shortText",
            readOnly: true,
          },
          {
            key: "language",
            icon: LanguagesIcon,
            label: t("fields.language.label"),
            value: getLanguageLabel(activeContactInbox?.language, t),
            formValue: activeContactInbox?.language,
            contactInboxId: activeContactInbox?.id,
            options: languageOptions,
            type: "shortText",
          },
          {
            key: "gender",
            icon: UserRoundIcon,
            label: t("fields.gender.label"),
            value: formatGender(conversation.contact.gender, t),
            formValue: conversation.contact.gender,
            options: genderOptions,
            type: "shortText",
          },
          {
            key: "timezone",
            icon: ClockIcon,
            label: t("fields.timezone.label"),
            value: formatTimezoneLabel(conversation.contact.timezone),
            formValue:
              normalizeStoredTimezone(conversation.contact.timezone) ??
              conversation.contact.timezone,
            options: timezoneOptions,
            type: "shortText",
          },
          ...(canViewEmailAndPhone
            ? [
                {
                  key: "email",
                  icon: AtSignIcon,
                  label: t("fields.email.label"),
                  value: conversation.contact.email,
                  type: "shortText" as const,
                },
              ]
            : []),
          {
            key: "fullName",
            icon: TextIcon,
            label: t("fields.fullName.label"),
            value: conversation.contact.fullName,
            hint: t("fields.fullName.hint"),
            maxLength: FULL_NAME_MAX_LENGTH,
            type: "shortText",
          },
          {
            key: "firstName",
            icon: TextIcon,
            label: t("fields.firstName.label"),
            value: conversation.contact.firstName,
            type: "shortText",
          },
          {
            key: "lastName",
            icon: TextIcon,
            label: t("fields.lastName.label"),
            value: conversation.contact.lastName,
            type: "shortText",
          },
          ...(canViewEmailAndPhone
            ? [
                {
                  key: "phoneNumber",
                  icon: PhoneIcon,
                  label: t("fields.phoneNumber.label"),
                  value: conversation.contact.phoneNumber,
                  type: "shortText" as const,
                },
              ]
            : []),
        ]

        for (const contactCustomField of contact?.customFields ?? []) {
          const parsedType = customFieldTypes.safeParse(contactCustomField.type)
          if (!parsedType.success) {
            continue
          }
          const type = parsedType.data
          tmpContactFields.push({
            key: contactCustomField.id,
            icon: customFieldIconsMap[type],
            label: contactCustomField.name,
            value: formatCustomFieldDisplayValue(
              type,
              contactCustomField.value,
              timezone,
              {
                false: t("fields.boolean.false"),
                true: t("fields.boolean.true"),
              },
              formatDatetime,
            ),
            formValue: isTemporalCustomFieldType(type)
              ? resolveTemporalCustomFieldFormValue(
                  type,
                  contactCustomField.value,
                )
              : contactCustomField.value,
            type,
            isCustomField: true,
          })
        }

        setContactFields(tmpContactFields)
      } else {
        setContactFields([])
      }
    } else {
      setContactFields([])
    }
  }, [
    activeConversationId,
    canViewEmailAndPhone,
    conversations,
    contact,
    genderOptions,
    languageOptions,
    timezone,
    formatDatetime,
    t,
    formatNumber,
  ])

  return contact ? (
    <div className="flex flex-col">
      <div className="my-5 flex flex-col items-center gap-2">
        <Avatar className="size-24">
          <AvatarImage
            alt={contact.firstName ?? ""}
            className="object-cover"
            src={avatarUrl}
          />
          <AvatarFallback>NA</AvatarFallback>
        </Avatar>
        {instagramUsername && (
          <a
            className="mt-1 text-muted-foreground text-sm hover:text-foreground hover:underline"
            href={`https://www.instagram.com/${encodeURIComponent(instagramUsername)}`}
            rel="noopener noreferrer"
            target="_blank"
          >
            @{instagramUsername}
          </a>
        )}
      </div>
      {activeConversationForCall && soleCallableContactInbox && (
        <div className="mb-3 flex justify-center">
          <ContactPanelCallEntry
            contactInboxId={soleCallableContactInbox.id}
            contactName={contactDisplayName(contact)}
            conversationId={activeConversationForCall.id}
            inboxId={soleCallableContactInbox.inboxId}
          />
        </div>
      )}
      {activeConversationForCall && callableContactInboxes.length > 1 && (
        <div className="mb-3 flex justify-center">
          {/* A pure selector — it renders no starter/dialogs of its own,
           * so base-ui's close-on-click + portal-unmount can never tear
           * one down mid-click (HIGH-2). Picking a row only commits a
           * selection; `ContactPanelCallEntry` below (mounted OUTSIDE
           * this popup, keyed by the selection) owns dialing it. */}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={t("whatsapp.calls.startCall")}
                  size="icon"
                  type="button"
                  variant="ghost"
                >
                  <PhoneIcon aria-hidden />
                </Button>
              }
            />
            <DropdownMenuContent align="center">
              {callableContactInboxes.map((contactInbox) => (
                <DropdownMenuItem
                  key={contactInbox.id}
                  onClick={() =>
                    setCallSelection((previous) => ({
                      contactInboxId: contactInbox.id,
                      inboxId: contactInbox.inboxId,
                      token: (previous?.token ?? 0) + 1,
                    }))
                  }
                >
                  <PhoneIcon aria-hidden className="size-3.5" />
                  {contactInbox.inbox.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {callSelection && (
            <ContactPanelCallEntry
              autoTrigger
              contactInboxId={callSelection.contactInboxId}
              contactName={contactDisplayName(contact)}
              conversationId={activeConversationForCall.id}
              inboxId={callSelection.inboxId}
              key={`${callSelection.contactInboxId}-${callSelection.token}`}
            />
          )}
        </div>
      )}
      <div className="flex flex-col gap-1 font-medium text-[12px] text-gray-600">
        {activeConversationForCall?.contactInboxes[0] && (
          <MessagingWindowRow
            channel={activeConversationForCall.contactInboxes[0].channel}
            lastIncomingMessageAt={
              activeConversationForCall.contactInboxes[0].lastIncomingMessageAt
            }
            sourceId={activeConversationForCall.sourceId}
          />
        )}
        {contactFields.map((editable) => {
          const fieldValue =
            editable.value && editable.value.length > 0 ? (
              <span className="truncate dark:text-white">{editable.value}</span>
            ) : (
              <span className="italic">
                {editable.readOnly ? "--" : `-- ${t("actions.clickToEdit")} --`}
              </span>
            )

          return (
            <div className="flex w-full items-center gap-1" key={editable.key}>
              <FieldLabel
                description={editable.description}
                icon={editable.icon}
                label={editable.label}
              />

              {editable.readOnly ? (
                <ReadOnlyFieldValue href={editable.href}>
                  {fieldValue}
                </ReadOnlyFieldValue>
              ) : (
                <Button
                  className="flex-1 justify-start truncate text-[12px]"
                  onClick={(event) =>
                    openFieldEditor(editable, event.currentTarget)
                  }
                  size="sm"
                  variant="ghost"
                >
                  {fieldValue}
                </Button>
              )}
            </div>
          )
        })}
        <div className="flex items-center justify-between gap-6">
          <ContactCustomFieldManage
            disabledIds={contactFields.map((field) => field.key)}
            onChooseCustomField={handleChooseCustomField}
            workspaceId={workspaceId}
          />
          <ResetContactCustomFieldsDialog
            contactId={contact.id}
            disabled={!contactFields.some((field) => field.isCustomField)}
            onSuccess={handleCustomFieldsReset}
            workspaceId={workspaceId}
          />
        </div>
      </div>

      <EditContactField
        anchor={selectedFieldAnchor}
        contactId={contact.id}
        onDeleted={handleCustomFieldDeleted}
        onOpenChange={(open) => {
          if (!open) {
            closeFieldEditor()
          }
        }}
        onUpdated={handleCustomFieldUpdated}
        open={Boolean(selectedField)}
        targetField={selectedField}
        workspaceId={workspaceId}
      />
    </div>
  ) : null
}
