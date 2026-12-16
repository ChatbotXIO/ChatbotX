import { Button } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { SparklesIcon } from "lucide-react"
import type { ReactNode } from "react"
import { TOUCH_HEIGHT } from "@/features/social-posts/lib/segment-styles"

type AiChipProps = {
  children: ReactNode
  onClick: () => void
  icon?: boolean
  disabled?: boolean
}

export const AiChip = ({
  children,
  onClick,
  icon = false,
  disabled = false,
}: AiChipProps) => (
  <Button
    className={cn(
      "bg-primary/10 text-primary shadow-none hover:bg-primary/20 hover:text-primary dark:hover:bg-primary/20",
      TOUCH_HEIGHT,
    )}
    disabled={disabled}
    onClick={onClick}
    size="sm"
    type="button"
    variant="ghost"
  >
    {icon ? <SparklesIcon aria-hidden /> : null}
    {children}
  </Button>
)
