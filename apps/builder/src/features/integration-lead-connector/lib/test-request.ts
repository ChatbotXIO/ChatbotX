import "server-only"
import {
  contactInboxService,
  conversationService,
  customFieldService,
  leadConnectorActionService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { isShortLinkVariable } from "@chatbotx.io/business/short-link"
import { hasWorkspacePermission } from "@chatbotx.io/business/workspace-member/permissions"
import { systemFieldTypes } from "@chatbotx.io/database/partials"
import {
  isBotFieldReference,
  type LeadConnectorRequest,
} from "@chatbotx.io/flow-config"
import {
  createBlankSafeResolver,
  extractVariables,
  isCouponVariable,
  isPipelineVariable,
  isPostCommentVariable,
  RAW_CUSTOM_FIELD_VARIABLE_PREFIX,
} from "@chatbotx.io/variables"
import {
  callerCanViewEmailAndPhone,
  contactIdFor,
  type MemberScopeContext,
} from "@/lib/public-api/member-scope"
import {
  assertTokenScope,
  tokenHasAnyScope,
} from "@/lib/public-api/token-scope"
import type { LeadConnectorTestResult } from "../schema"

export const CONTACT_NOT_ALLOWED_CODE = "leadConnectorContactNotAllowed"
export const CONTACT_REQUIRED_CODE = "leadConnectorContactRequired"
export const SECRET_VARIABLE_CODE = "leadConnectorSecretVariable"
export const VARIABLE_NOT_ALLOWED_CODE = "leadConnectorVariableNotAllowed"

/** These resolve to the workspace's API token, which the response would repeat. */
const SECRET_VARIABLES: string[] = [
  systemFieldTypes.enum.api_key,
  systemFieldTypes.enum.page_api_key,
]

/**
 * The contact's own profile, which the `contacts` scope already shows. Any
 * other system variable needs the right to build flows, including one added
 * later.
 */
const PROFILE_VARIABLES: ReadonlySet<string> = new Set([
  systemFieldTypes.enum.first_name,
  systemFieldTypes.enum.last_name,
  systemFieldTypes.enum.full_name,
  systemFieldTypes.enum.email,
  systemFieldTypes.enum.phone,
  systemFieldTypes.enum.gender,
  systemFieldTypes.enum.locale,
  systemFieldTypes.enum.locale2,
  systemFieldTypes.enum.language,
  systemFieldTypes.enum.timezone,
  systemFieldTypes.enum.user_country,
  systemFieldTypes.enum.user_state,
  systemFieldTypes.enum.user_city,
  systemFieldTypes.enum.user_id,
  systemFieldTypes.enum.user_tags,
  systemFieldTypes.enum.profile_pic,
  systemFieldTypes.enum.avatar,
])

/**
 * Who runs the test: a `/v1` handler's context, or the builder member as
 * `{ workspace, member, user }`.
 */
export type LeadConnectorTestCaller = MemberScopeContext &
  Parameters<typeof assertTokenScope>[0]

export type TestLeadConnectorRequestInput = {
  workspaceId: string
  caller: LeadConnectorTestCaller
  request: LeadConnectorRequest
  keysToRemove?: string
  /** Whose values fill the `{{variables}}`. */
  contactId?: string
}

/**
 * A contact's data can come back in the CRM's answer, so naming one needs the
 * same reach as reading it. Which variables may then be used is checked apart.
 */
const assertMayTestWithContact = async (
  caller: LeadConnectorTestCaller,
  contactId: string,
): Promise<void> => {
  assertTokenScope(caller, "contacts")
  if (!callerCanViewEmailAndPhone(caller)) {
    throw new ChatbotXException(
      "Testing with a contact needs permission to see contacts' email and phone",
      CONTACT_NOT_ALLOWED_CODE,
      403,
    )
  }
  await contactIdFor(caller, `id:${contactId}`)
}

const variablesOf = (request: LeadConnectorRequest): string[] =>
  Object.values(request.fields).flatMap((value) =>
    typeof value === "string" ? extractVariables(value) : [],
  )

/** A member by the `flows` permission, a token by the scope that publishes flows. */
const mayUseFlowVariables = (caller: LeadConnectorTestCaller): boolean => {
  if (caller.member) {
    return hasWorkspacePermission(caller.member.permissions, "flows")
  }
  return (
    caller.apiToken !== undefined &&
    tokenHasAnyScope(caller.apiToken.scopes, ["automation"])
  )
}

/**
 * Names the resolver reads as something other than a custom field when the
 * contact holds no value for the field of that name.
 */
const isReservedName = (name: string): boolean =>
  isBotFieldReference(name) ||
  isPipelineVariable(name) ||
  isPostCommentVariable(name) ||
  isCouponVariable(name) ||
  isShortLinkVariable(name) ||
  name.startsWith("appointment_token:")

/** Refuses anything but the contact's profile and contact custom fields. */
const assertOnlyContactVariables = async (
  workspaceId: string,
  names: string[],
): Promise<void> => {
  const systemFields: readonly string[] = systemFieldTypes.options
  const refused = () =>
    new ChatbotXException(
      "Without the automation scope, a test may only use the contact's profile variables and custom fields",
      VARIABLE_NOT_ALLOWED_CODE,
      403,
    )

  const fieldNames: string[] = []
  for (const name of names) {
    if (PROFILE_VARIABLES.has(name)) {
      continue
    }
    if (systemFields.includes(name) || isReservedName(name)) {
      throw refused()
    }
    fieldNames.push(
      name.startsWith(RAW_CUSTOM_FIELD_VARIABLE_PREFIX)
        ? name.slice(RAW_CUSTOM_FIELD_VARIABLE_PREFIX.length)
        : name,
    )
  }
  if (fieldNames.length === 0) {
    return
  }
  const found = await customFieldService.findManyByKeys({
    workspaceId,
    keys: fieldNames,
  })
  // The keys also match ids; a variable only ever names a field.
  if (fieldNames.some((name) => found.get(name)?.name !== name)) {
    throw refused()
  }
}

/** What the live flow resolves with: the contact's latest inbox and its chat. */
const resolverFor = async (workspaceId: string, contactId: string) => {
  const [contactInbox, conversation] = await Promise.all([
    contactInboxService.findRecentByContactId({ workspaceId, contactId }),
    conversationService.findByContactWithInboxes({
      workspaceId,
      contactId,
      includeReviews: false,
    }),
  ])
  return createBlankSafeResolver({
    contactId,
    contactInbox: contactInbox ?? null,
    conversation: conversation ?? null,
  })
}

/**
 * Sends one CRM request as the flow step would and returns the answer. Writes
 * neither custom fields nor Error Logs. Behind the builder's Test request and
 * `leadConnector.testRequest`, so every access rule of a test belongs here.
 */
export const testLeadConnectorRequest = async ({
  workspaceId,
  caller,
  request,
  keysToRemove,
  contactId,
}: TestLeadConnectorRequestInput): Promise<LeadConnectorTestResult> => {
  if (contactId !== undefined) {
    await assertMayTestWithContact(caller, contactId)
  }

  const variables = variablesOf(request)
  if (variables.length > 0 && contactId === undefined) {
    throw new ChatbotXException(
      "Pass contactId: the field values contain {{variables}}",
      CONTACT_REQUIRED_CODE,
      422,
    )
  }
  if (variables.some((name) => SECRET_VARIABLES.includes(name))) {
    throw new ChatbotXException(
      "A test cannot send the API key variable",
      SECRET_VARIABLE_CODE,
      422,
    )
  }
  if (variables.length > 0 && !mayUseFlowVariables(caller)) {
    await assertOnlyContactVariables(workspaceId, variables)
  }

  const resolveText =
    variables.length > 0 && contactId !== undefined
      ? await resolverFor(workspaceId, contactId)
      : async (text: string) => text

  const result = await leadConnectorActionService.run({
    workspaceId,
    request,
    keysToRemove,
    resolveText,
  })
  return { ...result, nothingFound: result.status === "nothingFound" }
}
