import { getTranslations } from "next-intl/server"

/**
 * Where `/webchat` sends a load from a website outside the allowed domains.
 * It reads no referer, URL parameter or webchat, so a refresh or reload can
 * only show the refusal again.
 */
export default async function WebchatUnavailablePage() {
  const t = await getTranslations("webchat.unauthorizedDomain")

  return (
    <main className="flex h-screen w-screen items-center justify-center bg-background p-6 text-center">
      <div className="max-w-sm space-y-2">
        <h1 className="font-semibold text-lg">{t("title")}</h1>
        <p className="text-muted-foreground text-sm">{t("description")}</p>
      </div>
    </main>
  )
}
