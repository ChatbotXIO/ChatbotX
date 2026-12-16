type AiSuggestionCardProps = {
  sourceLabel: string
  title: string
  note?: string
  disabled?: boolean
  onSelect: () => void
}

export const AiSuggestionCard = ({
  sourceLabel,
  title,
  note,
  disabled = false,
  onSelect,
}: AiSuggestionCardProps) => (
  <button
    className="flex min-h-8 pointer-coarse:min-h-11 w-full cursor-pointer flex-col items-start gap-1 rounded-xl bg-primary/10 px-3.5 py-3 text-start outline-none transition-colors hover:bg-primary/15 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-wait disabled:opacity-60"
    disabled={disabled}
    onClick={onSelect}
    type="button"
  >
    <span className="font-semibold text-[11px] text-primary">
      {sourceLabel}
    </span>
    <span className="font-semibold text-[15px] text-foreground leading-snug">
      {title}
    </span>
    {note ? (
      <span className="rounded-md bg-amber-500/10 px-2 py-0.5 font-semibold text-amber-700 text-xs dark:text-amber-400">
        {note}
      </span>
    ) : null}
  </button>
)
