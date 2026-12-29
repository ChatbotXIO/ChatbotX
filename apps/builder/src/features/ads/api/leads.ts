import { workspaceService } from "@chatbotx.io/business"
import { adsLeadExportService } from "@chatbotx.io/business/ads-lead/export"
import { adsLeadService } from "@chatbotx.io/business/ads-lead/leads"
import {
  createLeadExportInputSchema,
  createLeadWebhookEndpointInputSchema,
  deleteLeadWebhookEndpointOutputSchema,
  downloadLeadExportOutputSchema,
  eraseLeadOutputSchema,
  getLeadExportInputSchema,
  getLeadInputSchema,
  leadChangeResultSchema,
  leadDetailSchema,
  leadExportSchema,
  leadWebhookEndpointInputSchema,
  leadWebhookEndpointWithKeySchema,
  listLeadsInputSchema,
  listLeadsOutputSchema,
  listLeadWebhookEndpointsOutputSchema,
  recoverLeadsInputSchema,
  recoverLeadsOutputSchema,
  setLeadStatusInputSchema,
  setLeadValueInputSchema,
} from "@chatbotx.io/business/ads-lead/schema"
import { withWorkspaceIdSchema } from "@/features/workspaces/schema/resource"
import { hasLeadDataAccess } from "@/lib/auth/permission-routes"
import {
  workspaceAccessMiddleware,
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  changeLeadErrors,
  changeLeadWebhookEndpointErrors,
  createLeadWebhookEndpointErrors,
  eraseLeadErrors,
  exportLeadsErrors,
  getLeadErrors,
  listLeadsErrors,
  listLeadWebhookEndpointsErrors,
  readLeadExportErrors,
  recoverLeadsErrors,
} from "../lib/lead-error-sets"
import { leadWebhookEndpoints } from "../lib/lead-webhook-endpoints"
import { recoverLeadsOfWorkspace } from "../lib/recover-leads"

type WorkspaceInput = { workspaceId: string }
const workspaceIdOf = (input: WorkspaceInput) => input.workspaceId

/** A lead's answers are personal data: see `hasLeadDataAccess`. Chained after `workspaceAuthorizedMidddleware`. */
const workspaceLeadDataMiddleware = workspaceAccessMiddleware(hasLeadDataAccess)

const actorOf = (user: { id: string }) => ({
  scope: `user:${user.id}`,
  userId: user.id,
  via: "ui" as const,
})

/**
 * Builder twins of the lead procedures in `public-leads.ts` that the Leads screens use
 * (`ads.listLeads`, `getLead`, `setLeadStatus`, `setLeadValue`, `exportLeads`, `getLeadExport`,
 * `downloadLeadExport`, `recoverLeads`, `eraseLead`): the same service calls, with the caller as the
 * actor. A member needs `hasLeadDataAccess`; erasing needs a super admin.
 */
