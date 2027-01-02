import {
  isWorkspaceScheduledForDeletion,
  resolveWorkspaceAccess,
  userService,
  workspaceMemberService,
} from "@chatbotx.io/business"
import { withAuditContext } from "@chatbotx.io/business/audit"
import {
  hasAdsReadAccess,
  hasAnyWorkspacePermission,
  hasConversionsReadAccess,
  hasWorkspacePermission,
  type PermissionsInput,
  type WorkspacePermissionKey,
} from "@chatbotx.io/business/workspace-member/permissions"
import { ORPCError } from "@orpc/server"
import { auth } from "@/lib/auth/auth"
import { getGuestClientIp } from "@/lib/rate-limit/guest-rate-limit"
import {
  canOpenWorkspaceOnHost,
  resolveRequestTenantId,
} from "@/lib/tenant/request-tenant"
import { assertWorkspaceOwnerAccessForMethod } from "@/lib/workspace/authorize-workspace-access"
import { base } from "./context"

const READ_METHODS = new Set(["GET", "HEAD"])

/**
 * Refuses writes from an account that asked for deletion. Its sessions are
 * revoked, but the cookie cache keeps one readable for up to 5 minutes, so the
 * user is read from the database. Reads skip that query.
 *
 * `method` is the procedure's declared one (`/rpc` always POSTs, so the HTTP
 * request's method says nothing); undeclared means POST, as in oRPC. DELETE is
 * a write here, unlike in `isWorkspaceMutationMethod`.
 */
async function assertAccountCanWrite(props: {
  method: string | undefined
  userId: string
}): Promise<void> {
  if (READ_METHODS.has(props.method ?? "POST")) {
    return
  }
  const user = await userService.findById(props.userId)
  if (!user) {
    throw new ORPCError("UNAUTHORIZED")
  }
  if (user.deletionRequestedAt) {
    throw new ORPCError("FORBIDDEN", {
      message: "Account deletion is pending",
    })
  }
}

export const authMiddleware = base.middleware(
  async ({ context, next, procedure }) => {
    const requestIssuedAtMs = Date.now()
    const sessionData = await auth.api.getSession({
      headers: context.headers,
    })
    if (!(sessionData?.session && sessionData?.user)) {
      throw new ORPCError("UNAUTHORIZED")
    }

    // Forced-password-change gate for the whole oRPC surface. A reseller-
    // provisioned user holding a temporary password is redirected to
    // /auth/change-password by the RSC layouts, but a stale session could still
    // call an RPC/OpenAPI handler directly. Mirrors the server-action gate in
    // `safe-action.ts`. The change-password flow uses better-auth + a server
    // action (not oRPC), so nothing here needs to stay callable while flagged.
    if (sessionData.user.mustChangePassword) {
      throw new ORPCError("FORBIDDEN", { message: "Password change required" })
    }

    await assertAccountCanWrite({
      method: procedure["~orpc"].route.method,
      userId: sessionData.user.id,
    })

    // Adds session and user to the context
    return next({
      context: {
        requestIssuedAtMs,
        session: sessionData.session,
        user: {
          ...sessionData.user,
          image: sessionData.user.image || null,
          isAnonymous: false,
          mustChangePassword: sessionData.user.mustChangePassword ?? false,
          // stripeCustomerId: sessionData.user.stripeCustomerId || null,
        },
      },
    })
  },
)

