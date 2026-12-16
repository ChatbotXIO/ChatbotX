"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { useQuery } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { orpc } from "@/lib/orpc/query"
import { useConnectMeta } from "../hooks/use-connect-meta"

type AdAccountsListState = "loading" | "error" | "empty" | "ready"

function ConnectedAdAccounts({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations()
  const adAccounts = useQuery(
    orpc.integrationFacebookAdsAPI.listAdAccounts.queryOptions({
      input: { workspaceId },
    }),
  )
  const listStateOrder = [
    "loading",
    "error",
    "empty",
    "ready",
  ] as const satisfies readonly AdAccountsListState[]
  const listStateMatches = {
    loading: adAccounts.isLoading,
    error: adAccounts.isError,
    empty: (adAccounts.data?.data ?? []).length === 0,
    ready: true,
  } satisfies Record<AdAccountsListState, boolean>
  const listState =
    listStateOrder.find((status) => listStateMatches[status]) ?? "ready"

  const content = (
    {
      loading: (
        <div className="py-6 text-muted-foreground text-sm">
          {t("facebookAds.adAccounts.loading")}
        </div>
      ),
      error: (
        <div className="py-6 text-destructive text-sm">
          {t("facebookAds.adAccounts.error")}
        </div>
      ),
      empty: (
        <div className="py-6 text-muted-foreground text-sm">
          {t("ads.connectAccounts.adAccountsEmpty")}
        </div>
      ),
      ready: (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("ads.connectAccounts.adAccountName")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(adAccounts.data?.data ?? []).map((account) => (
              <TableRow key={account.id}>
                <TableCell>
                  <div className="font-medium">
                    {account.name ?? account.id}
                  </div>
                  <div className="text-muted-foreground text-xs">
                    {account.id}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ),
    } satisfies Record<AdAccountsListState, ReactNode>
  )[listState]

  return content
}

export function AdAccountsSection({
  needsReconnect,
  workspaceId,
}: {
  needsReconnect: boolean
  workspaceId: string
}) {
  const t = useTranslations()
  const { connect, isPending } = useConnectMeta(workspaceId, "settings")

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 px-4">
        {needsReconnect ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900 text-sm dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
            <span>{t("ads.connectAccounts.adAccountsReconnectBanner")}</span>
            <Button
              disabled={isPending}
              onClick={connect}
              size="sm"
              variant="outline"
            >
              {isPending && <Loader2Icon className="animate-spin" />}
              {t("ads.connectAccounts.reconnect")}
            </Button>
          </div>
        ) : (
          <ConnectedAdAccounts workspaceId={workspaceId} />
        )}
      </CardContent>
    </Card>
  )
}
