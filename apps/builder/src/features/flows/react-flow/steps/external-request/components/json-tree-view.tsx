"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { buildDotPropPath, type JsonPathSegment } from "./json-path"

const DEFAULT_MAX_DEPTH = 6
export const MAX_VISIBLE_CHILDREN = 100

type JsonTreeViewProps = {
  data: unknown
  onSelectPath: (path: string) => void
  maxDepth?: number
  /** How a node's path is written; defaults to the dot-prop form. */
  formatPath?: (segments: JsonPathSegment[]) => string
  /** Text of the root row; defaults to `{ }` / `[ ]`. */
  rootLabel?: string
  /**
   * For large payloads: names and strings are cut to this many characters, and
   * "show more" adds one batch of children at a time instead of all of them.
   */
  maxTextLength?: number
  /** Picks a plain value by its whole row, not by its name alone. */
  selectByValue?: boolean
}

const shorten = (text: string, maxLength: number | undefined): string =>
  maxLength !== undefined && text.length > maxLength
    ? `${text.slice(0, maxLength)}…`
    : text

const formatPrimitive = (value: unknown, maxTextLength?: number): string => {
  if (value === null) {
    return "null"
  }
  if (typeof value === "string") {
    return `"${shorten(value, maxTextLength)}"`
  }
  return String(value)
}

const isExpandable = (
  value: unknown,
): value is Record<string, unknown> | unknown[] =>
  typeof value === "object" && value !== null

export const JsonTreeView = ({
  data,
  onSelectPath,
  maxDepth = DEFAULT_MAX_DEPTH,
  formatPath = buildDotPropPath,
  rootLabel,
  maxTextLength,
  selectByValue,
}: JsonTreeViewProps) => (
  <div className="flex flex-col gap-0.5 font-mono text-xs">
    <JsonTreeNode
      depth={0}
      formatPath={formatPath}
      label={null}
      maxDepth={maxDepth}
      maxTextLength={maxTextLength}
      onSelectPath={onSelectPath}
      rootLabel={rootLabel}
      segments={[]}
      selectByValue={selectByValue}
      value={data}
    />
  </div>
)

type JsonTreeNodeProps = {
  label: string | number | null
  value: unknown
  segments: JsonPathSegment[]
  depth: number
  maxDepth: number
  onSelectPath: (path: string) => void
  formatPath: (segments: JsonPathSegment[]) => string
  rootLabel?: string
  maxTextLength?: number
  selectByValue?: boolean
}

const JsonTreeNode = ({
  label: name,
  value,
  segments,
  depth,
  maxDepth,
  onSelectPath,
  formatPath,
  rootLabel,
  maxTextLength,
  selectByValue = false,
}: JsonTreeNodeProps) => {
  const t = useTranslations()
  const [expanded, setExpanded] = useState(depth < 1)
  const [visibleCount, setVisibleCount] = useState(MAX_VISIBLE_CHILDREN)

  const path = formatPath(segments)
  const label = typeof name === "string" ? shorten(name, maxTextLength) : name

  if (selectByValue && label !== null && !isExpandable(value)) {
    return (
      <button
        className="cursor-pointer break-all ps-4 text-start text-muted-foreground hover:underline"
        onClick={() => onSelectPath(path)}
        type="button"
      >
        <span className="text-foreground">{label}</span>
        {": "}
        {formatPrimitive(value, maxTextLength)}
      </button>
    )
  }

  if (!isExpandable(value)) {
    return (
      <div className="flex items-center gap-1 ps-4">
        {label !== null && (
          <button
            className="cursor-pointer truncate text-start text-foreground hover:underline"
            onClick={() => onSelectPath(path)}
            type="button"
          >
            {label}
          </button>
        )}
        <span className="text-muted-foreground">
          {label === null ? "" : ": "}
          {formatPrimitive(value, maxTextLength)}
        </span>
      </div>
    )
  }

  const entries: [string | number, unknown][] = Array.isArray(value)
    ? value.map((item, index) => [index, item])
    : Object.entries(value)

  if (depth >= maxDepth) {
    return (
      <div className="flex items-center gap-1 ps-4">
        {label !== null && (
          <button
            className="cursor-pointer truncate text-start text-foreground hover:underline"
            onClick={() => onSelectPath(path)}
            type="button"
          >
            {label}
          </button>
        )}
        <button
          className="text-muted-foreground italic hover:underline"
          onClick={() => setExpanded(true)}
          type="button"
        >
          {t("fields.jsonSource.showMore")}
        </button>
      </div>
    )
  }

  const visibleEntries = entries.slice(0, visibleCount)
  const hiddenCount = entries.length - visibleEntries.length
  const showsAllNext = maxTextLength === undefined
  const nextCount = showsAllNext
    ? hiddenCount
    : Math.min(hiddenCount, MAX_VISIBLE_CHILDREN)

  return (
    <div className={cn(depth > 0 && "ps-4")}>
      <div className="flex items-center gap-1">
        <button
          aria-label={expanded ? t("actions.collapse") : t("actions.expand")}
          className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
          onClick={() => setExpanded((prev) => !prev)}
          type="button"
        >
          {expanded ? (
            <ChevronDownIcon size={12} />
          ) : (
            <ChevronRightIcon className="rtl:rotate-180" size={12} />
          )}
        </button>
        {label === null ? (
          <span className="text-muted-foreground">
            {rootLabel ?? (Array.isArray(value) ? "[ ]" : "{ }")}
          </span>
        ) : (
          <button
            className="cursor-pointer truncate text-start text-foreground hover:underline"
            onClick={() => onSelectPath(path)}
            type="button"
          >
            {label}
          </button>
        )}
      </div>

      {expanded && (
        <div className="flex flex-col gap-0.5">
          {visibleEntries.map(([key, childValue]) => (
            <JsonTreeNode
              depth={depth + 1}
              formatPath={formatPath}
              key={key}
              label={key}
              maxDepth={maxDepth}
              maxTextLength={maxTextLength}
              onSelectPath={onSelectPath}
              segments={[...segments, key]}
              selectByValue={selectByValue}
              value={childValue}
            />
          ))}
          {hiddenCount > 0 && (
            <button
              className="ps-4 text-start text-muted-foreground italic hover:underline"
              onClick={() =>
                setVisibleCount(
                  // Not today's count: children added later are shown too.
                  showsAllNext
                    ? Number.POSITIVE_INFINITY
                    : visibleCount + nextCount,
                )
              }
              type="button"
            >
              {t("fields.jsonSource.showMoreCount", { count: nextCount })}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
