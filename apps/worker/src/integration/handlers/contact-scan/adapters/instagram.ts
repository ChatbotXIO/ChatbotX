import {
  inboxService,
  instagramIntegrationService,
} from "@chatbotx.io/business"
import type {
  InboxModel,
  IntegrationInstagramModel,
} from "@chatbotx.io/database/types"
import { mapToChannelError as mapInstagramError } from "@chatbotx.io/integration-instagram"
import {
  fetchInstagramConversationMessages,
  listInstagramConversations,
} from "@chatbotx.io/integration-instagram/apis/sync"
import { mapToChannelError as mapInstagramFacebookError } from "@chatbotx.io/integration-instagram-facebook"
import {
  fetchInstagramFacebookConversationMessages,
  listInstagramFacebookConversations,
} from "@chatbotx.io/integration-instagram-facebook/apis/sync"
import { z } from "zod"
import {
  findCustomerParticipant,
  type GraphHistoryMessage,
  parseInstagramApiDate,
  toDiscoveryRow,
  toIncomingContact,
} from "../../coexist/instagram-normalize"
import type {
  ContactScanAdapter,
  ContactScanMessagePage,
  ContactScanPage,
} from "../adapter"
import { classifyChannelErrorForScan } from "../graph-error"
import { peakUsagePercent, readBackoffFromErrorResponse } from "../usage-signal"

type InstagramIntegrationType = IntegrationInstagramModel["type"]

/**
 * `IntegrationInstagram.auth` jsonb shape the contact-scan adapter needs —
 * same shape as `messenger-helpers.ts`'s `messengerAuthSchema`. `igId` and
 * `pageId` are read from the integration row's own columns (both `notNull`
 * for every Instagram integration, native or Facebook-linked — see
 * `packages/database/src/schema/integration-instagram.ts`), not re-parsed out
 * of `auth.metadata` the way the coexist adapters do, so this schema only
 * needs the token/version.
 */
