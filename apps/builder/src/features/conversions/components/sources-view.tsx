"use client"

import { useTranslations } from "next-intl"
import { parseAsStringEnum, useQueryState } from "nuqs"
import { SOURCE_SECTIONS, type SourceSection } from "../lib/destination-path"
import { AutoSendSection } from "./auto-send-section"
import { ChoiceChips } from "./choice-chips"
import { ConversionSettingsSection } from "./conversion-settings-section"
import { ImportsSection } from "./imports-section"
import { OtherSourcesSection } from "./other-sources-section"

const sectionLabelKey = {
  autoSend: "conversions.autoSend.title",
  imports: "conversions.sources.imports",
  other: "conversions.sources.other",
  settings: "conversions.sources.settings",
} as const satisfies Record<SourceSection, string>

/**
 * Where events come from: Auto send rules, file imports, the other ways (manual,
 * flows and triggers, API) and the one setting that decides how an order is
 * counted across them. The open section is in the URL, so a link lands on it.
 */
export function SourcesView() {
  const t = useTranslations()
  const [section, setSection] = useQueryState(
    "section",
    parseAsStringEnum([...SOURCE_SECTIONS]).withDefault("autoSend"),
  )

  return (
    <div className="flex flex-col gap-5">
      <h1 className="font-bold text-xl">{t("conversions.tabs.sources")}</h1>
      <ChoiceChips<SourceSection>
        label={t("conversions.tabs.sources")}
        noWrap
        onChange={(next) => setSection(next)}
        options={SOURCE_SECTIONS.map((value) => ({
          value,
          label: t(sectionLabelKey[value]),
        }))}
        value={section}
      />
      {section === "autoSend" ? <AutoSendSection /> : null}
      {section === "imports" ? <ImportsSection /> : null}
      {section === "other" ? <OtherSourcesSection /> : null}
      {section === "settings" ? <ConversionSettingsSection /> : null}
    </div>
  )
}
