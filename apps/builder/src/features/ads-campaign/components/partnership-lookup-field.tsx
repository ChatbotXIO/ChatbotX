"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { SearchIcon, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type SyntheticEvent, useState } from "react"
import {
  type PartnershipLookup,
  parsePartnershipLookup,
} from "../lib/partnership-lookup"

type Props = {
  /** Lets the section's label point at the input. */
  inputId: string
  /** The lookup in effect: the field shows a clear action while there is one. */
  lookup: PartnershipLookup | null
  onFind: (lookup: PartnershipLookup) => void
  onClear: () => void
}

/** One input above the creator posts: paste a post link or a partnership ad code to find that post. */
export function PartnershipLookupField({
  inputId,
  lookup,
  onFind,
  onClear,
}: Props) {
  const t = useTranslations()
  const [text, setText] = useState("")
  const [isInvalid, setIsInvalid] = useState(false)

  const submit = (event: SyntheticEvent) => {
    // The dialog's own form wraps this field: Enter must find, not create the ad.
    event.preventDefault()
    event.stopPropagation()
    const parsed = parsePartnershipLookup(text)
    setIsInvalid(!parsed)
    if (parsed) {
      onFind(parsed)
    }
  }
  const clear = () => {
    setText("")
    setIsInvalid(false)
    onClear()
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <Input
          aria-invalid={isInvalid}
          id={inputId}
          onChange={(event) => {
            setText(event.target.value)
            setIsInvalid(false)
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              submit(event)
            }
          }}
          placeholder={t("adsCampaign.partnership.lookup.placeholder")}
          value={text}
        />
        {lookup ? (
          <Button onClick={clear} type="button" variant="outline">
            <XIcon />
            {t("actions.clear")}
          </Button>
        ) : (
          <Button
            disabled={!text.trim()}
            onClick={submit}
            type="button"
            variant="outline"
          >
            <SearchIcon />
            {t("adsCampaign.partnership.lookup.find")}
          </Button>
        )}
      </div>
      {isInvalid && (
        <p className="text-destructive text-sm">
          {t("adsCampaign.partnership.lookup.invalid")}
        </p>
      )}
    </div>
  )
}
