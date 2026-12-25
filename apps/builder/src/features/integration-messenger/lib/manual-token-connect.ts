import {
  SYSTEM_USER_PERMISSION_GUIDE as guide,
  missingOptionalScopes,
} from "@chatbotx.io/integration-messenger/scopes"
import type {
  ManualTokenConnectConfig,
  ManualTokenPreview,
  ManualTokenUpdate,
} from "@/features/channel-connect/lib/manual-token-connect"
import { client } from "@/lib/orpc/orpc"
import {
  useInvalidateOwnMetaApp,
  useOwnMetaApp,
} from "../hooks/use-own-meta-app"
import type {
  SystemUserPreviewResult,
  UpdateSystemUserTokenResponse,
} from "../schema/system-user"
import {
  SYSTEM_USER_CONFLICT_KEYS,
  SYSTEM_USER_PAGE_OUTCOME_KEYS,
  SYSTEM_USER_UNAVAILABLE_KEYS,
  systemUserErrorMessage,
  systemUserUpdateErrorMessage,
} from "./system-user-messages"
import {
  OWN_APP_WEBHOOK_FIELDS,
  SYSTEM_USER_SCOPE_FEATURE_KEYS,
} from "./system-user-permissions"

const PREFIX = "messenger.systemUser"

/** The status line of a listed Page: where it is connected, why it cannot be, or that it is ready. */
const pageStatusKey = (page: SystemUserPreviewResult["pages"][number]) => {
  if (page.connectedWhere === "other_workspace") {
    return `${PREFIX}.pages.otherWorkspace`
  }
  if (page.connectedWhere === "this_workspace") {
    return `${PREFIX}.pages.thisWorkspace`
  }
  if (!page.selectable && page.unavailableReason) {
    return SYSTEM_USER_UNAVAILABLE_KEYS[page.unavailableReason]
  }
  return `${PREFIX}.pages.ready`
}

const toPreview = (result: SystemUserPreviewResult): ManualTokenPreview => ({
  appId: result.app.appId,
  tokenExpiresAt: result.tokenExpiresAt,
  grantedScopes: result.grantedScopes,
  missingOptionalScopes: result.missingOptionalScopes ?? [],
  isOwnApp: result.app.source === "ownApp",
  items: result.pages.map((page) => ({
    id: page.pageId,
    name: page.name,
    selectable: page.selectable,
    statusKey: pageStatusKey(page),
  })),
})

const toUpdate = (
  result: UpdateSystemUserTokenResponse,
): ManualTokenUpdate => ({
  appId: result.app.appId,
  tokenExpiresAt: result.tokenExpiresAt,
  items: result.pages.map((page) => ({
    id: page.integrationId,
    name: page.name,
    updated: page.outcome === "updated",
    statusKey:
      page.outcome === "conflict" && page.conflictReason
        ? SYSTEM_USER_CONFLICT_KEYS[page.conflictReason]
        : SYSTEM_USER_PAGE_OUTCOME_KEYS[page.outcome],
    permissions: {
      granted: page.permissions.granted,
      added: page.permissions.added,
      removed: page.permissions.removed,
      stillMissing: page.permissions.granted
        ? missingOptionalScopes(page.permissions.granted)
        : [],
    },
  })),
})

// Arrow wrappers, never a bare `client.x.y` reference: the oRPC procedure
// client relies on its receiver (AGENTS.md invariant 13).
export const MESSENGER_MANUAL_TOKEN_CONNECT: ManualTokenConnectConfig = {
  messagesPrefix: PREFIX,
  guide: {
    titleKey: `${PREFIX}.connect.guideTitle`,
    steps: [
      { messageKey: `${PREFIX}.connect.guideStep1` },
      { messageKey: `${PREFIX}.connect.assignPages` },
      { messageKey: `${PREFIX}.connect.generateToken`, showScopes: true },
      { messageKey: `${PREFIX}.connect.pasteToken` },
    ],
  },
  scopes: {
    required: guide.required,
    groups: [
      {
        titleKey: `${PREFIX}.permissions.recommended`,
        scopes: guide.recommended,
      },
      { titleKey: `${PREFIX}.permissions.addOns`, scopes: guide.addOns },
    ],
    featureKeys: SYSTEM_USER_SCOPE_FEATURE_KEYS,
  },
  webhookFields: OWN_APP_WEBHOOK_FIELDS,
  preview: async (input) =>
    toPreview(
      await client.integrationMessengerAPIs.previewSystemUserPagesAPI(input),
    ),
  startSession: (input) =>
    client.integrationMessengerAPIs.startSystemUserConnectSessionAPI(input),
  updateToken: async ({ alsoOthers, ...input }) =>
    toUpdate(
      await client.integrationMessengerAPIs.updateSystemUserTokenAPI({
        ...input,
        applyTo: alsoOthers ? "same_system_user" : "page",
      }),
    ),
  errorMessage: systemUserErrorMessage,
  updateErrorMessage: systemUserUpdateErrorMessage,
  useOwnApp: useOwnMetaApp,
  useInvalidateOwnApp: useInvalidateOwnMetaApp,
}
