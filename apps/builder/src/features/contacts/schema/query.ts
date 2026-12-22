import {
  BOUNDED_COUNT_CAP,
  broadcastAudienceRangeSchema,
  broadcastSubactions,
  channelTypes,
  countModes,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString, zodBigintIdAsString } from "@chatbotx.io/utils"
import z from "zod"
import { inboxTeamResource } from "@/enterprise/features/inbox-teams/schema/resource"
import { contactFilterCriteriaSchema } from "@/features/contact-filter/schema"
import {
  contactInboxLastMessageAt,
  contactInboxResource,
} from "@/features/contact-inboxes/schema/resource"
import { conversationResource } from "@/features/conversations/schema/resource"
import { inboxResource } from "@/features/inboxes/schema/resource"
import { tagResource } from "@/features/tags/schema/resource"
import { userResource } from "@/features/users/schema/resource"
import { basePaginationRequest } from "@/lib/pagination"
import {
  contactCustomFieldResource,
  publicContactCustomFieldResource,
} from "./contact-custom-field"
import { contactNoteResource } from "./contact-note"
import { contactResource } from "./resource"

/** Same as contact filter payload (strict discriminated `conditions`). */
export const contactFilterSchema = contactFilterCriteriaSchema

const parseContactFilterSearchParam = (value: unknown) => {
  if (typeof value !== "string") {
    return value
  }

  try {
    const parsed = contactFilterCriteriaSchema.safeParse(JSON.parse(value))
    return parsed.success ? parsed.data : undefined
  } catch {
    return
  }
}

export type {
  ContactFilterCondition,
  ContactFilterCriteria,
  ContactFilterRequest,
} from "@/features/contact-filter/schema"
export {
  contactFilterRequest,
  singleContactFilterConditionSchema,
} from "@/features/contact-filter/schema"

export const listContactsRequest = basePaginationRequest.extend({
  keyword: z
    .string()
    .max(200)
    .optional()
    .describe(
      "Case-insensitive match against the contact's name, email, or phone. A multi-word keyword matches when every word appears in the first or last name, in any order (max 6 words).",
    ),
  workspaceId: zodBigintAsString(),
  contactFilter: z.preprocess(
    parseContactFilterSearchParam,
    contactFilterCriteriaSchema
      .optional()
      .describe(
        "Structured filter for advanced matching beyond `keyword`. See `contacts.listFilterFields` for the field/operator reference.",
      ),
  ),
  channels: z
    .array(channelTypes)
    .optional()
    .describe(
      "Restrict to contacts with at least one inbox on one of these channels.",
    ),
  integrationWhatsappId: zodBigintAsString()
    .optional()
    .describe(
      "Restrict to contacts reachable via this WhatsApp integration id.",
    ),
  integrationMessengerId: zodBigintAsString()
    .optional()
    .describe(
      "Restrict to contacts reachable via this Messenger integration id.",
    ),
  inboxIds: z
    .array(zodBigintAsString())
    .optional()
    .describe(
      "Restrict to contacts with at least one conversation in one of these inbox ids.",
    ),
  subaction: broadcastSubactions
    .optional()
    .describe("Broadcast recipient sub-action filter."),
})
export type ListContactsRequest = z.infer<typeof listContactsRequest>

/** Opt-in capped counting, shared by every count endpoint. */
export const countModeRequestShape = {
  countMode: countModes
    .optional()
    .describe(
      `\`exact\` (default) counts every match and answers 503 \`countTimeout\` if that takes too long. \`bounded\` stops at ${BOUNDED_COUNT_CAP} and sets \`totalCountCapped\`, so \`total\` is then a lower bound.`,
    ),
}

export const countContactsRequest = listContactsRequest.extend(
  countModeRequestShape,
)
export type CountContactsRequest = z.infer<typeof countContactsRequest>

export const countResultShape = {
  totalCountCapped: z
    .boolean()
    .optional()
    .describe(
      "True when `countMode` was `bounded` and the count stopped at `countCap`; `total` is then a lower bound.",
    ),
  countCap: z
    .number()
    .optional()
    .describe("The cap a bounded count stops at. Absent for exact counts."),
}

export const countContactsResponse = z.object({
  total: z.number(),
  ...countResultShape,
})

export const listContactInboxesAudiencePreviewRequest =
  listContactsRequest.extend({
    perPage: z.coerce.number().int().min(1).max(50).nullish(),
    ...broadcastAudienceRangeSchema.shape,
  })
