"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import { ImageIcon } from "lucide-react"
import { useState } from "react"

/**
 * Post thumbnail that falls back to a neutral icon when the image is missing
 * or fails (a platform's image address expires, a stored copy is gone).
 * `className` sets the frame's size and corners (a small square by default).
 */
export const PostThumbnail = ({
  className = "size-10 rounded-md sm:size-12",
  height = 48,
  iconClassName,
  onError,
  src,
  width = 48,
}: {
  className?: string
  height?: number
  iconClassName?: string
  /** The image failed to load: the fallback icon is shown instead. */
  onError?: () => void
  src: string | null
  width?: number
}) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const showImage = Boolean(src) && failedSrc !== src
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden bg-muted text-muted-foreground",
        className,
      )}
    >
      {showImage ? (
        // biome-ignore lint/performance/noImgElement: external platform thumbnail
        // biome-ignore lint/a11y/noNoninteractiveElementInteractions: image load-failure handler, not user interaction
        <img
          alt=""
          className="size-full object-cover"
          height={height}
          loading="lazy"
          onError={() => {
            setFailedSrc(src)
            onError?.()
          }}
          referrerPolicy="no-referrer"
          src={src ?? undefined}
          width={width}
        />
      ) : (
        <ImageIcon aria-hidden="true" className={cn("size-5", iconClassName)} />
      )}
    </div>
  )
}
