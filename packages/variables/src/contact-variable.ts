import { workspaceService } from "@chatbotx.io/business"
import {
  isAppointmentTokenVariable,
  isShortLinkVariable,
  resolveAppointmentTokenVariable,
  resolveShortLinkVariable,
} from "@chatbotx.io/business/short-link"
import { db } from "@chatbotx.io/database/client"
import {
  type SystemFieldType,
  systemFieldTypes,
} from "@chatbotx.io/database/partials"
import type {
  ContactInboxModel,
  ContactModel,
  ConversationModel,
  WorkspaceModel,
} from "@chatbotx.io/database/types"
import {
  FieldReferenceKind,
  parseFieldReference,
} from "@chatbotx.io/flow-config"
import { loadBotFields } from "./bot-field-variable-resolver"
import { isCouponVariable, resolveCouponVariable } from "./coupon-variable"
import { logger } from "./logger"
import {
  createContactPipelineItemsLoader,
  isPipelineVariable,
  resolvePipelineVariable,
} from "./pipeline-variable"
import {
  createPostCommentLoader,
  isPostCommentVariable,
  resolvePostCommentVariable,
} from "./post-comment-variable"
import type {
  ContactCustomFieldValue,
  PostCommentVariableRef,
  ReplaceVariableProps,
} from "./schema"
import {
  extractVariables,
  getContactTimezone,
  getSystemFieldValue,
  interpolate,
  RAW_CUSTOM_FIELD_VARIABLE_PREFIX,
  renderCustomFieldValue,
  toRawCustomFieldName,
} from "./utils"

type VariableResolver = {
  readonly matches: (variable: string, context: ReplaceVariableProps) => boolean
  readonly resolve: (
    variable: string,
    context: ReplaceVariableProps,
    timezone: string | null,
  ) => Promise<string> | string
}

const systemFieldResolver: VariableResolver = {
  matches: (variable) =>
    systemFieldTypes.options.includes(variable as SystemFieldType),
  resolve: async (variable, context) =>
    (await getSystemFieldValue(context, variable as SystemFieldType)) ?? "",
}

const rawCustomFieldResolver: VariableResolver = {
  matches: (variable, context) =>
    variable.startsWith(RAW_CUSTOM_FIELD_VARIABLE_PREFIX) &&
    context.customFieldsMap.has(toRawCustomFieldName(variable)),
  resolve: (variable, context) =>
    context.customFieldsMap.get(toRawCustomFieldName(variable))?.value ?? "",
}

const customFieldResolver: VariableResolver = {
  matches: (variable, context) => context.customFieldsMap.has(variable),
  resolve: (variable, context, timezone) => {
    const fieldValue = context.customFieldsMap.get(variable)
    return fieldValue
      ? renderCustomFieldValue(fieldValue.type, fieldValue.value, timezone)
      : ""
  },
}

// Bot fields (Account Fields) are workspace-level, referenced by the
// `bot_field:<id>` token (see `@chatbotx.io/flow-config`'s
// `parseFieldReference`/`formatBotFieldReference`) rather than by name, so
// they never collide with a contact custom field of the same name. `matches`
// requires the id to actually be present in `botFieldsMap` — mirroring
// `customFieldResolver` — so a deleted/unknown bot field id is left as
// literal `{{bot_field:<id>}}` text, exactly like an unknown custom field
// name today.
const botFieldResolver: VariableResolver = {
  matches: (variable, context) => {
    const parsed = parseFieldReference(variable)
    return (
      parsed.kind === FieldReferenceKind.botField &&
      Boolean(context.botFieldsMap?.has(parsed.id))
    )
  },
  resolve: (variable, context, timezone) => {
    const parsed = parseFieldReference(variable)
    if (parsed.kind !== FieldReferenceKind.botField) {
      return ""
    }
    const fieldValue = context.botFieldsMap?.get(parsed.id)
    return fieldValue
      ? renderCustomFieldValue(
          fieldValue.type,
          fieldValue.value ?? "",
          timezone,
        )
      : ""
  },
}

const couponResolver: VariableResolver = {
  matches: (variable) => isCouponVariable(variable),
  resolve: async (variable, context) =>
    await resolveCouponVariable(context, variable),
}

const pipelineResolver: VariableResolver = {
  matches: (variable) => isPipelineVariable(variable),
  resolve: async (variable, context, timezone) =>
    await resolvePipelineVariable(context, variable, timezone),
}

// Run-scoped: a post-comment trigger run (or a flow it started) carries the
// comment; everywhere else these render empty, never a "latest post".
const postCommentResolver: VariableResolver = {
  matches: (variable) => isPostCommentVariable(variable),
  resolve: async (variable, context, timezone) =>
    await resolvePostCommentVariable(context, variable, timezone),
}

// `{{leaderboard_code:<id>}}` / `{{minigame_code:<id>}}` / `{{mini_app_code:<id>}}`:
// the contact's short personal link code (`/lb/`, `/mg/`, `/ma/`), issued for
// the channel the message goes out on.
const shortLinkResolver: VariableResolver = {
  matches: (variable) => isShortLinkVariable(variable),
  resolve: async (variable, context) =>
    await resolveShortLinkVariable({
      variable,
      workspaceId: context.contact.workspaceId,
      contactId: context.contact.id,
      contactInboxId: context.contactInbox?.id ?? null,
    }),
}

