import {
  isWorkspaceScheduledForDeletion,
  workspaceService,
} from "@chatbotx.io/business"
import {
  conflictException,
  notFoundException,
} from "@chatbotx.io/business/errors"
import { z } from "zod"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnCreatingWorkspace,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import {
  isWorkspaceVisibleOnHost,
  resolveRequestTenantId,
} from "@/lib/tenant/request-tenant"
import {
  checkWorkspaceOwnerAccess,
  workspaceAccessDenialException,
} from "@/lib/workspace/authorize-workspace-access"
import { accountTokenAPIForScope } from "@/orpc"
import {
  createWorkspaceRequest,
  getWorkspaceRequest,
  listWorkspacesRequest,
  renameWorkspaceRequest,
} from "../schema/account-request"
import { workspaceResource } from "../schema/resource"

const provisionAPI = accountTokenAPIForScope("workspaces:provision")
const renameAPI = accountTokenAPIForScope("workspaces:rename")
const deleteAPI = accountTokenAPIForScope("workspaces:delete")

/**
 * The workspace `id` when the caller owns it and this host can show it.
 * Anything else — missing, owned by someone else, on another tenant — is the
 * same 404, so an id never reveals whose workspace it is.
 */
const requireOwnedWorkspace = async (input: {
  id: string
  ownerId: string
}) => {
  const workspace = await workspaceService.find({ where: { id: input.id } })
  if (
    !workspace ||
    workspace.ownerId !== input.ownerId ||
    !isWorkspaceVisibleOnHost(
      workspace.tenantId,
      await resolveRequestTenantId(),
    )
  ) {
    throw notFoundException("Workspace not found")
  }
  return workspace
}

export const workspacesPublicRouter = {
  create: provisionAPI
    .route({
      method: "POST",
      path: "/v1/workspaces",
      successStatus: 201,
      summary: "Create workspace",
      description:
        "Creates a workspace owned by the account behind the token — typically one private workspace per client, then `connectLinks.create` (with `x-workspace-id`) to let the client authorize their accounts. Send an `Idempotency-Key` so a retry never creates a second workspace, and store the returned `id` against your own client id. Capacity follows the account's plan (`workspaceLimitReached`).",
      tags: ["Workspaces"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
        readOnlyHint: false,
        visibility: "hidden",
      }),
    })
    .input(createWorkspaceRequest)
    .output(workspaceResource)
    .errors(possibleErrorsOnCreatingWorkspace)
    .handler(async ({ context, input }) => {
      const denial = await checkWorkspaceOwnerAccess({
        ownerId: context.user.id,
      })
      if (denial) {
        throw workspaceAccessDenialException(denial)
      }
      return await workspaceService.create({
        data: {
          name: input.name,
          ownerId: context.user.id,
          ...(input.timezone ? { timezone: input.timezone } : {}),
        },
        createdBy: context.user.id,
        // An agency provisioning clients must not consume the owner's own
        // share-page install choice.
        consumeInstallIntent: false,
        hostTenantId: await resolveRequestTenantId(),
      })
    }),

  list: provisionAPI
    .route({
      method: "GET",
      path: "/v1/workspaces",
      summary: "List owned workspaces",
      description:
        "Workspaces this account owns (never ones it merely belongs to), keyset-paged with `cursor`/`nextCursor`.",
      tags: ["Workspaces"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "hidden",
      }),
    })
    .input(listWorkspacesRequest)
    .output(
      z.object({
        data: z.array(workspaceResource),
        nextCursor: z.string().nullable(),
      }),
    )
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await workspaceService.listOwnedByUser({
          ownerId: context.user.id,
          tenantId: await resolveRequestTenantId(),
          after: input.cursor,
          limit: input.limit,
        }),
    ),

  get: provisionAPI
    .route({
      method: "GET",
      path: "/v1/workspaces/{id}",
      summary: "Get owned workspace",
      description: "One workspace this account owns. 404 for anything else.",
      tags: ["Workspaces"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "hidden",
      }),
    })
    .input(getWorkspaceRequest)
    .output(workspaceResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await requireOwnedWorkspace({ id: input.id, ownerId: context.user.id }),
    ),

  rename: renameAPI
    .route({
      method: "PUT",
      path: "/v1/workspaces/{id}",
      summary: "Rename owned workspace",
      description:
        "Changes the name of a workspace this account owns. Needs the separate `workspaces:rename` grant.",
      tags: ["Workspaces"],
    })
    .input(renameWorkspaceRequest)
    .output(workspaceResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspace = await requireOwnedWorkspace({
        id: input.id,
        ownerId: context.user.id,
      })
      const denial = await checkWorkspaceOwnerAccess({
        ownerId: context.user.id,
      })
      if (denial) {
        throw workspaceAccessDenialException(denial)
      }
      if (isWorkspaceScheduledForDeletion(workspace)) {
        throw conflictException(
          "Workspace is scheduled for deletion",
          "workspaceScheduledForDeletion",
        )
      }
      return await workspaceService.update({
        id: input.id,
        data: { name: input.name },
      })
    }),

  delete: deleteAPI
    .route({
      method: "DELETE",
      path: "/v1/workspaces/{id}",
      summary: "Schedule workspace deletion",
      description:
        "Schedules an owned workspace for deletion after the standard grace period; it can be cancelled from the builder until then. Needs the separate `workspaces:delete` grant.",
      tags: ["Workspaces"],
      spec: mcpSpec({
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
        visibility: "hidden",
      }),
    })
    .input(getWorkspaceRequest)
    .output(workspaceResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await requireOwnedWorkspace({ id: input.id, ownerId: context.user.id })
      return await workspaceService.scheduleDeletion({
        actorId: context.user.id,
        id: input.id,
      })
    }),
}
