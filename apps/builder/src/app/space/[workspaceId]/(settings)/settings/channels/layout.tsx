import { notFound } from "next/navigation"
import type { ReactNode } from "react"
import { ConnectLinkDialog } from "@/features/connect-links/components/connect-link-dialog"
import { connectLinkProviders } from "@/features/connect-links/lib/link-providers"
import { InboxContactCountsProvider } from "@/features/inboxes/components/inbox-contact-count"
import { toInboxContactCounts } from "@/features/inboxes/lib/contact-counts"
import { listInboxContactCounts } from "@/features/inboxes/queries"
import { resolveGuardedWorkspaceId } from "@/lib/auth/require-workspace-permission"
import { resolveVisibleChannels } from "@/lib/workspace/resolve-visible-channels"
import { ChannelsAccordionShell } from "./channels-accordion-shell"

type SettingsChannelsLayoutProps = {
  readonly children?: ReactNode
  readonly params: Promise<{ workspaceId: string }>
}

export default async function SettingsChannelsLayout(
  props: SettingsChannelsLayoutProps,
) {
  // Authorize here too: Next.js renders nested layouts in parallel, so the
  // parent settings guard does not stop this layout's reads.
  const workspaceId = await resolveGuardedWorkspaceId(
    props.params,
    "superAdmin",
    { denied: "forbidden" },
  )

  // Visibility policy + grandfathering live in `resolveVisibleChannels` —
  // shared with each `settings/channels/<channel>/page.tsx` so the rendered
  // rows and the directly-addressable routes can never disagree.
  const [visibleChannels, counts] = await Promise.all([
    resolveVisibleChannels(workspaceId),
    listInboxContactCounts(workspaceId),
  ])
  if (!visibleChannels) {
    return notFound()
  }

  return (
    <>
      <div className="mb-3 flex justify-end">
        <ConnectLinkDialog
          providers={connectLinkProviders(visibleChannels)}
          workspaceId={workspaceId}
        />
      </div>
      <InboxContactCountsProvider counts={toInboxContactCounts(counts.data)}>
        <ChannelsAccordionShell visibleChannels={visibleChannels}>
          {props.children}
        </ChannelsAccordionShell>
      </InboxContactCountsProvider>
    </>
  )
}
