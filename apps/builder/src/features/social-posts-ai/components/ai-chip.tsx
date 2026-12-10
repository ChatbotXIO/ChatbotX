import { Button } from "@chatbotx.io/ui/components/ui/button"
import { SparklesIcon } from "lucide-react"
import type { ReactNode } from "react"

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
    className="h-auto min-h-11 rounded-full bg-primary/10 px-3 font-semibold text-[13px] text-primary shadow-none hover:bg-primary/20 hover:text-primary dark:hover:bg-primary/20"
    disabled={disabled}
    onClick={onClick}
    type="button"
    variant="ghost"
  >
    {icon ? <SparklesIcon aria-hidden /> : null}
    {children}
  </Button>
)
