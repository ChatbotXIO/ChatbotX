import { cn } from "@chatbotx.io/ui/lib/utils"
import { SparklesIcon } from "lucide-react"

/** The violet sparkles shown beside AI Insights and Needs Attention. */
export function AiInsightsIcon({ className }: { className?: string }) {
  return (
    <SparklesIcon
      aria-hidden
      className={cn("size-4 shrink-0 text-violet-500", className)}
      data-testid="ai-insights-icon"
    />
  )
}
