import { integrationTypes } from "@chatbotx.io/database/partials"
import { z } from "zod"
import { withWorkspaceIdSchema } from "@/features/workspaces/schema/resource"
import {
  createConnectLinkBundleRequest,
  getConnectLinkBundleRequest,
  listConnectLinkBundlesRequest,
  rotateConnectLinkBundleRequest,
  updateConnectLinkBundleRequest,
} from "./bundle-request"
import { connectLinkBundleDetailResource } from "./bundle-resource"

/**
 * The Settings dialog's inputs: the public ones plus the workspace in the path.
 * A new link there takes no choices (it starts with every channel the workspace
 * can connect and never expires); the checkboxes edit it afterwards.
 */
export const listConnectLinkBundlesPrivateRequest =
  listConnectLinkBundlesRequest
    .omit({ status: true })
    .extend(withWorkspaceIdSchema.shape)
export const getConnectLinkBundlePrivateRequest =
  getConnectLinkBundleRequest.extend(withWorkspaceIdSchema.shape)
export const createConnectLinkBundlePrivateRequest =
  createConnectLinkBundleRequest
    .pick({ name: true })
    .extend(withWorkspaceIdSchema.shape)
export const updateConnectLinkBundlePrivateRequest =
  updateConnectLinkBundleRequest.extend(withWorkspaceIdSchema.shape)
export const rotateConnectLinkBundlePrivateRequest =
  rotateConnectLinkBundleRequest.extend(withWorkspaceIdSchema.shape)

/** What the detail view needs on top of the public link: which channels it may tick, and which it offers but cannot yet. */
export const connectLinkBundlePrivateDetailResource =
  connectLinkBundleDetailResource.extend({
    connectableProviders: z
      .array(integrationTypes)
      .describe("Channels this workspace can connect by link right now."),
    notSetUpProviders: z
      .array(integrationTypes)
      .describe(
        "Channels this workspace is offered for links that cannot be connected until the channel is set up in Settings.",
      ),
  })
export type ConnectLinkBundlePrivateDetail = z.infer<
  typeof connectLinkBundlePrivateDetailResource
>
