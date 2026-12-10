"use client"

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { updateTenantSignupAction } from "./update-tenant-signup.action"

export function TenantSignupSettings({
  signupDisabled,
}: {
  signupDisabled: boolean
}) {
  const t = useTranslations()
  const router = useRouter()
  const [allowed, setAllowed] = useState(!signupDisabled)

  const { execute, isPending } = useAction(updateTenantSignupAction, {
    onSuccess: () => {
      toast.success(
        t("messages.updatedSuccess", { feature: t("platformSignup.title") }),
      )
      router.refresh()
    },
    onError: ({ error }) => {
      setAllowed(!signupDisabled)
      if (error.serverError) {
        toast.error(error.serverError)
      }
    },
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("platformSignup.title")}</CardTitle>
        <CardDescription>{t("platformSignup.description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex items-center gap-3">
        <Switch
          checked={allowed}
          disabled={isPending}
          id="tenant-signup-allowed"
          onCheckedChange={(checked) => {
            setAllowed(checked)
            execute({ signupDisabled: !checked })
          }}
        />
        <Label htmlFor="tenant-signup-allowed">
          {t("platformSignup.label")}
        </Label>
      </CardContent>
    </Card>
  )
}
