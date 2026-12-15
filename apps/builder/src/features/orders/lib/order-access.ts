import { ALL_ORDERS, type OrderAccessScope } from "@chatbotx.io/business"
import { hasWorkspacePermission } from "@chatbotx.io/business/workspace-member/permissions"
import {
  callerCanViewEmailAndPhone,
  contactAccessScopeForCaller,
  type MemberScopeContext,
} from "@/lib/public-api/member-scope"

/**
 * Which orders the caller may read and change, for `orderService`. The one
 * rule for the `orders.*` public procedures, the Inbox's order panel and the
 * Orders page actions:
 * - a workspace API token, or a member with `ecommerce`: every order;
 * - any other member (the Inbox): only the orders of contacts they may see,
 *   with the customer's email and phone hidden unless they hold
 *   `emailAndPhone`. A member without contacts access gets a 404.
 */
export const orderScopeForCaller = async (
  context: MemberScopeContext,
): Promise<OrderAccessScope> => {
  if (
    !context.member ||
    hasWorkspacePermission(context.member.permissions, "ecommerce")
  ) {
    return ALL_ORDERS
  }
  return {
    kind: "contacts",
    contactAccess: (await contactAccessScopeForCaller(context)) ?? {},
    canViewEmailAndPhone: callerCanViewEmailAndPhone(context),
  }
}

/** A server action's context as the caller `orderScopeForCaller` reads. */
export const orderCallerOfAction = (ctx: {
  workspace: MemberScopeContext["workspace"]
  workspaceMember: NonNullable<MemberScopeContext["member"]>
  user: NonNullable<MemberScopeContext["user"]>
}): MemberScopeContext => ({
  workspace: ctx.workspace,
  member: ctx.workspaceMember,
  user: ctx.user,
})
