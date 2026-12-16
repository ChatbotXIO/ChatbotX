import { cn } from "@chatbotx.io/ui/lib/utils"

type ChoiceCardProps = {
  selected: boolean
  onSelect: () => void
  title: string
  description?: string
}

export const ChoiceCard = ({
  selected,
  onSelect,
  title,
  description,
}: ChoiceCardProps) => (
  <button
    aria-pressed={selected}
    className={cn(
      "flex min-h-8 pointer-coarse:min-h-11 w-full cursor-pointer flex-col items-start gap-1 rounded-xl border-2 bg-primary/10 px-3.5 py-3 text-start outline-none transition-colors hover:bg-primary/15 focus-visible:ring-[3px] focus-visible:ring-ring/50",
      selected ? "border-primary" : "border-transparent",
    )}
    onClick={onSelect}
    type="button"
  >
    <span className="font-semibold text-[15px] text-foreground leading-snug">
      {title}
    </span>
    {description ? (
      <span className="text-[12.5px] text-foreground/80 leading-[1.4]">
        {description}
      </span>
    ) : null}
  </button>
)