export const adsLeadsAPI = {
  listLeads: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/leads",
      summary: "List leads",
      tags: ["Ads"],
    })
    .input(listLeadsInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceLeadDataMiddleware, workspaceIdOf)
    .output(listLeadsOutputSchema)
    .errors(listLeadsErrors)
    .handler(({ input }) => {
      const { workspaceId, limit, cursor, ...filters } = input
      return adsLeadService.list({ workspaceId, limit, cursor, filters })
    }),

  listLeadWebhookEndpoints: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/lead-webhook-endpoints",
      summary: "List lead form addresses",
      tags: ["Ads"],
    })
    .input(withWorkspaceIdSchema)
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(listLeadWebhookEndpointsOutputSchema)
    .errors(listLeadWebhookEndpointsErrors)
    .handler(async ({ input }) =>
      leadWebhookEndpoints.list({
        workspaceId: input.workspaceId,
        ownerId: (await workspaceService.findById({ id: input.workspaceId }))
          .ownerId,
      }),
    ),

  createLeadWebhookEndpoint: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/lead-webhook-endpoints",
      summary: "Create lead form address",
      tags: ["Ads"],
    })
    .input(
      createLeadWebhookEndpointInputSchema.extend(withWorkspaceIdSchema.shape),
    )
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(leadWebhookEndpointWithKeySchema)
    .errors(createLeadWebhookEndpointErrors)
    .handler(async ({ input }) =>
      leadWebhookEndpoints.create({
        workspaceId: input.workspaceId,
        ownerId: (await workspaceService.findById({ id: input.workspaceId }))
          .ownerId,
      }),
    ),

  rotateLeadWebhookEndpointKey: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/lead-webhook-endpoints/{endpointId}/rotate-key",
      summary: "Rotate lead form key",
      tags: ["Ads"],
    })
    .input(leadWebhookEndpointInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(leadWebhookEndpointWithKeySchema)
    .errors(changeLeadWebhookEndpointErrors)
    .handler(async ({ input }) =>
      leadWebhookEndpoints.rotateKey({
        workspaceId: input.workspaceId,
        endpointId: input.endpointId,
        ownerId: (await workspaceService.findById({ id: input.workspaceId }))
          .ownerId,
      }),
    ),

  deleteLeadWebhookEndpoint: authorizedAPI
    .route({
      method: "DELETE",
      path: "/workspaces/{workspaceId}/ads/lead-webhook-endpoints/{endpointId}",
      summary: "Delete lead form address",
      tags: ["Ads"],
    })
    .input(leadWebhookEndpointInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(deleteLeadWebhookEndpointOutputSchema)
    .errors(changeLeadWebhookEndpointErrors)
    .handler(({ input }) => leadWebhookEndpoints.delete(input)),

  getLead: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/leads/{leadId}",
      summary: "Get lead",
      tags: ["Ads"],
    })
    .input(getLeadInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceLeadDataMiddleware, workspaceIdOf)
    .output(leadDetailSchema)
    .errors(getLeadErrors)
    .handler(({ input }) => adsLeadService.get(input)),

  setLeadStatus: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/leads/{leadId}/status",
      summary: "Set lead status",
      tags: ["Ads"],
    })
    .input(setLeadStatusInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceLeadDataMiddleware, workspaceIdOf)
    .output(leadChangeResultSchema)
    .errors(changeLeadErrors)
    .handler(({ context, input }) =>
      adsLeadService.setStatus({ ...input, actor: actorOf(context.user) }),
    ),

  setLeadValue: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/leads/{leadId}/value",
      summary: "Set lead value",
      tags: ["Ads"],
    })
    .input(setLeadValueInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceLeadDataMiddleware, workspaceIdOf)
    .output(leadChangeResultSchema)
    .errors(changeLeadErrors)
    .handler(({ context, input }) =>
      adsLeadService.setValue({ ...input, actor: actorOf(context.user) }),
    ),

  exportLeads: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/leads/exports",
      summary: "Export leads to CSV",
      tags: ["Ads"],
    })
    .input(createLeadExportInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceLeadDataMiddleware, workspaceIdOf)
    .output(leadExportSchema)
    .errors(exportLeadsErrors)
    .handler(({ context, input }) => {
      const { workspaceId, ...filters } = input
      return adsLeadExportService.create({
        workspaceId,
        actorUserId: context.user.id,
        filters,
      })
    }),

  getLeadExport: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/leads/exports/{exportId}",
      summary: "Get lead export",
      tags: ["Ads"],
    })
    .input(getLeadExportInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceLeadDataMiddleware, workspaceIdOf)
    .output(leadExportSchema)
    .errors(readLeadExportErrors)
    .handler(({ input }) => adsLeadExportService.get(input)),

  downloadLeadExport: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/leads/exports/{exportId}/download",
      summary: "Download lead export",
      tags: ["Ads"],
    })
    .input(getLeadExportInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceLeadDataMiddleware, workspaceIdOf)
    .output(downloadLeadExportOutputSchema)
    .errors(readLeadExportErrors)
    .handler(({ input }) => adsLeadExportService.download(input)),

  recoverLeads: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/leads/recover",
      summary: "Check for missed leads",
      tags: ["Ads"],
    })
    .input(recoverLeadsInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceLeadDataMiddleware, workspaceIdOf)
    .output(recoverLeadsOutputSchema)
    .errors(recoverLeadsErrors)
    .handler(({ input }) => recoverLeadsOfWorkspace(input)),

  // DELETE, not POST: erasing a person's data stays open on a trial-expired workspace (invariant 14).
  eraseLead: authorizedAPI
    .route({
      method: "DELETE",
      path: "/workspaces/{workspaceId}/ads/leads/{leadId}",
      summary: "Erase lead",
      tags: ["Ads"],
    })
    .input(getLeadInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("superAdmin"), workspaceIdOf)
    .output(eraseLeadOutputSchema)
    .errors(eraseLeadErrors)
    .handler(({ input }) => adsLeadService.erase(input)),
}
