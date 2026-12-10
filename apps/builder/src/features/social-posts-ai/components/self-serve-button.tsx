import { Button, type ButtonProps } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"

export const SelfServeButton = ({ className, ...props }: ButtonProps) => (
  <Button
    className={cn(
      "border-muted-foreground/60 bg-card text-foreground",
      className,
    )}
    size="sm"
    type="button"
    variant="dashed"
    {...props}
  />
)
