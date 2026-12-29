import { workspaceTokenAuthAPIForScope } from "@/orpc"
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

/** Reading forms: the reporting scope. Writing needs a full-access token (the workspace-token rule). */
const readTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

const META_NOTE =
  " Read live from Meta and kept a few minutes; `refresh` reads again."

/** `ads.listLeadForms`, `getLeadForm`, `createLeadForm`, `archiveLeadForm` and the form's test lead. */
export const adsLeadFormsPublicRouter = {
  listLeadForms: readTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/lead-forms",
      summary: "List lead forms",
      description: `Lists the Facebook and Instagram lead forms of the workspace's connected Pages (or one \`integrationId\`), each with its status and how many leads Meta counts on it. A Page whose forms could not be read carries \`error\` and does not hide the others.${META_NOTE}`,
      tags: ["Ads"],
    })
    .input(listLeadFormsInputSchema)
    .output(listLeadFormsOutputSchema)
    .errors(listLeadFormsErrors)
    .handler(({ context, input }) =>
      leadForms.list({ ...input, workspaceId: context.workspace.id }),
    ),

  getLeadForm: readTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/lead-forms/{formId}",
      summary: "Get lead form",
      description: `Returns one lead form with its questions.${META_NOTE} 404 \`adsLeadFormNotFound\` when the Page has no such form.`,
      tags: ["Ads"],
    })
    .input(getLeadFormInputSchema)
    .output(leadFormDetailSchema)
    .errors(getLeadFormErrors)
    .handler(({ context, input }) =>
      leadForms.get({ ...input, workspaceId: context.workspace.id }),
    ),

  createLeadForm: readTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/lead-forms",
      summary: "Create lead form",
      description:
        "Makes a lead form on a Page: a name, the questions in order (standard `FULL_NAME`, `FIRST_NAME`, `LAST_NAME`, `EMAIL`, `PHONE`, or `CUSTOM` with a label and optional dropdown answers), a privacy policy link and optionally a thank-you page. Meta is asked once and the request is never retried: 502 `adsLeadFormCreateUnconfirmed` means Meta did not say whether the form was made, so call `ads.listLeadForms` before creating it again. 409 `adsLeadFormNameExists` when an active form of that name exists. 409 `adsLeadFormsTermsNotAccepted` (the Page admin must accept Meta's lead ads terms, the message carries Meta's link) and 403 `adsLeadFormsReconnect` (reconnect the Page with the lead ads permissions) are guided. Needs a full-access token.",
      successStatus: 201,
      tags: ["Ads"],
    })
    .input(createLeadFormInputSchema)
    .output(createLeadFormOutputSchema)
    .errors(createLeadFormErrors)
    .handler(({ context, input }) =>
      leadForms.create({ workspaceId: context.workspace.id, form: input }),
    ),

  archiveLeadForm: readTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/lead-forms/{formId}/archive",
      summary: "Archive lead form",
      description:
        "Archives a lead form (Meta does not delete forms): it stops being usable in new ads, and its leads stay. Repeating it is harmless. Needs a full-access token.",
      tags: ["Ads"],
    })
    .input(getLeadFormInputSchema)
    .output(archiveLeadFormOutputSchema)
    .errors(archiveLeadFormErrors)
    .handler(({ context, input }) =>
      leadForms.archive({ ...input, workspaceId: context.workspace.id }),
    ),

  createLeadFormTestLead: readTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/lead-forms/{formId}/test-lead",
      summary: "Send test lead",
      description:
        "Makes Meta's test lead on a form (one per form). It arrives through the normal intake and shows in `ads.listLeads` with `isTest` true, with no contact, trigger, event or counter. 409 `adsLeadTestLeadExists`: delete the old one first (`ads.deleteLeadFormTestLead`, its id from `ads.getLeadFormTestLead`). 409 `adsLeadReceiptsNotEnabled` while the lead engine is not on. Never retried: 502 `adsLeadFormCreateUnconfirmed` means Meta did not say; read the test lead before sending again. Needs a full-access token.",
      successStatus: 201,
      tags: ["Ads"],
    })
    .input(getLeadFormInputSchema)
    .output(createLeadFormTestLeadOutputSchema)
    .errors(createTestLeadErrors)
    .handler(({ context, input }) =>
      leadForms.createTestLead({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),

  getLeadFormTestLead: readTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/lead-forms/{formId}/test-lead",
      summary: "Get form test lead",
      description:
        "Lists the form's test leads (at most one) as Meta reports them, so a test lead made earlier can be found and deleted.",
      tags: ["Ads"],
    })
    .input(getLeadFormInputSchema)
    .output(getLeadFormTestLeadOutputSchema)
    .errors(getTestLeadErrors)
    .handler(({ context, input }) =>
      leadForms.getTestLeads({ ...input, workspaceId: context.workspace.id }),
    ),

  deleteLeadFormTestLead: readTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/lead-forms/{formId}/test-lead/{leadId}/delete",
      summary: "Delete form test lead",
      description:
        "Deletes the form's test lead at Meta so a new one can be sent. Only a test lead of that form can be deleted (404 `adsLeadTestLeadNotFound` otherwise); a real lead is never touched. Our copy of the test lead stays in the lead list tagged as a test. Needs a full-access token.",
      tags: ["Ads"],
    })
    .input(deleteLeadFormTestLeadInputSchema)
    .output(deleteLeadFormTestLeadOutputSchema)
    .errors(deleteTestLeadErrors)
    .handler(({ context, input }) =>
      leadForms.deleteTestLead({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),
}