export const workspaceAuthorizedMidddleware = base.middleware(
  async ({ context, next, procedure }, workspaceId: string) => {
    if (!context.user) {
      throw new ORPCError("UNAUTHORIZED")
    }

    const realMembership = await workspaceMemberService.findMembership({
      workspaceId,
      userId: context.user.id,
    })

    const access = await resolveWorkspaceAccess({
      realMember: realMembership,
      workspaceId,
      user: context.user,
    })

    if (!access) {
      throw new ORPCError("UNAUTHORIZED")
    }

    const { workspace } = access

    // 404, not 403: a workspace of another tenant's host must not reveal it exists.
    if (
      !canOpenWorkspaceOnHost({
        workspaceTenantId: workspace.tenantId,
        hostTenantId: await resolveRequestTenantId(),
        isSupportSession: access.isSupportSession,
      })
    ) {
      throw new ORPCError("NOT_FOUND")
    }

    if (isWorkspaceScheduledForDeletion(workspace)) {
      throw new ORPCError("FORBIDDEN", {
        message: "Workspace deletion scheduled",
      })
    }

    // Owner-quota/trial gate — mirrors workspaceActionClient in safe-action.ts.
    // Reads and deletes stay open (invariant #14).
    await assertWorkspaceOwnerAccessForMethod({
      method: procedure["~orpc"].route.method,
      path: procedure["~orpc"].route.path,
      ownerId: workspace.ownerId,
    })

    return withAuditContext(
      {
        userId: context.user.id,
        workspaceId: workspace.id,
        ipAddress:
          context.session?.ipAddress ?? getGuestClientIp(context.headers),
        userAgent:
          context.session?.userAgent ??
          context.headers.get("user-agent") ??
          undefined,
      },
      () =>
        next({
          context: {
            workspace,
            workspaceMember: access.member,
            isSupportSession: access.isSupportSession,
          },
        }),
    )
  },
)

/**
 * Chain after `workspaceAuthorizedMidddleware` on a procedure that serves one
 * member-permission section of the app (the Posts page's `broadcast`, say): a
 * member without that permission gets `FORBIDDEN`, the same answer an API route
 * gives, never Next's `notFound()` (that belongs to pages). The permission is
 * read from the membership the gate already put in the context
 * (`workspaceMember`, support-access sessions included), so the check costs no
 * second lookup.
 *
 * ```ts
 * .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
 * .use(workspacePermissionMiddleware("broadcast"), (input) => input.workspaceId)
 * ```
 */
export const workspacePermissionMiddleware = (key: WorkspacePermissionKey) =>
  workspaceAccessMiddleware((permissions) =>
    hasWorkspacePermission(permissions, key),
  )

/**
 * Like `workspacePermissionMiddleware`, for a procedure two sections of the app
 * share (post analytics serves Dashboard > Posts, which needs `analytics`, and
 * Posts > Analytics, which needs `broadcast`): a member holding any one of the
 * listed permissions passes.
 */
export const workspaceAnyPermissionMiddleware = (
  keys: readonly WorkspacePermissionKey[],
) =>
  workspaceAccessMiddleware((permissions) =>
    hasAnyWorkspacePermission(permissions, keys),
  )

/** The Conversions section's read gate: `hasConversionsReadAccess`. */
export const workspaceConversionsReadMiddleware = workspaceAccessMiddleware(
  hasConversionsReadAccess,
)

/** The Ads section's report read gate: `hasAdsReadAccess`. */
export const workspaceAdsReadMiddleware =
  workspaceAccessMiddleware(hasAdsReadAccess)

/**
 * Shared core: `canAccess` is one pure predicate from
 * `@chatbotx.io/business/workspace-member/permissions`, so the oRPC gate and
 * the page/action guards cannot drift apart.
 */
export function workspaceAccessMiddleware(
  canAccess: (permissions: PermissionsInput) => boolean,
) {
  return base.middleware(async ({ context, next }, workspaceId: string) => {
    if (!context.user) {
      throw new ORPCError("UNAUTHORIZED")
    }
    // The gate before this one already resolved the membership into the
    // context; look it up only when this middleware is used on its own.
    const gated = (
      context as { workspaceMember?: { permissions: PermissionsInput } }
    ).workspaceMember
    const permissions =
      gated?.permissions ??
      (
        await resolveWorkspaceAccess({
          realMember: await workspaceMemberService.findMembership({
            userId: context.user.id,
            workspaceId,
          }),
          user: context.user,
          workspaceId,
        })
      )?.member.permissions
    if (!(permissions && canAccess(permissions))) {
      throw new ORPCError("FORBIDDEN", {
        message: "You do not have permission to perform this action",
      })
    }
    return next()
  })
}
