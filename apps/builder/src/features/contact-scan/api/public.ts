import { contactScanService } from "@chatbotx.io/business"
import {
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnSchedulingContactScan,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { listContactScanHistoryRows } from "../lib/contact-scan-history"
import { getContactScanStatus } from "../lib/get-contact-scan-status"
import {
  cancelContactScanPublicRequest,
  cancelContactScanPublicResponse,
  getContactScanStatusPublicRequest,
  getContactScanStatusResponse,
  listContactScansPublicRequest,
  listContactScansPublicResponse,
  scheduleContactScanPublicRequest,
  scheduleContactScanPublicResponse,
} from "../schema/public"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("contacts")

export const contactScanPublicRouter = {
  getStatus: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/contact-scans/status",
      summary: "Get latest Automatic Customer Scan status for inbox",
      description:
        "Returns the most recent scan's progress and result for an inbox, including how many phone numbers and emails it filled into contacts (`phoneFilledCount`, `emailFilledCount`) and how many conversations it could not read fully (`limitedCoverageCount`); each is `null` for a scan made before they were available. Use `contactScans.create` to start a new scan, or `contactScans.list` for the full history.",
      tags: ["Contacts"],
    })
    .input(getContactScanStatusPublicRequest)
    .output(getContactScanStatusResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await getContactScanStatus({
          workspaceId: context.workspace.id,
          inboxId: input.inboxId,
        }),
    ),

  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/contact-scans",
      summary: "List Automatic Customer Scan runs",
      description:
        "Returns scan history across every inbox in the workspace. Use `contactScans.getStatus` to check one inbox's latest run.",
      tags: ["Contacts"],
    })
    .input(listContactScansPublicRequest)
    .output(listContactScansPublicResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await listContactScanHistoryRows({
          workspaceId: context.workspace.id,
          integrationId: input.integrationId,
          page: input.page,
          perPage: input.perPage,
          sort: input.sort,
        }),
    ),

  create: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/contact-scans",
      summary: "Schedule Automatic Customer Scan for inbox",
      description:
        "Starts a scan that walks the inbox's existing conversations, imports contacts that never messaged first, and reads each conversation's messages to fill an EMPTY phone number or email on its contact — including contacts that already exist. A value a contact already has is never replaced. `scanFromAt` filters conversations by their last activity (not by message date) and must be in the past. Only one scan may run per inbox, with a cooldown between runs — both are rejected with 409.",
      successStatus: 202,
      tags: ["Contacts"],
    })
    .input(scheduleContactScanPublicRequest)
    .output(scheduleContactScanPublicResponse)
    .errors(possibleErrorsOnSchedulingContactScan)
    .handler(
      async ({ context, input }) =>
        await contactScanService.schedule({
          workspaceId: context.workspace.id,
          inboxId: input.inboxId,
          // A workspace token has no session user; the column is nullable.
          requestedByUserId: null,
          scanFromAt: input.scanFromAt,
        }),
    ),

  cancel: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/contact-scans/cancel",
      summary: "Cancel running Automatic Customer Scan for inbox",
      description:
        "Stops the inbox's running scan; contacts already imported are kept. Returns `cancelled: false` (not an error) when nothing is running, so it is safe to call repeatedly. A cancelled scan still counts toward the 24-hour cooldown before the next one (`contactScans.getStatus` shows `availability`), and its status reads `cancelled`. Use `contactScans.getStatus` first to see whether a scan is running.",
      tags: ["Contacts"],
    })
    .input(cancelContactScanPublicRequest)
    .output(cancelContactScanPublicResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(
      async ({ context, input }) =>
        await contactScanService.cancel({
          workspaceId: context.workspace.id,
          inboxId: input.inboxId,
        }),
    ),
}
