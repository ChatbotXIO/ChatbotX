"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  RadioGroup,
  RadioGroupItem,
} from "@chatbotx.io/ui/components/ui/radio-group"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { ChevronDownIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  CRAWL_MODES,
  type CrawlMode,
  isCrawlMode,
  type WebsiteDraft,
} from "../lib/website-form"

type WebsiteFormProps = {
  draft: WebsiteDraft
  error: string | null
  isBusy: boolean
  /** An empty list shows the form on its own, so there is nothing to cancel. */
  canCancel: boolean
  onChange: (patch: Partial<WebsiteDraft>) => void
  onSubmit: () => void
  onCancel: () => void
}

const CRAWL_LABEL_KEYS = {
  wholeSite: "metaBusinessAgent.websites.wholeSite",
  onlyTheseUrls: "metaBusinessAgent.websites.onlyThesePages",
} as const satisfies Record<CrawlMode, string>

const SKIP_FIELDS = [
  {
    field: "includeUrlPatterns",
    labelKey: "metaBusinessAgent.websites.onlyAddressContains",
  },
  {
    field: "excludeUrlPatterns",
    labelKey: "metaBusinessAgent.websites.skipAddressContains",
  },
  {
    field: "includeSubdomains",
    labelKey: "metaBusinessAgent.websites.onlySubdomains",
  },
  {
    field: "excludeSubdomains",
    labelKey: "metaBusinessAgent.websites.skipSubdomains",
  },
] as const satisfies readonly {
  field: keyof WebsiteDraft
  labelKey: string
}[]

/** Add or edit one website: its address, which pages to read and which to skip. */
export function WebsiteForm({
  draft,
  error,
  isBusy,
  canCancel,
  onChange,
  onSubmit,
  onCancel,
}: WebsiteFormProps) {
  const t = useTranslations()
  const canSave = draft.url.trim() !== "" && !isBusy

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (canSave) {
          onSubmit()
        }
      }}
    >
      <div className="space-y-1">
        <Label htmlFor="mba-website-url">
          {t("metaBusinessAgent.websites.address")}
        </Label>
        <Input
          disabled={isBusy}
          id="mba-website-url"
          inputMode="url"
          onChange={(event) => onChange({ url: event.target.value })}
          placeholder="https://example.com"
          value={draft.url}
        />
      </div>
      <RadioGroup
        aria-label={t("metaBusinessAgent.websites.crawlLabel")}
        className="flex flex-row flex-wrap gap-4"
        disabled={isBusy}
        onValueChange={(next) => {
          if (isCrawlMode(next)) {
            onChange({ crawl: next })
          }
        }}
        value={draft.crawl}
      >
        {CRAWL_MODES.map((mode) => (
          <div className="flex items-center gap-2" key={mode}>
            <RadioGroupItem id={`mba-website-crawl-${mode}`} value={mode} />
            <Label
              className="font-normal"
              htmlFor={`mba-website-crawl-${mode}`}
            >
              {t(CRAWL_LABEL_KEYS[mode])}
            </Label>
          </div>
        ))}
      </RadioGroup>
      {draft.crawl === "onlyTheseUrls" ? (
        <div className="space-y-1">
          <Label htmlFor="mba-website-pages">
            {t("metaBusinessAgent.websites.pageAddresses")}
          </Label>
          <Textarea
            disabled={isBusy}
            id="mba-website-pages"
            onChange={(event) => onChange({ pages: event.target.value })}
            rows={3}
            value={draft.pages}
          />
          <p className="text-muted-foreground text-xs">
            {t("metaBusinessAgent.websites.onePerLine")}
          </p>
        </div>
      ) : null}
      {/* Shown with either crawl: Meta keeps the filters with a list of pages too. */}
      <Collapsible className="space-y-2">
        <CollapsibleTrigger className="group flex items-center gap-1 text-muted-foreground text-sm">
          <ChevronDownIcon className="size-4 transition-transform group-data-[panel-open]:rotate-180" />
          {t("metaBusinessAgent.websites.skipTitle")}
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-3">
          {SKIP_FIELDS.map(({ field, labelKey }) => (
            <div className="space-y-1" key={field}>
              <Label htmlFor={`mba-website-${field}`}>{t(labelKey)}</Label>
              <Textarea
                disabled={isBusy}
                id={`mba-website-${field}`}
                onChange={(event) => onChange({ [field]: event.target.value })}
                rows={2}
                value={draft[field] ?? ""}
              />
            </div>
          ))}
          <p className="text-muted-foreground text-xs">
            {t("metaBusinessAgent.websites.skipHint")}
          </p>
        </CollapsibleContent>
      </Collapsible>
      <p className="text-muted-foreground text-xs">
        {t("metaBusinessAgent.websites.rules")}
        {draft.id ? ` ${t("metaBusinessAgent.websites.savingRestarts")}` : ""}
      </p>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        {canCancel ? (
          <Button onClick={onCancel} size="sm" type="button" variant="outline">
            {t("actions.cancel")}
          </Button>
        ) : null}
        <Button disabled={!canSave} size="sm" type="submit">
          {draft.id ? t("actions.save") : t("metaBusinessAgent.websites.add")}
        </Button>
      </div>
    </form>
  )
}
