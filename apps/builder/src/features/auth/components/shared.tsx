"use client"

import type { LegalLinks } from "@chatbotx.io/business/tenant-legal-pages"
import { CardTitle } from "@chatbotx.io/ui/components/ui/card"
import Image from "next/image"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { useTenantSettings } from "@/features/tenant"
import { useCurrentTheme } from "@/hooks/use-current-theme"

export type AuthHeaderProps = {
  title: string
}

export const AuthHeader = ({ title }: AuthHeaderProps) => {
  const currentTheme = useCurrentTheme()
  const [mounted, setMounted] = useState(false)
  const { name, logoLightUrl, logoDarkUrl } = useTenantSettings()

  useEffect(() => {
    setMounted(true)
  }, [])

  const logoUrl = currentTheme === "dark" ? logoLightUrl : logoDarkUrl

  return (
    <>
      <div className="flex items-center justify-center gap-4">
        {mounted ? (
          <Image
            alt={name}
            height={80}
            priority={true}
            src={logoUrl}
            unoptimized={true}
            width={271}
          />
        ) : (
          <div className="h-20 w-[271px]" />
        )}
      </div>

      <CardTitle className="text-slate-600 text-xl">{title}</CardTitle>
    </>
  )
}

/** The agency's hosted pages win, then its own links when not blank, then the platform's. */
export const AcceptTermsAndPolicy = ({
  hostedLinks,
}: {
  hostedLinks: LegalLinks | null
}) => {
  const t = useTranslations()
  const { policyUrl, termsOfServiceUrl } = useTenantSettings()
  const termsOfService =
    hostedLinks?.termsOfServiceUrl ||
    termsOfServiceUrl ||
    "https://chatbotx.io/terms/"
  const privacyPolicy =
    hostedLinks?.policyUrl || policyUrl || "https://chatbotx.io/privacy/"

  return (
    <div className="text-balance text-center text-muted-foreground text-xs [&_a]:underline [&_a]:underline-offset-4 hover:[&_a]:text-primary">
      <span>{t("auth.acceptTermsAndPolicy")}</span>{" "}
      <Link href={termsOfService} target="_blank">
        {t("auth.termsOfService")}
      </Link>{" "}
      <span>{t("auth.and")}</span>{" "}
      <Link href={privacyPolicy} target="_blank">
        {t("auth.privacyPolicy")}
      </Link>
    </div>
  )
}

export const OrSeparator = () => {
  const t = useTranslations()

  return (
    <div className="relative flex h-4 w-full items-center justify-center text-center text-sm">
      <hr className="w-full" />
      <span className="absolute bg-card px-2 font-medium text-foreground/60 text-sm">
        {t("auth.orContinueWith")}
      </span>
    </div>
  )
}
