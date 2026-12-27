import {
  decideAdsStagedChange,
  getApprovalPolicy,
  listAdsStagedChanges,
  setApprovalPolicy,
  stageAdsChange,
} from "@chatbotx.io/business/ads-entity-management"
import {
  approvalPolicySchema,
  decideStagedChangeInputSchema,
  decideStagedChangeOutputSchema,
  listStagedChangesInputSchema,
  listStagedChangesOutputSchema,
  setApprovalPolicyInputSchema,
  stageChangeOutputSchema,
  stageChangeWorkspaceInputSchema,
} from "@chatbotx.io/business/ads-entity-management/approval-schema"
import { hasWorkspacePermission } from "@chatbotx.io/business/workspace-member/permissions"
import { z } from "zod"
import {
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"

const withWorkspace = z.object({ workspaceId: z.string() })
const workspaceIdOf = (input: z.infer<typeof withWorkspace>) =>
  input.workspaceId

/** A delete is a superAdmin's; a money change needs `ads` to write (the list is open to a report reader, who then sees nothing to decide). */
const callerOf = (
  permissions: Parameters<typeof hasWorkspacePermission>[0],
) => ({
  canAdmin: hasWorkspacePermission(permissions, "superAdmin"),
  canWriteAds: hasWorkspacePermission(permissions, "ads"),
})

/**
 * Builder twins of `public-staged-changes.ts`. Staging and deciding need the
 * member permission `ads`; a delete's staging and decision, and the policy
 * itself, need a superAdmin (the member flag that is the admin level).
 */
export const adsStagedChangesAPI = {
  stageChange: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/staged-changes",
      summary: "Send a change for approval",
      tags: ["Ads"],
    })
    .input(stageChangeWorkspaceInputSchema)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(stageChangeOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      stageAdsChange(
        input,
        { via: "builder", userId: context.user.id },
        callerOf(context.workspaceMember.permissions),
      ),
    ),

  listStagedChanges: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/staged-changes",
      summary: "List changes waiting for approval",
      tags: ["Ads"],
    })
    .input(listStagedChangesInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(listStagedChangesOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      listAdsStagedChanges(input, {
        actor: { via: "builder", userId: context.user.id },
        caller: callerOf(context.workspaceMember.permissions),
      }),
    ),

  decideStagedChange: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/staged-changes/{id}/decision",
      summary: "Approve or reject a change waiting for approval",
      tags: ["Ads"],
    })
    .input(decideStagedChangeInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(decideStagedChangeOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      decideAdsStagedChange(
        input,
        { via: "builder", userId: context.user.id },
        callerOf(context.workspaceMember.permissions),
      ),
    ),

  getApprovalPolicy: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/approval-policy",
      summary: "Get which ad changes need approval",
      tags: ["Ads"],
    })
    .input(withWorkspace)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(approvalPolicySchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ input }) => getApprovalPolicy(input.workspaceId)),

  setApprovalPolicy: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/ads/approval-policy",
      summary: "Set which ad changes need approval",
      tags: ["Ads"],
    })
    .input(setApprovalPolicyInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("superAdmin"), workspaceIdOf)
    .output(approvalPolicySchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) => {
      const { workspaceId, ...policy } = input
      return setApprovalPolicy(workspaceId, policy, {
        userId: context.user.id,
      })
    }),
}
