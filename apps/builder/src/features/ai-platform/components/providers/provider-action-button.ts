import type { ButtonProps } from "@chatbotx.io/ui/components/ui/button"

/** Shared sizing; each action keeps its semantic Button variant. */
export const providerActionButtonProps = {
  size: "default",
  className: "min-w-32",
} as const satisfies Pick<ButtonProps, "size" | "className">