// `{{appointment_token:<calendarId>}}`: the booking token of a full booking
// link (`/booking/picker?token=…`), signed for the contact at send time.
const appointmentTokenResolver: VariableResolver = {
  matches: (variable) => isAppointmentTokenVariable(variable),
  resolve: async (variable, context) =>
    await resolveAppointmentTokenVariable({
      variable,
      workspaceId: context.contact.workspaceId,
      contactId: context.contact.id,
      contactInboxId: context.contactInbox?.id ?? null,
    }),
}

const variableResolvers = [
  systemFieldResolver,
  rawCustomFieldResolver,
  botFieldResolver,
  customFieldResolver,
  pipelineResolver,
  postCommentResolver,
  couponResolver,
  shortLinkResolver,
  appointmentTokenResolver,
] as const satisfies readonly VariableResolver[]

type GetAllProps = {
  contactId: string
  /** `null` when the contact has no inbox: inbox-based variables then resolve empty. */
  contactInbox: ContactInboxModel | string | null
  conversation?: ConversationModel | null
  appointmentId?: string
  sentByUserId?: string
  /** The comment a post-comment trigger run is about, for `{{post.*}}` / `{{comment.*}}`. */
  postComment?: PostCommentVariableRef
  workspace?: WorkspaceModel
}

const loadContact = async (contactId: string): Promise<ContactModel> => {
  const contact = await db.query.contactModel.findFirst({
    where: { id: contactId },
  })

  if (!contact) {
    logger.error(`Contact ${contactId} not found`)
    throw new Error("Contact not found")
  }

  return contact
}

const loadInbox = async (
  contactInbox: ContactInboxModel | string | null,
): Promise<ContactInboxModel | null> => {
  if (contactInbox === null || typeof contactInbox !== "string") {
    return contactInbox
  }

  return (
    (await db.query.contactInboxModel.findFirst({
      where: { id: contactInbox },
    })) ?? null
  )
}

const loadWorkspace = async (input: {
  contact: ContactModel
  workspace?: WorkspaceModel
}): Promise<WorkspaceModel | null> => {
  if (input.workspace) {
    return input.workspace
  }

  return (
    (await workspaceService.find({
      where: { id: input.contact.workspaceId },
    })) ?? null
  )
}

const loadFields = async (
  contactId: string,
): Promise<Map<string, ContactCustomFieldValue>> => {
  const rows = await db.query.contactCustomFieldModel.findMany({
    where: { contactId },
    with: { customField: true },
  })

  return new Map(
    rows.map((row) => [
      row.customField.name,
      {
        key: row.customField.name,
        type: row.customField.type,
        value: row.value,
        description: row.customField.description ?? "",
      },
    ]),
  )
}

export const contactVariableService = {
  getAll: async (input: GetAllProps): Promise<ReplaceVariableProps> => {
    const [contact, contactInbox, customFieldsMap] = await Promise.all([
      loadContact(input.contactId),
      loadInbox(input.contactInbox),
      loadFields(input.contactId),
    ])
    const [workspace, botFieldsMap] = await Promise.all([
      loadWorkspace({
        contact,
        workspace: input.workspace,
      }),
      loadBotFields(contact.workspaceId),
    ])

    return {
      contact,
      contactInbox,
      conversation: input.conversation ?? null,
      appointmentId: input.appointmentId,
      sentByUserId: input.sentByUserId,
      customFieldsMap,
      botFieldsMap,
      workspace,
      pipelineItems: createContactPipelineItemsLoader(contact),
      ...(input.postComment
        ? {
            postComment: createPostCommentLoader(
              contact.workspaceId,
              input.postComment,
            ),
          }
        : {}),
    }
  },

  replaceAll: async (props: {
    text: string
    variables: ReplaceVariableProps
    /** Escapes each resolved value before it is put into `text`. */
    escapeValue?: (value: string) => string
  }): Promise<string> => {
    const { variables, text, escapeValue } = props
    // Temporal custom fields render in the contact's timezone, falling back to
    // the workspace timezone (then UTC) — an outgoing message should read in the
    // recipient's local time when we know it. See getContactTimezone.
    const renderTimezone = getContactTimezone(variables)

    try {
      const mapping: Record<string, string> = {}
      const names = extractVariables(text)
      const context = variables
      for (const variable of names) {
        const resolver = variableResolvers.find((candidate) =>
          candidate.matches(variable, context),
        )
        if (resolver) {
          const value = await resolver.resolve(
            variable,
            context,
            renderTimezone,
          )
          mapping[variable] = escapeValue ? escapeValue(value) : value
        }
      }

      // Prose: "Anh vui lòng…" opening a sentence, "Xin chào anh" inside one.
      return interpolate(text, mapping, { sentenceCase: true })
    } catch (error) {
      const message = "Unable to render custom fields to message"
      logger.error(error, message)

      throw new Error(message)
    }
  },
}
