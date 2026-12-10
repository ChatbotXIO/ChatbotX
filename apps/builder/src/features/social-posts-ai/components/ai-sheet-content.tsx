import { DialogContent } from "@chatbotx.io/ui/components/ui/dialog"
import { cn } from "@chatbotx.io/ui/lib/utils"
import type { ComponentProps } from "react"

/** One bottom sheet on a phone, a centred dialog 480px wide from `sm` up. */
export const AiSheetContent = ({
  className,
  ...props
}: ComponentProps<typeof DialogContent>) => (
  <DialogContent
    className={cn(
      "top-auto bottom-0 max-h-[92dvh] w-full max-w-full translate-y-0 gap-3 overflow-y-auto rounded-t-3xl rounded-b-none p-5 sm:top-1/2 sm:bottom-auto sm:max-w-[480px] sm:-translate-y-1/2 sm:rounded-xl",
      className,
    )}
    showCloseButton={false}
    {...props}
  />
)