const instagramContactScanAuthSchema = z
  .object({
    tokens: z.object({ accessToken: z.string() }).passthrough(),
    metadata: z
      .object({
        version: z.string().optional(),
        // Unified Login channels live on graph.facebook.com; absent means
        // the direct Instagram Login (graph.instagram.com).
        loginType: z.enum(["direct", "unified"]).optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough()

type NativeInstagramContactScanContext = {
  providerType: "instagram"
  inbox: InboxModel
  accessToken: string
  version: string | undefined
  /** `unified`: Meta Unified Login, read on graph.facebook.com. */
  loginType?: "direct" | "unified"
  igId: string
}

type FacebookInstagramContactScanContext = {
  providerType: "facebook"
  inbox: InboxModel
  accessToken: string
  version: string | undefined
  igId: string
  pageId: string
}

export type InstagramContactScanContext =
  | NativeInstagramContactScanContext
  | FacebookInstagramContactScanContext

type SharedContextFields = {
  inbox: InboxModel
  accessToken: string
  version: string | undefined
  igId: string
}

/**
 * Builds the type-specific context variant from the shared, already-resolved
 * fields — a table so a third Instagram account type is a compile error here
 * instead of an `if (type === "instagram") … else …` in `loadContext`.
 */
const buildContextByProviderType: Record<
  InstagramIntegrationType,
  (
    shared: SharedContextFields,
    integration: IntegrationInstagramModel,
  ) => InstagramContactScanContext
> = {
  instagram: (shared, integration) => ({
    ...shared,
    providerType: "instagram",
    loginType: instagramContactScanAuthSchema.safeParse(integration.auth).data
      ?.metadata?.loginType,
  }),
  facebook: (shared, integration) => ({
    ...shared,
    providerType: "facebook",
    pageId: integration.pageId,
  }),
}

/**
 * Lists one page of conversations from the correct underlying Graph API —
 * native Instagram Login reads from the IG user node
 * (`@chatbotx.io/integration-instagram`), Facebook-linked Instagram reads from
 * the Page node with `?platform=instagram`
 * (`@chatbotx.io/integration-instagram-facebook`) — mirroring the dispatch
 * `instagram-sync.ts`'s `instagramCoexistProvidersByType` does for coexist.
 * Takes the already-narrowed flat fields (not the union `context` object) so
 * no per-branch type narrowing/casting is needed.
 */
const listConversationsByProviderType: Record<
  InstagramIntegrationType,
  (input: {
    igId: string
    pageId: string | undefined
    accessToken: string
    version: string | undefined
    loginType: "direct" | "unified" | undefined
    cursor: string | undefined
    limit: number | undefined
  }) => ReturnType<typeof listInstagramConversations>
> = {
  instagram: ({ igId, accessToken, version, loginType, cursor, limit }) =>
    listInstagramConversations({
      igUserId: igId,
      accessToken,
      version,
      loginType,
      after: cursor,
      limit,
    }),
  facebook: ({ pageId, accessToken, version, cursor, limit }) => {
    if (!pageId) {
      return Promise.reject(
        new Error(
          "Instagram (Facebook) contact scan context is missing pageId",
        ),
      )
    }
    return listInstagramFacebookConversations({
      pageId,
      accessToken,
      version,
      after: cursor,
      limit,
    })
  },
}

/**
 * One page of a conversation's messages from the correct Graph API. Details of
 * ref-only messages are NOT looked up (that is up to 20 calls a page): a page
 * that holds one is reported as incomplete instead.
 */
const readMessagesByProviderType: Record<
  InstagramIntegrationType,
  (input: {
    conversationId: string
    accessToken: string
    version: string | undefined
    loginType: "direct" | "unified" | undefined
    cursor: string | undefined
  }) => ReturnType<typeof fetchInstagramConversationMessages>
> = {
  instagram: ({ conversationId, accessToken, version, loginType, cursor }) =>
    fetchInstagramConversationMessages({
      conversationId,
      accessToken,
      version,
      loginType,
      after: cursor,
      hydrateDetails: false,
    }),
  facebook: ({ conversationId, accessToken, version, cursor }) =>
    fetchInstagramFacebookConversationMessages({
      conversationId,
      accessToken,
      version,
      after: cursor,
      hydrateDetails: false,
    }),
}

/** Instagram via Facebook answers a deleted conversation with this code (HTTP 400, OAuthException). */
const INSTAGRAM_FACEBOOK_MESSAGE_DELETED_CODE = 9_000_001
const HTTP_BAD_REQUEST = 400

/**
 * Whether a failed MESSAGE read means the thread is gone, per provider. Only
 * the answer a real Graph response proved unambiguous: Instagram via Facebook
 * `9000001` ("This Message has been deleted by the user or the business").
 * Instagram Login has no probed answer, so none counts as gone.
 */
const isConversationUnavailableByProviderType: Record<
  InstagramIntegrationType,
  (error: unknown) => boolean
> = {
  instagram: () => false,
  facebook: (error) => {
    const mapped = mapInstagramFacebookError(error)
    return (
      mapped.code === INSTAGRAM_FACEBOOK_MESSAGE_DELETED_CODE &&
      mapped.httpStatusCode === HTTP_BAD_REQUEST
    )
  },
}

/** A message the page listed by id only: no time, author, text or media came with it. */
const isRefOnly = (message: GraphHistoryMessage): boolean =>
  message.created_time === undefined &&
  message.from === undefined &&
  message.to === undefined &&
  message.message === undefined &&
  message.attachments === undefined

/**
 * Each Instagram provider has its own error mapper (the two packages carry
 * different rate-limit code tables), picked by the integration type.
 */
const mapErrorByProviderType: Record<
  InstagramIntegrationType,
  typeof mapInstagramError
> = {
  instagram: mapInstagramError,
  facebook: mapInstagramFacebookError,
}

export const instagramContactScanAdapter: ContactScanAdapter<InstagramContactScanContext> =
  {
    channel: "instagram",
    provider: "instagram",

    async loadContext({ workspaceId, integrationId }) {
      const integration =
        await instagramIntegrationService.findByIdForWorkspace({
          id: integrationId,
          workspaceId,
        })
      if (!integration) {
        return null
      }

      const parsedAuth = instagramContactScanAuthSchema.safeParse(
        integration.auth,
      )
      if (!parsedAuth.success) {
        return null
      }

      const inbox = await inboxService.find({
        where: { id: integration.inboxId, workspaceId },
      })
      if (!inbox) {
        return null
      }

      const shared: SharedContextFields = {
        inbox,
        accessToken: parsedAuth.data.tokens.accessToken,
        version: parsedAuth.data.metadata?.version,
        igId: integration.igId,
      }

      return buildContextByProviderType[integration.type](shared, integration)
    },

    async listPage({ context, cursor, limit }): Promise<ContactScanPage> {
      // No inline retry: a transient failure or a rate limit is handed back to
      // the engine, which waits through the queue instead of sleeping here.
      const page = await listConversationsByProviderType[context.providerType]({
        igId: context.igId,
        pageId:
          context.providerType === "facebook" ? context.pageId : undefined,
        accessToken: context.accessToken,
        version: context.version,
        loginType:
          context.providerType === "instagram" ? context.loginType : undefined,
        cursor,
        limit,
      })

      const entries: ContactScanPage["entries"] = []
      for (const conversation of page.data) {
        const participant = findCustomerParticipant({
          participants: conversation.participants?.data ?? [],
          messages: [],
          igId: context.igId,
        })
        if (!participant) {
          continue
        }
        entries.push({
          conversationId: conversation.id,
          contact: toIncomingContact(participant),
          updatedAt: parseInstagramApiDate(conversation.updated_time) ?? null,
        })
      }

      return {
        entries,
        after: page.after,
        usageSignal: page.appUsage
          ? {
              usagePercent: peakUsagePercent({
                callCount: page.appUsage.call_count,
                totalCputime: page.appUsage.total_cputime,
                totalTime: page.appUsage.total_time,
              }),
            }
          : null,
      }
    },

    async readMessagePage({
      context,
      conversationId,
      peerId,
      cursor,
      signal,
    }): Promise<ContactScanMessagePage> {
      signal.throwIfAborted()
      const page = await readMessagesByProviderType[context.providerType]({
        conversationId,
        accessToken: context.accessToken,
        version: context.version,
        loginType:
          context.providerType === "instagram" ? context.loginType : undefined,
        cursor,
      })
      return {
        rows: page.data.map((message) => toDiscoveryRow({ message, peerId })),
        after: page.after,
        usageSignal: page.appUsage
          ? {
              usagePercent: peakUsagePercent({
                callCount: page.appUsage.call_count,
                totalCputime: page.appUsage.total_cputime,
                totalTime: page.appUsage.total_time,
              }),
            }
          : null,
        complete: !page.data.some(isRefOnly),
      }
    },

    isConversationUnavailable: ({ error, context }) =>
      isConversationUnavailableByProviderType[context.providerType](error),

    classifyError: ({ error, context }) =>
      classifyChannelErrorForScan({
        error,
        mapToChannelError: mapErrorByProviderType[context.providerType],
      }),

    readBackoff: ({ error }) => readBackoffFromErrorResponse(error),
  }
