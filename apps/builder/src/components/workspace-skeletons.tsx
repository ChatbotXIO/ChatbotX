import { DataTableSkeleton } from "@chatbotx.io/ui/components/data-table/data-table-skeleton"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import type { ReactNode } from "react"
import { FullBleed } from "@/components/full-bleed"
import { resolveActiveAnalyticsSection } from "@/features/analytics/lib/analytics-sections"

const TAB_PLACEHOLDERS = ["a", "b", "c", "d"]
const STAT_PLACEHOLDERS = ["a", "b", "c", "d"]
const INBOX_CARD_PLACEHOLDERS = ["a", "b", "c"]
const CONVERSATION_PLACEHOLDERS = ["a", "b", "c", "d", "e", "f", "g", "h"]
const MESSAGE_PLACEHOLDERS = [
  { key: "a", className: "h-10 w-2/5" },
  { key: "b", className: "ms-auto h-14 w-1/2" },
  { key: "c", className: "h-10 w-1/3" },
  { key: "d", className: "ms-auto h-10 w-2/5" },
]
const DETAIL_PLACEHOLDERS = ["a", "b", "c", "d", "e"]
const FIELD_PLACEHOLDERS = ["a", "b", "c", "d"]

/** The frame every workspace skeleton shares, so screen readers hear one busy region. */
function SkeletonFrame({
  children,
  className = "space-y-4",
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div aria-busy className={className} role="status">
      {children}
    </div>
  )
}

function PageHeaderSkeleton() {
  return (
    <div className="flex items-center justify-between gap-2">
      <Skeleton className="h-7 w-40" />
      <Skeleton className="h-9 w-28" />
    </div>
  )
}

/** A plain list page: title, primary button and a table. */
export function PageSkeleton() {
  return (
    <SkeletonFrame>
      <PageHeaderSkeleton />
      <DataTableSkeleton columnCount={5} filterCount={1} rowCount={8} />
    </SkeletonFrame>
  )
}

function TabStripSkeleton() {
  return (
    <div className="flex h-12 items-center gap-8 rounded-xl border bg-card px-4 md:px-8">
      {TAB_PLACEHOLDERS.map((key) => (
        <Skeleton className="h-4 w-20" key={key} />
      ))}
    </div>
  )
}

/** A page under a tab strip (flows, tags, settings…). */
export function TabbedTablePageSkeleton() {
  return (
    <SkeletonFrame>
      <TabStripSkeleton />
      <PageHeaderSkeleton />
      <DataTableSkeleton columnCount={5} filterCount={1} rowCount={8} />
    </SkeletonFrame>
  )
}

/**
 * The content under a tab strip, shown by `AppTab` while a tab loads. Every
 * sibling after it — the current tab's page — is hidden (kept mounted), so the
 * real strip stays in place and only the area below it changes.
 */
export function TabContentSkeleton() {
  return (
    <SkeletonFrame className="space-y-4 [&~*]:hidden">
      <PageHeaderSkeleton />
      <DataTableSkeleton columnCount={5} filterCount={1} rowCount={8} />
    </SkeletonFrame>
  )
}

function FormContentSkeleton() {
  return (
    <>
      <div className="flex items-center gap-3">
        <Skeleton className="size-9 rounded-md" />
        <Skeleton className="h-7 w-48" />
      </div>
      <div className="space-y-6 rounded-xl border bg-card p-6">
        {FIELD_PLACEHOLDERS.map((key) => (
          <div className="space-y-2" key={key}>
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-10 w-full" />
          </div>
        ))}
        <Skeleton className="h-24 w-full" />
      </div>
      <div className="flex justify-end gap-2">
        <Skeleton className="h-9 w-24" />
        <Skeleton className="h-9 w-24" />
      </div>
    </>
  )
}

/** A create/edit page: back link and title, then a card of form fields. */
export function FormPageSkeleton() {
  return (
    <SkeletonFrame>
      <FormContentSkeleton />
    </SkeletonFrame>
  )
}

