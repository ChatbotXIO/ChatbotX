"use client"

import { CheckboxGroupField } from "@chatbotx.io/ui/components/form/checkbox-field"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { RadioGroupField } from "@chatbotx.io/ui/components/form/radio-group-field"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { Loader2Icon, PlusIcon, Trash2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { TokenRevealDialog } from "@/features/integration-api/components/token-reveal-dialog"
import { createAccountTokenAction } from "../actions/create-account-token-action"
import { deleteAccountTokenAction } from "../actions/delete-account-token-action"
import {
  ACCOUNT_TOKEN_SCOPE_ORDER,
  accountScopeLabel,
} from "../lib/scope-labels"
import { createAccountTokenRequest } from "../schema/action"
import type { AccountApiTokenDto } from "../schema/dto"

type AccountApiTokensProps = { tokens: AccountApiTokenDto[] }

/** Account settings → API tokens that span every workspace the user owns. */
export function AccountApiTokens({ tokens }: AccountApiTokensProps) {
  const t = useTranslations("accountApiTokens")
  const tCommon = useTranslations()
  const formatter = useFormatter()
  const router = useRouter()

  const [createOpen, setCreateOpen] = useState(false)
  const [revealedToken, setRevealedToken] = useState<string | null>(null)
  const [deletingToken, setDeletingToken] = useState<AccountApiTokenDto | null>(
    null,
  )

  const { form, handleSubmitWithAction } = useHookFormAction(
    createAccountTokenAction,
    zodResolver(createAccountTokenRequest),
    {
      actionProps: {
        onSuccess: ({ data }) => {
          setCreateOpen(false)
          form.reset()
          if (data) {
            setRevealedToken(data.token)
          }
        },
        onError: ({ error }) => {
          toast.error(error.serverError ?? tCommon("messages.unknownError"))
        },
      },
      formProps: {
        mode: "onChange",
        defaultValues: {
          name: "",
          permission: "full",
          scopes: ["workspaces:provision", "connect_links"],
        },
      },
    },
  )

  const { execute: executeDelete, isPending: isDeleting } = useAction(
    deleteAccountTokenAction,
    {
      onSuccess: () => {
        setDeletingToken(null)
        toast.success(
          tCommon("messages.deletedSuccess", { feature: t("featureName") }),
        )
        router.refresh()
      },
      onError: ({ error }) => {
        setDeletingToken(null)
        toast.error(
          error.serverError ??
            error.validationErrors?._errors?.[0] ??
            tCommon("messages.unknownError"),
        )
        // The row may already be gone server-side — drop the stale entry.
        router.refresh()
      },
    },
  )

  const permissionLabel = (permission: AccountApiTokenDto["permission"]) =>
    permission === "full"
      ? tCommon("fields.tokenPermission.full")
      : tCommon("fields.tokenPermission.readOnly")

  const scopeOptions = ACCOUNT_TOKEN_SCOPE_ORDER.map((scope) => ({
    value: scope,
    label: accountScopeLabel(t, scope),
  }))

  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground text-sm">{t("hint")}</p>

      <div className="flex justify-end">
        <Dialog onOpenChange={setCreateOpen} open={createOpen}>
          <DialogTrigger
            render={
              <Button size="sm">
                <PlusIcon />
                {tCommon("actions.create")}
              </Button>
            }
          />
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("createDialogTitle")}</DialogTitle>
              <DialogDescription>
                {t("createDialogDescription")}
              </DialogDescription>
            </DialogHeader>
            <Form {...form}>
              <form
                className="flex flex-col gap-4"
                onSubmit={handleSubmitWithAction}
              >
                <InputField
                  label={tCommon("fields.name.label")}
                  name="name"
                  placeholder={t("namePlaceholder")}
                  required
                />
                <RadioGroupField
                  label={tCommon("fields.tokenPermission.label")}
                  name="permission"
                  options={[
                    {
                      value: "full",
                      label: tCommon("fields.tokenPermission.full"),
                    },
                    {
                      value: "read_only",
                      label: tCommon("fields.tokenPermission.readOnly"),
                    },
                  ]}
                  orientation="horizontal"
                  required
                />
                <CheckboxGroupField
                  label={t("scopesLabel")}
                  name="scopes"
                  options={scopeOptions}
                  required
                />
                <DialogFooter>
                  <DialogClose
                    render={
                      <Button type="button" variant="secondary">
                        {tCommon("actions.cancel")}
                      </Button>
                    }
                  />
                  <Button
                    disabled={
                      !form.formState.isValid || form.formState.isSubmitting
                    }
                    type="submit"
                  >
                    {form.formState.isSubmitting ? (
                      <Loader2Icon className="animate-spin" />
                    ) : null}
                    {tCommon("actions.create")}
                  </Button>
                </DialogFooter>
              </form>
            </Form>
          </DialogContent>
        </Dialog>
      </div>

      <div className="overflow-hidden rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{tCommon("fields.name.label")}</TableHead>
              <TableHead>{tCommon("fields.api.token")}</TableHead>
              <TableHead>{tCommon("fields.tokenPermission.label")}</TableHead>
              <TableHead>{t("scopesLabel")}</TableHead>
              <TableHead>{t("lastUsed")}</TableHead>
              <TableHead className="w-12" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {tokens.length === 0 && (
              <TableRow>
                <TableCell
                  className="text-muted-foreground text-sm"
                  colSpan={6}
                >
                  {t("empty")}
                </TableCell>
              </TableRow>
            )}
            {tokens.map((token) => {
              const isDeletingRow = isDeleting && deletingToken?.id === token.id
              return (
                <TableRow key={token.id}>
                  <TableCell className="font-medium">{token.name}</TableCell>
                  <TableCell>
                    <code className="text-muted-foreground text-sm">
                      {token.tokenPrefix}••••••••
                    </code>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        token.permission === "full" ? "default" : "secondary"
                      }
                    >
                      {permissionLabel(token.permission)}
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-64 whitespace-normal">
                    {token.scopes
                      .map((scope) => accountScopeLabel(t, scope))
                      .join(", ")}
                  </TableCell>
                  <TableCell>
                    {token.lastUsedAt
                      ? formatter.dateTime(new Date(token.lastUsedAt), {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })
                      : t("never")}
                  </TableCell>
                  <TableCell>
                    <Button
                      aria-label={tCommon("actions.delete")}
                      disabled={isDeletingRow}
                      onClick={() => setDeletingToken(token)}
                      size="icon"
                      variant="ghost"
                    >
                      {isDeletingRow ? (
                        <Loader2Icon className="size-4 animate-spin" />
                      ) : (
                        <Trash2Icon className="size-4" />
                      )}
                    </Button>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>

      <TokenRevealDialog
        onOpenChange={(open) => {
          if (!open) {
            setRevealedToken(null)
            router.refresh()
          }
        }}
        token={revealedToken}
      />

      <AlertDialog
        onOpenChange={(open) => {
          if (!open) {
            setDeletingToken(null)
          }
        }}
        open={Boolean(deletingToken)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {tCommon("messages.deleteFeature", { feature: t("featureName") })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {tCommon("messages.deleteConfirmation", {
                feature: deletingToken?.name ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tCommon("actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deletingToken) {
                  executeDelete({ id: deletingToken.id })
                }
              }}
            >
              {tCommon("actions.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
