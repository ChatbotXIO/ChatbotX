"use client"

import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { ListChecksIcon, PenLineIcon, SparklesIcon } from "lucide-react"
import dynamic from "next/dynamic"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs"
import { PostPromptBox } from "@/features/social-posts-ai/components/post-prompt-box"
import { BlockedButton } from "./blocked-button"
import { ComposerView } from "./composer-view"

// The guided flow is a heavy island opened on demand, so its code loads only then.
const GuidedFlowPage = dynamic(
  () =>
    import("@/features/social-posts-ai/components/guided/guided-flow").then(
      (module) => module.GuidedFlowPage,
    ),
  { ssr: false },
)

const createParsers = {
  at: parseAsString,
  fromFeed: parseAsString,
  fromFeedItem: parseAsString,
  mode: parseAsStringLiteral(["write", "guided"]),
  // The guided flow: a half-made post to come back to (its state is on the server).
  resume: parseAsString,
}

type CreateMode = "guided" | "quick" | "write"

const MODES = [
  { icon: SparklesIcon, label: "posts.create.quick", mode: "quick" },
  { icon: ListChecksIcon, label: "socialPostsAi.guided.entry", mode: "guided" },
  { icon: PenLineIcon, label: "posts.create.write", mode: "write" },
] as const satisfies readonly {
  icon: typeof SparklesIcon
  label: string
  mode: CreateMode
}[]

/**
 * The three ways to make a post, the same switch on each of them: AI writes
 * it from one sentence, AI leads step by step, or I write it. Leaving a way
 * with unsaved work asks first (its own leave guard).
 */
const CreateModeSwitch = ({
  mode,
  readOnly,
  workspaceId,
}: {
  mode: CreateMode
  /** A blocked workspace cannot start the guided way, which saves a draft as it goes. */
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const base = `/space/${workspaceId}/posts/create`
  return (
    <header className="flex flex-wrap items-center gap-2">
      <h1 className="me-auto font-semibold text-lg">
        {t("posts.header.create")}
      </h1>
      <nav
        aria-label={t("posts.create.label")}
        className="flex min-w-0 items-center gap-1 overflow-x-auto rounded-lg border bg-card p-1"
      >
        {MODES.map((item) => {
          const icon = <item.icon aria-hidden />
          if (readOnly && item.mode === "guided") {
            return (
              <BlockedButton key={item.mode} variant="ghost">
                {icon}
                {t(item.label)}
              </BlockedButton>
            )
          }
          return (
            <Link
              aria-current={item.mode === mode ? "page" : undefined}
              className={cn(
                buttonVariants({ size: "sm", variant: "ghost" }),
                "shrink-0",
                item.mode === mode &&
                  "bg-primary/10 text-primary hover:bg-primary/10 hover:text-primary",
              )}
              href={item.mode === "quick" ? base : `${base}?mode=${item.mode}`}
              key={item.mode}
            >
              {icon}
              {t(item.label)}
            </Link>
          )
        })}
      </nav>
    </header>
  )
}

/**
 * `/posts/create`: the switch between the three ways, then the chosen one —
 * the AI card (default), the guided flow (`?mode=guided`) or the plain
 * composer (`?mode=write`). A calendar slot (`at`) or a feed (`fromFeed`,
 * `fromFeedItem`) already chose to write, so the composer opens at once,
 * without the switch (it would drop the slot or the feed).
 */
export const CreateStart = ({
  readOnly,
  workspaceId,
}: {
  readOnly: boolean
  workspaceId: string
}) => {
  const [query] = useQueryStates(createParsers)
  if (
    query.at !== null ||
    query.fromFeed !== null ||
    query.fromFeedItem !== null
  ) {
    return <ComposerView readOnly={readOnly} workspaceId={workspaceId} />
  }
  // A blocked workspace gets the quick card, which shows the blocked state.
  const mode: CreateMode =
    query.mode === "guided" && readOnly ? "quick" : (query.mode ?? "quick")
  const body = (() => {
    if (mode === "guided") {
      return (
        <GuidedFlowPage resumeId={query.resume} workspaceId={workspaceId} />
      )
    }
    if (mode === "write") {
      return (
        <ComposerView
          aiText={false}
          readOnly={readOnly}
          workspaceId={workspaceId}
        />
      )
    }
    return <PostPromptBox readOnly={readOnly} workspaceId={workspaceId} />
  })()

  return (
    <div className="w-full space-y-4">
      <CreateModeSwitch
        mode={mode}
        readOnly={readOnly}
        workspaceId={workspaceId}
      />
      {body}
    </div>
  )
}