/** A create/edit page under a tab strip (comment automations). */
function TabbedFormPageSkeleton() {
  return (
    <SkeletonFrame>
      <TabStripSkeleton />
      <FormContentSkeleton />
    </SkeletonFrame>
  )
}

/** The flow builder: a toolbar over a full-height canvas. */
export function FlowEditorSkeleton() {
  return (
    <FullBleed>
      <SkeletonFrame className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-14 items-center justify-between gap-3 border-b px-4">
          <Skeleton className="h-6 w-48" />
          <div className="flex gap-2">
            <Skeleton className="h-9 w-24" />
            <Skeleton className="h-9 w-24" />
          </div>
        </div>
        <div className="flex flex-1 items-center justify-center gap-16 p-8">
          <Skeleton className="h-32 w-56 rounded-xl" />
          <Skeleton className="h-40 w-56 rounded-xl" />
        </div>
      </SkeletonFrame>
    </FullBleed>
  )
}

/** The analytics content below the inbox cards: filter bar, stat tiles and charts. */
export function DashboardContentSkeleton() {
  return (
    <SkeletonFrame>
      <div className="flex flex-wrap items-center gap-2">
        <Skeleton className="h-9 w-40" />
        <Skeleton className="h-9 w-56" />
      </div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {STAT_PLACEHOLDERS.map((key) => (
          <div className="space-y-3 rounded-xl border bg-card p-4" key={key}>
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-8 w-2/3" />
          </div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-72 rounded-xl" />
        <Skeleton className="h-72 rounded-xl" />
      </div>
    </SkeletonFrame>
  )
}

/**
 * The shared Channel / Inbox / section row the dashboard layout renders above
 * every section (same width and alignment as the real row).
 */
export function DashboardSharedFilterSkeleton() {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
      <Skeleton className="h-9 w-full sm:w-72" />
      <Skeleton className="h-9 w-full sm:w-72" />
      <Skeleton className="h-9 w-full sm:w-80" />
    </div>
  )
}

/**
 * The whole analytics page: the shared inbox cards, the shared filter row and
 * its content. Dashboard pages that are not an Analytics section (they have no
 * shared row) pass `withSharedFilter={false}`.
 */
export function DashboardSkeleton({
  withSharedFilter = true,
}: {
  withSharedFilter?: boolean
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-4 overflow-hidden">
        {INBOX_CARD_PLACEHOLDERS.map((key) => (
          <Skeleton className="h-20 w-56 shrink-0 rounded-xl" key={key} />
        ))}
      </div>
      {withSharedFilter ? <DashboardSharedFilterSkeleton /> : null}
      <DashboardContentSkeleton />
    </div>
  )
}

// Sections whose every page sits under the comment channel tab strip.
const COMMENT_SECTIONS = new Set([
  "fb-comments",
  "ig-comments",
  "threads-comments",
  "tiktok-comments",
])

// Sections whose list page renders a tab strip above it.
const TABBED_SECTIONS = new Set([
  "custom-fields",
  "email-topics",
  "error-logs",
  "flows",
  "inbound-webhooks",
  "settings",
  "tags",
  "webhooks",
])

const FORM_SEGMENTS = new Set(["create", "edit", "new"])
const NUMERIC_SEGMENT = /^\d+$/

// A create/edit route, or a record page addressed by its id (`/sequences/12`).
function isFormRoute(segments: string[]) {
  const last = segments.at(-1) ?? ""
  return (
    segments.some((segment) => FORM_SEGMENTS.has(segment)) ||
    NUMERIC_SEGMENT.test(last)
  )
}

/**
 * Flow pages that render outside the workspace shell, in `(no-sidebar)`: the
 * builder canvas and its analytics (`/flows/<id>`…) and the import histories.
 */
export function isFullScreenWorkspaceRoute(pathname: string): boolean {
  // `/space/<workspaceId>/<section>/...`
  const [section, record, page] = pathname.split("/").slice(3)
  return (
    section === "flows" &&
    (NUMERIC_SEGMENT.test(record ?? "") ||
      (record === "import" && page === "histories"))
  )
}

type WorkspaceSkeletonKind =
  | "dashboard"
  | "dashboardPage"
  | "flowEditor"
  | "form"
  | "inbox"
  | "page"
  | "tabbed"
  | "tabbedForm"

/** Which skeleton matches the workspace page at `pathname`. */
export function resolveWorkspaceSkeletonKind(
  pathname: string,
): WorkspaceSkeletonKind {
  // `/space/<workspaceId>/<section>/...`
  const segments = pathname.split("/").slice(3)
  const [section] = segments

  if (section === "inbox") {
    return "inbox"
  }
  if (section === "dashboard") {
    // Only an Analytics section has the shared Channel / Inbox / section row.
    return resolveActiveAnalyticsSection(pathname)
      ? "dashboard"
      : "dashboardPage"
  }
  // The flow builder canvas: the only two-segment full-screen route.
  if (segments.length === 2 && isFullScreenWorkspaceRoute(pathname)) {
    return "flowEditor"
  }
  if (section && COMMENT_SECTIONS.has(section)) {
    return isFormRoute(segments) ? "tabbedForm" : "tabbed"
  }
  if (isFormRoute(segments)) {
    return "form"
  }
  // Every settings page sits under the settings tab strip; the sections in
  // `TABBED_SECTIONS` only show theirs on the list page.
  if (
    section === "settings" ||
    (section && segments.length === 1 && TABBED_SECTIONS.has(section))
  ) {
    return "tabbed"
  }
  return "page"
}

const SKELETON_BY_KIND: Record<WorkspaceSkeletonKind, () => ReactNode> = {
  dashboard: () => <DashboardSkeleton />,
  dashboardPage: () => <DashboardSkeleton withSharedFilter={false} />,
  flowEditor: FlowEditorSkeleton,
  form: FormPageSkeleton,
  inbox: InboxSkeleton,
  page: PageSkeleton,
  tabbed: TabbedTablePageSkeleton,
  tabbedForm: TabbedFormPageSkeleton,
}

/** Renders the skeleton shaped like the workspace page at `pathname`. */
export function WorkspaceRouteSkeleton({ pathname }: { pathname: string }) {
  const RouteSkeleton = SKELETON_BY_KIND[resolveWorkspaceSkeletonKind(pathname)]
  return <RouteSkeleton />
}

/** The inbox's three panes: conversation list, chat thread and contact details. */
export function InboxSkeleton() {
  return (
    <FullBleed>
      <SkeletonFrame className="flex min-h-0 flex-1">
        <div className="hidden w-1/4 min-w-64 flex-col gap-3 border-e p-3 md:flex">
          <Skeleton className="h-9 w-full" />
          {CONVERSATION_PLACEHOLDERS.map((key) => (
            <div className="flex items-center gap-3" key={key}>
              <Skeleton className="size-10 shrink-0 rounded-full" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            </div>
          ))}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-4 p-4">
          <div className="flex items-center gap-3">
            <Skeleton className="size-10 rounded-full" />
            <Skeleton className="h-5 w-40" />
          </div>
          <div className="flex flex-1 flex-col justify-end gap-3">
            {MESSAGE_PLACEHOLDERS.map(({ key, className }) => (
              <Skeleton className={`${className} rounded-2xl`} key={key} />
            ))}
          </div>
          <Skeleton className="h-12 w-full rounded-xl" />
        </div>
        <div className="hidden w-1/4 min-w-64 flex-col gap-3 border-s p-4 lg:flex">
          <Skeleton className="mx-auto size-16 rounded-full" />
          <Skeleton className="mx-auto h-5 w-1/2" />
          {DETAIL_PLACEHOLDERS.map((key) => (
            <Skeleton className="h-4 w-full" key={key} />
          ))}
        </div>
      </SkeletonFrame>
    </FullBleed>
  )
}
