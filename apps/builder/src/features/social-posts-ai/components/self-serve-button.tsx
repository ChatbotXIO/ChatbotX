import { Button, type ButtonProps } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"

/**
 * "Do it myself": a dashed button beside the AI's choices. One that stands for
 * a choice (`aria-pressed`) shows when it is the chosen one, like the cards.
 */
export const SelfServeButton = ({ className, ...props }: ButtonProps) => (
  <Button
    className={cn(
      "border-muted-foreground/60 bg-card text-foreground aria-pressed:border-primary aria-pressed:border-solid aria-pressed:bg-primary/10 aria-pressed:text-primary",
      className,
    )}
    size="sm"
    type="button"
    variant="dashed"
    {...props}
  />
)
