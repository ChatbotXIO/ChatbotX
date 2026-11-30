import Image from "next/image"
import { getTranslations } from "next-intl/server"
import { getTenantSettings } from "@/features/tenant/utils"
import { getOriginUrlFromHeader } from "@/lib/domain"
import { buildTemplatesHomeUrl } from "../lib/templates-home-url"
import { SignInPrompt } from "./sign-in-prompt"

type PublicTemplateHeaderProps = {
  /** Where a visitor lands after signing in: the public page that shows this header. */
  callbackUrl: string
  showSignIn: boolean
}

/** The tenant's logo and sign-in link shared by the public template pages (share link, install, store). */
export async function PublicTemplateHeader({
  callbackUrl,
  showSignIn,
}: PublicTemplateHeaderProps) {
  const [{ name, logoLightUrl, logoDarkUrl }, t, currentUrl] =
    await Promise.all([
      getTenantSettings(),
      getTranslations("auth"),
      getOriginUrlFromHeader(),
    ])
  // The root domain of the host serving this page, so a white-label tenant's
  // logo leads to its own site rather than the platform's.
  const homeUrl = buildTemplatesHomeUrl(currentUrl)

  const logo = (
    <>
      <Image
        alt={name}
        className="block h-8 w-auto dark:hidden"
        height={32}
        priority={true}
        src={logoDarkUrl}
        unoptimized={true}
        width={108}
      />
      <Image
        alt={name}
        className="hidden h-8 w-auto dark:block"
        height={32}
        priority={true}
        src={logoLightUrl}
        unoptimized={true}
        width={108}
      />
    </>
  )

  return (
    <header className="w-full border-b bg-background">
      <div className="flex h-14 items-center justify-between px-4 md:px-6">
        {homeUrl ? (
          <a
            className="flex items-center rounded-md outline-none transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring"
            href={homeUrl}
          >
            {logo}
          </a>
        ) : (
          <div className="flex items-center">{logo}</div>
        )}
        {showSignIn ? (
          <SignInPrompt
            callbackUrl={callbackUrl}
            label={t("signIn")}
            variant="ghost"
          />
        ) : null}
      </div>
    </header>
  )
}
