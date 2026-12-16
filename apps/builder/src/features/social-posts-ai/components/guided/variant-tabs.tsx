"use client"

import { PROVIDER_LABELS } from "@/features/social-posts/lib/composer-state"
import type { GuidedVariant } from "../../lib/guided-flow-state"
import { SegmentTabs } from "./segment-tabs"

type Provider = GuidedVariant["provider"]

/** One tab per network the post is written for; nothing to choose with one. */
export const VariantTabs = ({
  active,
  onChange,
  scope,
  variants,
}: {
  active: Provider | undefined
  onChange: (provider: Provider) => void
  scope: string
  variants: readonly GuidedVariant[]
}) =>
  variants.length <= 1 ? null : (
    <SegmentTabs
      active={active}
      items={variants.map((variant) => ({
        label: PROVIDER_LABELS[variant.provider],
        value: variant.provider,
      }))}
      onChange={onChange}
      scope={scope}
    />
  )
