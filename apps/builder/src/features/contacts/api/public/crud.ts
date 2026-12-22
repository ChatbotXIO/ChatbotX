import { contactService } from "@chatbotx.io/business"
import { getAuditActor } from "@chatbotx.io/business/audit"
import { notFoundException } from "@chatbotx.io/business/errors"
import { importService } from "@chatbotx.io/business/import"
import {
  contactSources,
  FULL_NAME_MAX_LENGTH,
  genderTypes,
} from "@chatbotx.io/database/partials"
import { z } from "zod"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnCounting,
  possibleErrorsOnCreatingContact,
  possibleErrorsOnCreatingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnStartingContactImport,
  possibleErrorsOnUpdatingContact,
  possibleErrorsOnUpsertingContact,
} from "@/lib/orpc/orpc-error-helper"
import { publicContactIdentifier } from "@/lib/public-api/contact-identifier"
import {
  assertMayUpsertContactForCaller,
  callerCanViewEmailAndPhone,
  contactIdFor,
  contactScopeForCaller,
  maskContactForCaller,
} from "@/lib/public-api/member-scope"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { CONTACTS_SEARCH_TOKEN_PATH } from "../../lib/api-paths"
import { withContactInboxProfiles } from "../../lib/contact-inbox-profiles"
import { resolveContactAvatars } from "../../queries/resolve-contact-avatars"
import {
  contactFullName,
  createContactRequest,
  updateContactFieldRequest,
} from "../../schema/action"
import {
  buildContactImportMeta,
  importContactsRequest,
} from "../../schema/contact-import"
import {
  countContactsPublicRequest,
  countContactsPublicResponse,
  importContactsPublicResponse,
  listContactsPublicRequest,
  updateContactPublicRequest,
} from "../../schema/public/crud"
import {
  contactResponse,
  listContactsResponse,
  publicListContactsByCustomFieldRequest,
  publicListContactsResponse,
} from "../../schema/query"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("contacts")

const pickAuditRequestInfo = (
  actor: ReturnType<typeof getAuditActor>,
): { ipAddress?: string; userAgent?: string } => ({
  ipAddress: actor?.ipAddress,
  userAgent: actor?.userAgent,
})

