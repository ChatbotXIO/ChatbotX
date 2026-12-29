import { withWorkspaceIdSchema } from "@/features/workspaces/schema/resource"
import {
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  archiveLeadFormErrors,
  createLeadFormErrors,
  createTestLeadErrors,
  deleteTestLeadErrors,
  getLeadFormErrors,
  getTestLeadErrors,
  listLeadFormsErrors,
} from "../lib/lead-error-sets"
import { leadForms } from "../lib/lead-forms"
import {
  archiveLeadFormOutputSchema,
  createLeadFormInputSchema,
  createLeadFormOutputSchema,
  createLeadFormTestLeadOutputSchema,
  deleteLeadFormTestLeadInputSchema,
  deleteLeadFormTestLeadOutputSchema,
  getLeadFormInputSchema,
  getLeadFormTestLeadOutputSchema,
  leadFormDetailSchema,
  listLeadFormsInputSchema,
  listLeadFormsOutputSchema,
} from "../schema/lead-forms"

const workspaceIdOf = (input: { workspaceId: string }) => input.workspaceId

/** Builder twins of the lead form procedures in `public-lead-forms.ts`: the same calls of `leadForms`, for a member who manages ads. */
export const adsLeadFormsAPI = {
  listLeadForms: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/lead-forms",
      summary: "List lead forms",
      tags: ["Ads"],
    })
    .input(listLeadFormsInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(listLeadFormsOutputSchema)
    .errors(listLeadFormsErrors)
    .handler(({ input }) => {
      const { workspaceId, ...rest } = input
      return leadForms.list({ ...rest, workspaceId })
    }),

  getLeadForm: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/lead-forms/{formId}",
      summary: "Get lead form",
      tags: ["Ads"],
    })
    .input(getLeadFormInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(leadFormDetailSchema)
    .errors(getLeadFormErrors)
    .handler(({ input }) => {
      const { workspaceId, ...rest } = input
      return leadForms.get({ ...rest, workspaceId })
    }),

  createLeadForm: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/lead-forms",
      summary: "Create lead form",
      tags: ["Ads"],
    })
    .input(createLeadFormInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(createLeadFormOutputSchema)
    .errors(createLeadFormErrors)
    .handler(({ input }) => {
      const { workspaceId, ...rest } = input
      return leadForms.create({ workspaceId, form: rest })
    }),

  archiveLeadForm: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/lead-forms/{formId}/archive",
      summary: "Archive lead form",
      tags: ["Ads"],
    })
    .input(getLeadFormInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(archiveLeadFormOutputSchema)
    .errors(archiveLeadFormErrors)
    .handler(({ input }) => {
      const { workspaceId, ...rest } = input
      return leadForms.archive({ ...rest, workspaceId })
    }),

  createLeadFormTestLead: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/lead-forms/{formId}/test-lead",
      summary: "Send test lead",
      tags: ["Ads"],
    })
    .input(getLeadFormInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(createLeadFormTestLeadOutputSchema)
    .errors(createTestLeadErrors)
    .handler(({ context, input }) => {
      const { workspaceId, ...rest } = input
      return leadForms.createTestLead({
        ...rest,
        workspaceId,
        userId: context.user.id,
      })
    }),

  getLeadFormTestLead: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/lead-forms/{formId}/test-lead",
      summary: "Get form test lead",
      tags: ["Ads"],
    })
    .input(getLeadFormInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(getLeadFormTestLeadOutputSchema)
    .errors(getTestLeadErrors)
    .handler(({ input }) => {
      const { workspaceId, ...rest } = input
      return leadForms.getTestLeads({ ...rest, workspaceId })
    }),

  deleteLeadFormTestLead: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/lead-forms/{formId}/test-lead/{leadId}/delete",
      summary: "Delete form test lead",
      tags: ["Ads"],
    })
    .input(
      deleteLeadFormTestLeadInputSchema.extend(withWorkspaceIdSchema.shape),
    )
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(deleteLeadFormTestLeadOutputSchema)
    .errors(deleteTestLeadErrors)
    .handler(({ input }) => {
      const { workspaceId, ...rest } = input
      return leadForms.deleteTestLead({ ...rest, workspaceId })
    }),
}
