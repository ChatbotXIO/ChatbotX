import {
  type ConversionEventDetail,
  conversionsService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { hasWorkspacePermission } from "@chatbotx.io/business/workspace-member/permissions"
import type {
  UserModel,
  WorkspaceMemberModel,
  WorkspaceModel,
} from "@chatbotx.io/database/types"
import { buildContactPermissionScope } from "@/features/contacts/permissions"
import { permissionRequiredException } from "@/lib/auth/permission-required-exception"
import {
  callerCanViewEmailAndPhone,
  contactIdFor,
  type MemberScopeContext,
} from "@/lib/public-api/member-scope"
import { ORDER_NUMBER_NOT_ALLOWED_CODE } from "./send-refusal"

type Member = Pick<WorkspaceMemberModel, "userId" | "permissions">

/** The signed-in member behind a Conversions action. */
export type ConversionsActionCaller = {
  workspace: Pick<WorkspaceModel, "id">
  workspaceMember: Member
  user: Pick<UserModel, "id">
  /** A platform support session: its membership is synthetic (invariant 19). */
  isSupportSession?: boolean
}

const GOOGLE_EVENT_ID_PREFIX = "ga_"

/**
 * A Google Ads conversion is retried only by a workspace super admin, the
 * member who manages the Google Ads connection, and never by a support
 * session (as Settings → Integrations → Google Ads decides). Any other event
 * needs nothing more than the `conversions` permission.
 */
export const mayRetryGoogleEvent = (
  caller: Pick<ConversionsActionCaller, "workspaceMember" | "isSupportSession">,
  eventId: string,
): boolean =>
  !eventId.startsWith(GOOGLE_EVENT_ID_PREFIX) ||
  (hasWorkspacePermission(caller.workspaceMember.permissions, "superAdmin") &&
    !caller.isSupportSession)

/** The caller as the member-scope helpers read it; build it once per request so its scope lookup is memoized. */
export const memberScopeOf = (
  caller: ConversionsActionCaller,
): MemberScopeContext => ({
  workspace: caller.workspace,
  member: caller.workspaceMember,
  user: caller.user,
})

/**
 * The guard the services call before a send names a contact: the member's own
 * contact scope (a contact outside it is the same 404 a missing one gets). The
 * scope is resolved once for the context, however many contacts a send names.
 */
export const contactAccessGuardFor =
  (context: MemberScopeContext) =>
  async (contactId: string): Promise<void> => {
    await contactIdFor(context, `id:${contactId}`)
  }

/**
 * What a send/test names its contact through, for a member: the scope guard plus
 * whether `phone:`/`email:` may match at all (a member without `emailAndPhone`
 * gets the answer a miss gets, so a guess is never confirmed).
 */
export const contactLookupFor = (caller: ConversionsActionCaller) => {
  const context = memberScopeOf(caller)
  return {
    assertContactAccess: contactAccessGuardFor(context),
    canMatchByEmailOrPhone: callerCanViewEmailAndPhone(context),
  }
}

/**
 * Whether an import may match a row's email / phone (or a channel id that is a
 * phone, e.g. WhatsApp's) to a contact: a member
 * without `emailAndPhone` gets the answer a miss gets (the row goes in as an
 * in-store sale by hashed data only), so a guess is never confirmed.
 */
export const canMatchContactsByEmailOrPhone = (
  caller: ConversionsActionCaller,
): boolean => callerCanViewEmailAndPhone(memberScopeOf(caller))

/** True when the member reaches every contact: contacts access, not limited to assigned ones. */
export const hasUnrestrictedContactScope = (member: Member): boolean => {
  const scope = buildContactPermissionScope({
    permissions: member.permissions,
    userId: member.userId,
  })
  return scope !== null && !scope.restrictToAssignedUserId
}

/**
 * Imports match their rows against every contact of the workspace and report
 * who matched, so they need unrestricted contact access: a member with no
 * contacts access, or one limited to assigned contacts, is refused with the
 * standard permission error.
 */
export async function assertFullConversionsScope(
  member: Member,
): Promise<void> {
  if (!hasUnrestrictedContactScope(member)) {
    throw await permissionRequiredException()
  }
}

/**
 * For work that never matches a customer to a contact it was not told about: a
 * member limited to assigned contacts is refused; one with no contacts access
 * passes, because every contact such work names still goes through
 * `contactAccessGuardFor`. Offline sends qualify: plain email and phone are
 * hashed, never looked up among contacts (`resolveCustomers` resolves only the
 * contact the event names).
 */
export async function assertNotLimitedToAssignedContacts(
  member: Member,
): Promise<void> {
  const scope = buildContactPermissionScope({
    permissions: member.permissions,
    userId: member.userId,
  })
  if (scope?.restrictToAssignedUserId) {
    throw await permissionRequiredException()
  }
}

/**
 * Retry and resend send an event again to Meta, so the member needs the same
 * reach as for a new send: an event of a contact needs that contact inside the
 * member's scope, a contact-less (in-store or offline) event only needs not to
 * be limited to assigned contacts, as an offline send does.
 */
export async function assertMayResendEvent(
  caller: ConversionsActionCaller,
  event: { workspaceId: string; id: string },
): Promise<void> {
  const { customer } = await conversionsService.getEvent(event)
  await assertMayResendFor(caller, customer.contactId)
}

async function assertMayResendFor(
  caller: ConversionsActionCaller,
  contactId: string | null,
): Promise<void> {
  if (contactId) {
    await contactAccessGuardFor(memberScopeOf(caller))(contactId)
    return
  }
  await assertNotLimitedToAssignedContacts(caller.workspaceMember)
}

/**
 * The detail as this member may act on it: Retry and Send as new are offered only
 * when `assertMayResendEvent` would let the click through, so a member limited to
 * assigned contacts never sees a button the server refuses.
 */
export async function limitActionsToCallerScope(
  caller: ConversionsActionCaller,
  scoped: ConversionEventDetail,
): Promise<ConversionEventDetail> {
  const detail =
    scoped.actions.retry.allowed && !mayRetryGoogleEvent(caller, scoped.id)
      ? {
          ...scoped,
          actions: {
            ...scoped.actions,
            retry: { allowed: false, reason: "superAdminOnly" as const },
          },
        }
      : scoped
  if (!(detail.actions.retry.allowed || detail.actions.resend.allowed)) {
    return detail
  }
  try {
    await assertMayResendFor(caller, detail.customer.contactId)
    return detail
  } catch (error) {
    if (error instanceof ChatbotXException) {
      // A contact-less (in-store) event has no customer to be outside the scope.
      const reason = detail.customer.contactId
        ? "contactNotAccessible"
        : "assignedContactsOnly"
      return {
        ...detail,
        actions: {
          retry: { allowed: false, reason },
          resend: { allowed: false, reason },
        },
      }
    }
    throw error
  }
}

const FORBIDDEN_STATUS = 403

/**
 * An order number reads an order's value and products into the event, which the
 * member sees back in the result: it needs the `ecommerce` permission the orders
 * list itself needs. Refused with a code the browser words itself.
 */
export function assertMayReportOrders(
  member: Member,
  orderNumbers: readonly (number | undefined)[],
): void {
  if (
    orderNumbers.some((orderNumber) => orderNumber !== undefined) &&
    !hasWorkspacePermission(member.permissions, "ecommerce")
  ) {
    throw new ChatbotXException(
      "Reporting an order needs the ecommerce permission.",
      ORDER_NUMBER_NOT_ALLOWED_CODE,
      FORBIDDEN_STATUS,
    )
  }
}
