"use client"

import type { SocialProvider } from "@chatbotx.io/auth/server"
import type { LegalLinks } from "@chatbotx.io/business/tenant-legal-pages"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
} from "@chatbotx.io/ui/components/ui/card"
import { ArrowLeftIcon, LinkIcon, MailIcon } from "lucide-react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { isCommunity } from "@/env"
import { GenericOAuthSignIn } from "@/features/auth/generic-oauth-sign-in"
import SSOSignIn from "@/features/auth/sso-sign-in"
import type { GenericOAuthButton } from "@/lib/auth/auth-page-options"
import { withCallbackUrlParam } from "@/lib/safe-callback-url"
import { useTenantSettings } from "../tenant"
import { EmailPasswordSignIn } from "./components/email-password-sign-in"
import { MagicLinkSignIn } from "./components/magic-link-signin"
import { OAuthErrorAlert } from "./components/oauth-error-alert"
import {
  AcceptTermsAndPolicy,
  AuthHeader,
  OrSeparator,
} from "./components/shared"

type SignInMethod = "email" | "magicLink"

export type SignInFormProps = {
  /** Social providers configured for this tenant (own app or platform default). */
  enabledProviders?: SocialProvider[]
  genericOAuth?: GenericOAuthButton | null
  /** The agency's hosted Terms and Privacy pages, when it linked them; they win over its own links. */
  hostedLegalLinks: LegalLinks | null
  signUpAllowed?: boolean
}

export const SignInForm = ({
  enabledProviders = [],
  genericOAuth = null,
  hostedLegalLinks,
  signUpAllowed = true,
  ...props
}: SignInFormProps) => {
  const t = useTranslations()
  const { name } = useTenantSettings()
  const [activeMethod, setActiveMethod] = useState<SignInMethod | null>(null)
  const searchParams = useSearchParams()
  const signUpHref = withCallbackUrlParam(
    "/auth/sign-up",
    searchParams.get("callbackURL"),
  )
  const hasSocialProviders = !isCommunity() && enabledProviders.length > 0

  return (
    <div className="flex flex-col gap-6" {...props}>
      <Card>
        <CardHeader className="text-center">
          <AuthHeader title={t("auth.signInTitle", { name })} />
        </CardHeader>

        <CardContent>
          <div className="grid gap-6">
            <OAuthErrorAlert />
            {activeMethod ? (
              <>
                {activeMethod === "email" ? (
                  <EmailPasswordSignIn />
                ) : (
                  <MagicLinkSignIn />
                )}

                <Button
                  className="w-fit text-foreground/60"
                  onClick={() => setActiveMethod(null)}
                  type="button"
                  variant="ghost"
                >
                  <ArrowLeftIcon className="size-4 rtl:rotate-180" />
                  {t("actions.back")}
                </Button>
              </>
            ) : (
              <>
                {genericOAuth ? (
                  <GenericOAuthSignIn
                    displayName={genericOAuth.displayName}
                    logoUrl={genericOAuth.logoUrl}
                  />
                ) : null}
                {hasSocialProviders ? (
                  <SSOSignIn providers={enabledProviders} />
                ) : null}
                {genericOAuth || hasSocialProviders ? <OrSeparator /> : null}

                <div className="flex flex-col gap-3">
                  <Button
                    className="w-full"
                    onClick={() => setActiveMethod("email")}
                    type="button"
                    variant="outline"
                  >
                    <MailIcon />
                    {t("auth.continueWithEmail")}
                  </Button>

                  <Button
                    className="w-full"
                    onClick={() => setActiveMethod("magicLink")}
                    type="button"
                    variant="outline"
                  >
                    <LinkIcon />
                    {t("auth.continueWithMagicLink")}
                  </Button>
                </div>
              </>
            )}

            {signUpAllowed ? (
              <div className="text-center font-medium text-foreground/60 text-sm">
                {t("auth.dontHaveAnAccount")}{" "}
                <Link className="text-foreground underline" href={signUpHref}>
                  {t("auth.signUp")}
                </Link>
              </div>
            ) : null}
          </div>
        </CardContent>
      </Card>

      <AcceptTermsAndPolicy hostedLinks={hostedLegalLinks} />
    </div>
  )
}