export type ListContactInboxesAudiencePreviewRequest = z.infer<
  typeof listContactInboxesAudiencePreviewRequest
>

export const audiencePreviewContactResource = z.object({
  contactId: z.string(),
  contactInboxId: z.string(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  fullName: z.string().nullable(),
  avatar: z.string().nullable(),
  occurredAt: z.string().nullable(),
  channel: channelTypes,
  conversationId: z.string().nullable(),
})

export const listContactInboxesAudiencePreviewResponse = z.object({
  data: z.array(audiencePreviewContactResource),
})

export const contactResponse = contactResource.and(
  z.object({
    contactCustomFields: z
      .array(contactCustomFieldResource)
      .optional()
      .describe(
        "Stored values keyed by `customFieldId`, without field names or types. Use `contacts.listCustomFields` for each value with its field's name and type.",
      ),
    tags: z.array(tagResource).optional(),
    contactNotes: z.array(contactNoteResource).optional(),
    contactInboxes: z
      .array(contactInboxResource.extend({ inbox: inboxResource }))
      .optional(),
    conversation: conversationResource
      .and(
        z.object({
          assignedUser: userResource.nullish(),
          assignedInboxTeam: inboxTeamResource.nullish(),
          inbox: inboxResource.nullish(),
        }),
      )
      .nullable()
      .optional(),
  }),
)

export const listContactsResponse = z.object({
  data: z.array(contactResponse),
  pageCount: z.number(),
  totalCount: z.number(),
  totalCountCapped: z.boolean(),
})
export type ListContactsResponse = z.infer<typeof listContactsResponse>

/**
 * Column-level row for the private contacts table — the selected columns
 * must match `contactRepository.listTableRows` 1:1. This compile-time guard
 * is enforced by `listContacts`'s return type (`ListContactsTableResponse`
 * from `list<ContactTableListRow>`), not by this schema alone.
 */
export const contactTableRowResource = contactResource
  .pick({
    id: true,
    fullName: true,
    email: true,
    phoneNumber: true,
    avatar: true,
    createdAt: true,
  })
  .extend({
    contactInboxes: z.array(
      contactInboxResource
        .pick({
          channel: true,
          source: true,
          contactLastReadAt: true,
          inbox: true,
        })
        .extend({ lastMessageAt: contactInboxLastMessageAt }),
    ),
    conversation: conversationResource
      .pick({ id: true })
      .extend({
        assignedUser: userResource.pick({ name: true, email: true }).nullish(),
      })
      .nullable(),
  })
export type ContactTableRow = z.infer<typeof contactTableRowResource>

export const listContactsTableResponse = z.object({
  data: z.array(contactTableRowResource),
  pageCount: z.number(),
  totalCount: z.number(),
  totalCountCapped: z.boolean(),
})
export type ListContactsTableResponse = z.infer<
  typeof listContactsTableResponse
>

// Back-compat for the deprecated `contacts.findByCustomField` alias — use
// `contacts.list` with a `contactFilter` instead.
export const publicListContactsResponse = z.object({
  data: z.array(contactResponse),
})

export const publicListContactsByCustomFieldRequest = z.object({
  customFieldId: z
    .string()
    .describe(
      "Custom field id (numeric string). Get it from `customFields.list`.",
    ),
  value: z
    .string()
    .describe("Custom field value to match, exact string comparison."),
})

export type PublicListContactsByCustomFieldRequest = z.infer<
  typeof publicListContactsByCustomFieldRequest
>

export const findContactRequest = contactResource
  .pick({ id: true, workspaceId: true })
  .partial()
export type FindContactRequest = z.infer<typeof findContactRequest>

// Bounded ids: a longer number would overflow the bigint column and fail in SQL as a 500.
export const getContactRequest = z.object({
  workspaceId: zodBigintIdAsString(),
  contactId: zodBigintIdAsString(),
})
export type GetContactRequest = z.infer<typeof getContactRequest>

/** A contact inbox's channel profile facts: live for a channel read live (Instagram), else the stored values. */
export const contactInboxProfileResource = contactInboxResource
  .pick({ followsBusiness: true, followerCount: true })
  .extend({ contactInboxId: zodBigintIdAsString() })
export type ContactInboxProfile = z.infer<typeof contactInboxProfileResource>

export const getContactResponse = contactResource.and(
  z.object({
    tags: z.array(tagResource),
    customFields: z.array(publicContactCustomFieldResource),
    contactInboxProfiles: z.array(contactInboxProfileResource),
  }),
)
export type GetContactResponse = z.infer<typeof getContactResponse>