export const contactsCrudPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/contacts",
      summary: "List contacts",
      description:
        "Use this to find contacts by name, keyword, or filter before inspecting one with `contacts.get` or sending a message with `contacts.sendMessage`. Supports `include` and `withCount` to shape the response. Call `contacts.listFilterFields` first to discover `contactFilter` fields, including custom fields. Look a contact up by `contactId` or a channel id (WhatsApp ID, BSUID, PSID, IGSID, ...) with those filter fields. For a long filter (many ids) use `contacts.search`, which takes it in the request body.",
      tags: ["Contacts"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "default",
      }),
    })
    .input(listContactsPublicRequest)
    .output(listContactsResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => {
      const { include, withCount, ...rest } = input
      const result = await contactService.list({
        ...rest,
        workspaceId: context.workspace.id,
        scope: await contactScopeForCaller(context),
        include,
        withCount,
      })
      // Same avatar resolution as the builder list: a stored key or no-avatar
      // sentinel becomes a usable URL.
      return {
        ...result,
        data: await resolveContactAvatars(result.data, context.workspace.id, {
          publicUrls: true,
        }),
      }
    }),

  // The route for long filters: the same filter as `contacts.list`, in the
  // request body, so e.g. `in` with hundreds of ids is not capped by URL length.
  search: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: CONTACTS_SEARCH_TOKEN_PATH,
      summary: "Search contacts with filter body",
      description:
        "Use this instead of `contacts.list` when the `contactFilter` is long, for example an `in` condition on `contactId` or a channel id such as `whatsappId` with hundreds of values (up to 500 per condition). Takes the identical `contactFilter` shape in the request body instead of the query string, and supports `include` and `withCount` the same way.",
      spec: mcpSpec({ hitlPolicy: "none", readOnlyHint: true }),
      tags: ["Contacts"],
    })
    .input(listContactsPublicRequest)
    .output(listContactsResponse)
    .errors(possibleErrorsOnCreatingResource)
    .handler(async ({ context, input }) => {
      const { include, withCount, ...rest } = input
      const result = await contactService.list({
        ...rest,
        workspaceId: context.workspace.id,
        scope: await contactScopeForCaller(context),
        include,
        withCount,
      })
      // Same avatar resolution as the builder list: a stored key or no-avatar
      // sentinel becomes a usable URL.
      return {
        ...result,
        data: await resolveContactAvatars(result.data, context.workspace.id, {
          publicUrls: true,
        }),
      }
    }),

  count: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/contacts/count",
      summary: "Count contacts matching filter",
      description:
        'Counts contacts matching the same filter shape as `contacts.list`, without paginating the rows. Pass `countMode: "bounded"` on very large workspaces: the count then stops at `countCap` and `totalCountCapped` says `total` is a lower bound. An exact count that takes too long fails with 503 `countTimeout`.',
      tags: ["Contacts"],
    })
    .input(countContactsPublicRequest)
    .output(countContactsPublicResponse)
    .errors(possibleErrorsOnCounting)
    .handler(
      async ({ context, input }) =>
        await contactService.count({
          ...input,
          workspaceId: context.workspace.id,
          scope: await contactScopeForCaller(context),
        }),
    ),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/contacts/{identifier}",
      summary: "Get contact",
      description:
        "Use this to look up a contact by email, phone, or id after locating a prefixed identifier. Call `contacts.list` to search first, or use `contacts.sendMessage` to contact the result. On Instagram, `contactInboxes[].followsBusiness` and `followerCount` are read live from the channel like the `ig_follow_business` / `ig_followers` system fields, falling back to the stored values when the channel fails or is slow. On other channels (Zalo, Zalo personal, LINE, TikTok) `followsBusiness` is the stored value, kept current by the channel's webhooks and by `contacts.refreshProfile`.",
      tags: ["Contacts"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "default",
      }),
    })
    .input(
      z.object({
        identifier: publicContactIdentifier,
      }),
    )
    .output(contactResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const contactId = await contactIdFor(context, input.identifier)
      const contact = await contactService.findPublicContactOrFail({
        id: contactId,
        workspaceId: context.workspace.id,
      })
      const [[resolved], contactInboxes] = await Promise.all([
        resolveContactAvatars([contact], context.workspace.id, {
          publicUrls: true,
          contactInboxes: contact.contactInboxes,
        }),
        withContactInboxProfiles(contact.contactInboxes, context.workspace.id),
      ])
      return maskContactForCaller(context, { ...resolved, contactInboxes })
    }),

  create: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/contacts",
      summary: "Create contact",
      description:
        "Adds a contact to the inbox given by `inboxId` and opens its conversation, so `contacts.sendMessage` works right after. Use `contacts.list` to check for an existing contact first. Send `fullName` for a name that is not simply first name + last name; it is shown as given.",
      tags: ["Contacts"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
        readOnlyHint: false,
        visibility: "default",
      }),
    })
    .input(createContactRequest)
    .output(contactResponse)
    .errors(possibleErrorsOnCreatingContact)
    .handler(async ({ context, input }) => {
      const { fullName, ...fields } = input
      const { contact } = await contactService.createWithInbox({
        workspaceId: context.workspace.id,
        input: { ...fields, displayName: fullName || undefined },
        canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
      })
      return maskContactForCaller(
        context,
        await contactService.findPublicContactOrFail({
          id: contact.id,
          workspaceId: context.workspace.id,
        }),
      )
    }),

  // Deprecated — use `contacts.list` with a `contactFilter` instead. Kept
  // for backward compatibility with the pre-consolidation
  // `/find-by-custom-field` path; hidden from MCP/CLI tool listings.
  findByCustomField: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/contacts/find-by-custom-field",
      summary: "List contacts by custom field",
      description:
        "Deprecated — `contacts.list` with a `contactFilter` covers every case this route did, including the `email`/`phone` custom-field values; this dedicated route is kept only for callers that have not migrated.",
      deprecated: true,
      tags: ["Contacts"],
    })
    .input(publicListContactsByCustomFieldRequest)
    .output(publicListContactsResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => {
      // `email` / `phone` are lookups by a value a member without
      // `emailAndPhone` may not see: the same 404 a miss gets.
      if (
        !callerCanViewEmailAndPhone(context) &&
        (input.customFieldId === "email" || input.customFieldId === "phone")
      ) {
        throw notFoundException("Contact not found")
      }
      const result = await contactService.listByCustomFieldValue({
        ...input,
        workspaceId: context.workspace.id,
        scope: await contactScopeForCaller(context),
      })
      return {
        ...result,
        data: result.data.map((contact) =>
          maskContactForCaller(context, contact),
        ),
      }
    }),

  import: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/contacts/import",
      summary: "Import contacts from file",
      description:
        "Starts an asynchronous bulk import of contacts from an uploaded CSV into an inbox. Flow: `contacts.getImportTemplate` for the format, `contacts.createImportUpload` to get a `fileId` and upload URL, upload the file, `contacts.peekImportHeaders` to read its columns, then call this with `channel`, `inboxId`, `fileId` and the column names: `phoneNumber`, `contactId` (a channel user id; required unless the channel is whatsapp), `email`, `firstName`, `lastName`, `sourceUserId` (WhatsApp BSUID). Optional: `fieldMapping` (up to 10 {column, customFieldId}), `tagId` for every contact, `countryCode` for phone normalization, `timezone`. Returns an `importId` immediately; track it with `contacts.getImport`. Only one import can run per workspace: while one is pending or processing this returns 409.",
      successStatus: 201,
      tags: ["Contacts"],
    })
    .input(importContactsRequest)
    .output(importContactsPublicResponse)
    .errors(possibleErrorsOnStartingContactImport)
    .handler(
      async ({ context, input }) =>
        await importService.startContactImport({
          workspaceId: context.workspace.id,
          userId: null,
          inboxId: input.inboxId,
          fileId: input.fileId,
          meta: buildContactImportMeta(input),
          // The token path has no session user; the audit context (owner +
          // token id) still carries the caller's IP and user agent.
          actor: pickAuditRequestInfo(getAuditActor()),
        }),
    ),

  update: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/contacts/{identifier}",
      summary: "Update contact fields",
      description: `Overwrites the given standard and/or custom fields on the contact identified by \`identifier\`; fields omitted from the body are left unchanged. Keys that are not a standard field or a custom field id of this workspace are ignored. The key \`fullName\` sets the contact's full name (up to ${FULL_NAME_MAX_LENGTH} characters, \`""\` clears it): it is shown exactly as given instead of first name + last name, which are stored as sent and not derived from it; changing only the first or last name drops a full name that was set earlier, so send \`fullName\` too to keep it. The key \`smsOptIn\` (\`"true"\` or \`"false"\`, anything else is a 422) records the contact's SMS consent; nothing is sent over SMS to a contact until they are opted in.`,
      successStatus: 204,
      tags: ["Contacts"],
    })
    .input(
      z
        .object({
          identifier: publicContactIdentifier,
        })
        .and(updateContactPublicRequest),
    )
    .errors(possibleErrorsOnUpdatingContact)
    .handler(async ({ context, input }) => {
      const { identifier, smsOptIn, ...fields } = input
      const contactId = await contactIdFor(context, identifier)
      if (smsOptIn !== undefined) {
        await contactService.setSmsOptIn({
          workspaceId: context.workspace.id,
          id: contactId,
          value: smsOptIn === "true",
          source: "publicApi",
          actor: { apiTokenId: context.apiToken?.id },
        })
      }
      if (smsOptIn !== undefined && Object.keys(fields).length === 0) {
        return
      }
      await contactService.updateFieldsAndCustomFields(
        {
          workspaceId: context.workspace.id,
          id: contactId,
          canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
        },
        fields,
        "operatorEntered",
      )
    }),

  // Deprecated — use `contacts.update` instead. Kept for backward
  // compatibility with the pre-consolidation `PUT` method on this path;
  // hidden from MCP/CLI tool listings.
  updateLegacy: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/contacts/{identifier}",
      summary: "Update contact fields",
      description: `Deprecated — this route used PUT for the same merge-style update \`contacts.update\` (PATCH) performs today, including the \`fullName\` key (up to ${FULL_NAME_MAX_LENGTH} characters, \`""\` clears it); omitted fields were always left unchanged on both.`,
      successStatus: 204,
      deprecated: true,
      tags: ["Contacts"],
    })
    .input(
      z
        .object({
          identifier: publicContactIdentifier,
        })
        .and(updateContactFieldRequest),
    )
    .errors(possibleErrorsOnUpdatingContact)
    .handler(async ({ context, input }) => {
      const { identifier, ...fields } = input
      const contactId = await contactIdFor(context, identifier)
      await contactService.updateFieldsAndCustomFields(
        {
          workspaceId: context.workspace.id,
          id: contactId,
          canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
        },
        fields,
        "operatorEntered",
      )
    }),

  delete: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/contacts/{identifier}",
      summary: "Delete contact",
      description:
        "Permanently deletes the contact identified by `identifier`. Use `contacts.block` instead if you only need to stop the contact from messaging in.",
      successStatus: 204,
      tags: ["Contacts"],
    })
    .input(
      z.object({
        identifier: publicContactIdentifier,
      }),
    )
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const contactId = await contactIdFor(context, input.identifier)
      await contactService.deleteAndRecord({
        triggerSource: "api",
        workspaceId: context.workspace.id,
        ids: [contactId],
      })
    }),

  block: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/contacts/{identifier}/block",
      summary: "Block contact",
      description:
        "Marks the contact identified by `identifier` as blocked (sets `blockedAt`). It does not reject inbound messages: the next message the contact sends unblocks it automatically. Use `contacts.unblock` to clear it yourself.",
      successStatus: 204,
      tags: ["Contacts"],
    })
    .input(
      z.object({
        identifier: publicContactIdentifier,
      }),
    )
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const contactId = await contactIdFor(context, input.identifier)
      await contactService.blockAndRecord({
        workspaceId: context.workspace.id,
        id: contactId,
      })
    }),

  unblock: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/contacts/{identifier}/unblock",
      summary: "Unblock contact",
      description:
        "Clears the blocked mark (`blockedAt`) that `contacts.block` set on the contact identified by `identifier`.",
      successStatus: 204,
      tags: ["Contacts"],
    })
    .input(
      z.object({
        identifier: publicContactIdentifier,
      }),
    )
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const contactId = await contactIdFor(context, input.identifier)
      await contactService.unblockAndRecord({
        workspaceId: context.workspace.id,
        id: contactId,
      })
    }),

  upsert: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/contacts/{identifier}/upsert",
      summary: "Upsert contact",
      description: `Updates the given fields on the contact identified by \`identifier\`, or creates it when no contact matches. \`fullName\` (up to ${FULL_NAME_MAX_LENGTH} characters, \`""\` clears it) is shown exactly as given instead of first name + last name. Only \`email:\` and \`phone:\` identifiers can create (an unknown \`id:\` returns 404), and a new contact is added to the workspace's webchat inbox (404 when there is none).`,
      tags: ["Contacts"],
    })
    .input(
      z.object({
        identifier: publicContactIdentifier,
        firstName: z
          .string()
          .trim()
          .max(100)
          .optional()
          .describe("Contact's first name."),
        lastName: z
          .string()
          .trim()
          .max(100)
          .optional()
          .describe("Contact's last name."),
        fullName: contactFullName
          .optional()
          .describe(
            `Contact's full name (up to ${FULL_NAME_MAX_LENGTH} characters), shown exactly as given instead of first name + last name; an empty string clears it.`,
          ),
        email: z
          .union([z.literal(""), z.email().max(100)])
          .optional()
          .describe("Contact's email address, or an empty string to clear it."),
        phoneNumber: z
          .string()
          .min(10)
          .max(20)
          .regex(/\+?\d{10,20}/)
          .optional()
          .describe(
            "Contact's phone number in E.164-like digits (10-20 digits, optional leading +).",
          ),
        avatar: z
          .string()
          .optional()
          .describe("URL of the contact's avatar image."),
        gender: genderTypes.optional().describe("Contact's gender."),
      }),
    )
    .output(contactResponse)
    .errors(possibleErrorsOnUpsertingContact)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const { identifier, avatar, ...fields } = input
      await assertMayUpsertContactForCaller(context, identifier)

      const { contact } = await contactService.upsertByIdentifier({
        workspaceId,
        identifier,
        avatar,
        canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
        source: contactSources.enum.api,
        data: {
          ...(fields.firstName !== undefined && {
            firstName: fields.firstName,
          }),
          ...(fields.lastName !== undefined && { lastName: fields.lastName }),
          ...(fields.fullName !== undefined && {
            displayName: fields.fullName || null,
          }),
          ...(fields.email !== undefined && { email: fields.email }),
          ...(fields.phoneNumber !== undefined && {
            phoneNumber: fields.phoneNumber,
          }),
          ...(fields.gender !== undefined && { gender: fields.gender }),
        },
      })

      return maskContactForCaller(
        context,
        await contactService.findPublicContactOrFail({
          id: contact.id,
          workspaceId,
        }),
      )
    }),
}
