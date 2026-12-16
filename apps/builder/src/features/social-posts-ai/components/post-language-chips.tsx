"use client"

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@chatbotx.io/ui/components/ui/command"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  languageCodeOfName,
  languageDisplayName,
  POST_LANGUAGE_CODES,
} from "@chatbotx.io/utils/post-language"
import { CheckIcon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { useId, useState } from "react"
import { optionChipClass } from "@/features/social-posts/lib/segment-styles"
import { usePageProfile } from "../hooks/use-page-profile"

/** The profile's most used languages shown as chips: more would bury the choice. */
const MAX_PROFILE_LANGUAGES = 5

/**
 * Which language one post is written in: "Page language" (nothing sent), the
 * languages the page's posts use, and any other from a searchable list. The
 * value is a language code, or `null` for the page's own. Reads the page
 * profile of `destinationId` (the post's first page) for the chips.
 */
export const PostLanguageChips = ({
  destinationId,
  disabled = false,
  onChange,
  value,
  workspaceId,
}: {
  destinationId?: string
  disabled?: boolean
  onChange: (language: string | null) => void
  value: string | null
  workspaceId: string
}) => {
  const t = useTranslations("socialPostsAi.language")
  const locale = useLocale()
  const labelId = useId()
  const [searching, setSearching] = useState(false)
  const profile = usePageProfile(workspaceId, destinationId).data
  const pageCode = languageCodeOfName(profile?.language)
  const pageName = pageCode
    ? languageDisplayName(pageCode, locale)
    : (profile?.language ?? null)
  const usual = [
    ...new Set(
      (profile?.languages ?? []).flatMap((name) => {
        const code = languageCodeOfName(name)
        return code && code !== pageCode ? [code] : []
      }),
    ),
  ].slice(0, MAX_PROFILE_LANGUAGES)
  // A language picked under "Other…" stays on screen as a chip of its own.
  const picked = value && !usual.includes(value) ? value : null
  const options = POST_LANGUAGE_CODES.map((code) => ({
    code,
    name: languageDisplayName(code, locale),
  })).sort((a, b) => a.name.localeCompare(b.name, locale))

  const chip = (code: string) => (
    <button
      aria-pressed={value === code}
      className={optionChipClass(value === code)}
      disabled={disabled}
      key={code}
      onClick={() => onChange(code)}
      type="button"
    >
      {languageDisplayName(code, locale)}
    </button>
  )

  return (
    <fieldset aria-labelledby={labelId} className="min-w-0 space-y-1.5">
      <p className="font-semibold text-sm" id={labelId}>
        {t("label")}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          aria-pressed={value === null}
          className={optionChipClass(value === null)}
          disabled={disabled}
          onClick={() => onChange(null)}
          type="button"
        >
          {pageName ? t("byPageNamed", { name: pageName }) : t("byPage")}
        </button>
        {usual.map(chip)}
        {picked ? chip(picked) : null}
        <Popover onOpenChange={setSearching} open={searching}>
          <PopoverTrigger
            render={
              <button
                className={optionChipClass(false)}
                disabled={disabled}
                type="button"
              >
                {t("other")}
              </button>
            }
          />
          <PopoverContent align="start" className="w-64 p-0">
            <Command>
              <CommandInput placeholder={t("search")} />
              <CommandList>
                <CommandEmpty>{t("noMatch")}</CommandEmpty>
                <CommandGroup>
                  {options.map((option) => (
                    <CommandItem
                      key={option.code}
                      onSelect={() => {
                        onChange(option.code)
                        setSearching(false)
                      }}
                      value={`${option.name} ${option.code}`}
                    >
                      <span className="flex-1 truncate">{option.name}</span>
                      <CheckIcon
                        aria-hidden
                        className={cn(
                          "size-4",
                          value === option.code ? "opacity-100" : "opacity-0",
                        )}
                      />
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </div>
      <p className="text-muted-foreground text-xs">{t("hint")}</p>
    </fieldset>
  )
}
