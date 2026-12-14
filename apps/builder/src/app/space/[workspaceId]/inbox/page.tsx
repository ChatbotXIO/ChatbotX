import { getIdFromParams } from "@chatbotx.io/utils"
import { Loader2Icon } from "lucide-react"
import { cookies } from "next/headers"
import { notFound } from "next/navigation"
import { Suspense } from "react"
import { FullBleed } from "@/components/full-bleed"
import { ChatLayout } from "@/features/chat/chat-layout"
import { getInboxInitialState } from "@/features/chat/queries/get-inbox-initial-state.query"
import { ChatStoreProvider } from "@/features/chat/store/chat-store-provider"
import {
  buildContactPermissionScope,
  type ContactPermissionScope,
} from "@/features/contacts/permissions"
import {
  buildConversationFilters,
  loadConversationFilterParams,
  normalizeInboxUrlFilters,
} from "@/features/conversations/lib/conversation-filter-url"
import { workspaceHasStore } from "@/features/orders/lib/workspace-has-store"
import {
  hasWorkspacePermission,
  PERMISSION_NAV,
} from "@/lib/auth/permission-routes"
import { requireContactsAccess } from "@/lib/auth/require-workspace-permission"
import { getCurrentUserAndTargetWorkspace } from "@/lib/auth/utils"
import { logger } from "@/lib/log"
import {
  conversationAccessCheckForCaller,
  type MemberScopeContext,
} from "@/lib/public-api/member-scope"

type InboxPageProps = {
  params: Promise<{ workspaceId: string }>
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}

export default async function InboxPage({
  params,
  searchParams,
}: InboxPageProps) {
  const workspaceId = getIdFromParams(await params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  await requireContactsAccess(workspaceId)

  const layout = (await cookies()).get("csm:layout:inbox")
  const savedLayout = layout ? JSON.parse(layout.value) : [25, 50, 25]
  const userAndWorkspace = await getCurrentUserAndTargetWorkspace(workspaceId)
  if (!userAndWorkspace) {
    return notFound()
  }
  const { user, targetWorkspaceMember } = userAndWorkspace
  const contactPermissionScope = buildContactPermissionScope({
    permissions: targetWorkspaceMember.permissions,
    userId: user.id,
  })
  if (!contactPermissionScope) {
    return notFound()
  }

  const query = (await searchParams) ?? {}
  const conversationId =
    typeof query.conversationId === "string" ? query.conversationId : undefined
  return (
    <FullBleed>
      <Suspense
        fallback={
          <div className="flex min-h-0 flex-1 items-center justify-center">
            <Loader2Icon className="animate-spin" />
          </div>
        }
      >
        <InboxContent
          canOpenBroadcasts={hasWorkspacePermission(
            targetWorkspaceMember.permissions,
            PERMISSION_NAV.broadcasts,
          )}
          canViewEmailAndPhone={contactPermissionScope.canViewEmailAndPhone}
          contactPermissionScope={contactPermissionScope}
          conversationId={conversationId}
          layout={savedLayout}
          memberScope={{
            workspace: { id: workspaceId },
            member: targetWorkspaceMember,
            user,
          }}
          query={query}
          workspaceId={workspaceId}
        />
      </Suspense>
    </FullBleed>
  )
}

async function InboxContent({
  canOpenBroadcasts,
  canViewEmailAndPhone,
  contactPermissionScope,
  conversationId,
  layout,
  memberScope,
  query,
  workspaceId,
}: {
  canOpenBroadcasts: boolean
  canViewEmailAndPhone: boolean
  contactPermissionScope: ContactPermissionScope
  conversationId?: string
  layout: [number, number, number]
  memberScope: MemberScopeContext
  query: Record<string, string | string[] | undefined>
  workspaceId: string
}) {
  // Hides seeded translations of conversations outside the member's scope. If
  // the scope cannot be resolved, the seed carries no translation at all
  // rather than failing the Inbox.
  const [canSeeConversation, hasStore] = await Promise.all([
    conversationAccessCheckForCaller(memberScope).catch((err: unknown) => {
      logger.warn(
        { err, workspaceId },
        "Inbox: failed to resolve the member's conversation scope",
      )
      return async () => false
    }),
    workspaceHasStore(workspaceId),
  ])
  // The filters of a shared link: normalised like the client does, so the
  // seeded first page is the one the list would load.
  const filters = buildConversationFilters(
    {},
    normalizeInboxUrlFilters(loadConversationFilterParams(query), {
      canFilterByContactInfo: canViewEmailAndPhone,
      hasStore,
    }),
  )
  const initialState = await getInboxInitialState({
    workspaceId,
    conversationId,
    contactPermissionScope,
    canSeeConversation,
    filters,
  })

  return (
    <ChatStoreProvider initialState={initialState}>
      <ChatLayout
        canOpenBroadcasts={canOpenBroadcasts}
        canViewEmailAndPhone={canViewEmailAndPhone}
        hasStore={hasStore}
        layout={layout}
        workspaceId={workspaceId}
      />
    </ChatStoreProvider>
  )
}
