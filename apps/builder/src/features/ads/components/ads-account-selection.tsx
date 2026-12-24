"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"

type AdAccountOption = {
  id: string
  name: string | null
  /** Currency for Meta; TikTok does not list one. */
  detail: string | null
}

/** Past this many accounts the list gets a search box. */
const SEARCH_MIN_ACCOUNTS = 10

type AdAccountNetwork = "meta" | "tiktok"
type Selection = Record<AdAccountNetwork, string[] | null>

/** Whether two selections hold the same ids, in any order (null is "all"). */
const isSameSelection = (
  a: readonly string[] | null,
  b: readonly string[] | null,
): boolean =>
  a === null || b === null
    ? a === b
    : a.length === b.length && a.every((id) => b.includes(id))

/** One network: its accounts as a visible checklist. `null` = every account. */
function NetworkAccounts({
  accounts,
  canManage,
  isListComplete,
  onChange,
  title,
  value,
}: {
  accounts: readonly AdAccountOption[]
  canManage: boolean
  /** The network answered with every account it has: only then can the listing stand for "all". */
  isListComplete: boolean
  onChange: (next: string[] | null) => void
  title: string
  value: string[] | null
}) {
  const t = useTranslations()
  const [keyword, setKeyword] = useState("")
  const ticked = value ?? accounts.map((account) => account.id)
  const needle = keyword.trim().toLowerCase()
  const shown = needle
    ? accounts.filter((account) =>
        `${account.name ?? ""} ${account.id}`.toLowerCase().includes(needle),
      )
    : accounts
  const tickedListed = accounts.filter((account) =>
    ticked.includes(account.id),
  ).length
  // Every account ticked is the same as "All accounts", but only when the
  // listing is complete and the choice holds no id outside it (a disconnected
  // account stays as saved, never dropped silently).
  const commit = (ids: string[]) =>
    onChange(
      isListComplete &&
        ids.length === accounts.length &&
        accounts.every((account) => ids.includes(account.id))
        ? null
        : ids,
    )
  const toggle = (id: string) =>
    commit(
      ticked.includes(id)
        ? ticked.filter((current) => current !== id)
        : [...ticked, id],
    )

  return (
    <section
      aria-label={title}
      className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0"
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
          <span className="truncate font-medium text-sm">{title}</span>
          <span className="shrink-0 text-muted-foreground text-xs">
            {t("ads.accountSelection.count", {
              count: tickedListed,
              total: accounts.length,
            })}
          </span>
        </h3>
        {canManage ? (
          <Button
            className="shrink-0 whitespace-nowrap"
            onClick={() =>
              value === null
                ? onChange([])
                : commit([
                    ...new Set([
                      ...value,
                      ...accounts.map((account) => account.id),
                    ]),
                  ])
            }
            size="sm"
            type="button"
            variant="ghost"
          >
            {value === null
              ? t("ads.accountSelection.clearAll")
              : t("ads.accountSelection.selectAll")}
          </Button>
        ) : null}
      </div>
      {accounts.length > SEARCH_MIN_ACCOUNTS ? (
        <Input
          aria-label={t("ads.accountSelection.search")}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder={t("ads.accountSelection.search")}
          value={keyword}
        />
      ) : null}
      <ul className="flex max-h-80 flex-col overflow-y-auto rounded-md border">
        {shown.map((account) => (
          <li className="border-b last:border-b-0" key={account.id}>
            <Label className="flex min-w-0 items-center gap-3 px-3 py-2 font-normal text-sm hover:bg-muted/50">
              <Checkbox
                checked={ticked.includes(account.id)}
                disabled={!canManage}
                onCheckedChange={() => toggle(account.id)}
              />
              <span
                className="min-w-0 flex-1 truncate font-medium"
                title={account.name ?? account.id}
              >
                {account.name ?? account.id}
              </span>
              <span className="shrink-0 whitespace-nowrap text-muted-foreground text-xs">
                {account.name ? account.id : null}
                {account.detail ? ` · ${account.detail}` : null}
              </span>
            </Label>
          </li>
        ))}
        {shown.length === 0 ? (
          <li className="px-3 py-2 text-muted-foreground text-sm">
            {t("ads.accountSelection.noMatch")}
          </li>
        ) : null}
      </ul>
      {value === null ? null : (
        <p
          className={
            value.length === 0
              ? "text-destructive text-xs"
              : "text-muted-foreground text-xs"
          }
          role={value.length === 0 ? "alert" : undefined}
        >
          {value.length === 0
            ? t("ads.accountSelection.pickOne")
            : t("ads.accountSelection.laterNotIncluded")}
        </p>
      )}
    </section>
  )
}

/** The editable card: one row per network, one Save for the whole card. */
function AccountSelectionForm({
  canManage,
  isSaving,
  networks,
  onSave,
  saved,
}: {
  canManage: boolean
  isSaving: boolean
  networks: readonly {
    accounts: readonly AdAccountOption[]
    isListComplete: boolean
    network: AdAccountNetwork
    title: string
  }[]
  onSave: (changes: Partial<Selection>) => void
  saved: Selection
}) {
  const t = useTranslations()
  const [draft, setDraft] = useState<Selection>(saved)
  const changed = networks.filter(
    ({ network }) => !isSameSelection(draft[network], saved[network]),
  )
  const hasEmptyList = networks.some(
    ({ network }) => draft[network]?.length === 0,
  )
  const save = () =>
    onSave(
      Object.fromEntries(
        changed.map(({ network }) => [network, draft[network]]),
      ),
    )

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("ads.accountSelection.title")}</CardTitle>
        <CardDescription>
          {t("ads.accountSelection.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col divide-y">
        {networks.map(({ accounts, isListComplete, network, title }) => (
          <NetworkAccounts
            accounts={accounts}
            canManage={canManage && !isSaving}
            isListComplete={isListComplete}
            key={network}
            onChange={(next) =>
              setDraft((current) => ({ ...current, [network]: next }))
            }
            title={title}
            value={draft[network]}
          />
        ))}
      </CardContent>
      {canManage ? (
        <CardFooter className="justify-end gap-2">
          {changed.length > 0 && !isSaving ? (
            <Button
              onClick={() => setDraft(saved)}
              type="button"
              variant="ghost"
            >
              {t("actions.cancel")}
            </Button>
          ) : null}
          <Button
            disabled={changed.length === 0 || hasEmptyList || isSaving}
            onClick={save}
            type="button"
          >
            {isSaving ? <Loader2Icon className="animate-spin" /> : null}
            {t("actions.save")}
          </Button>
        </CardFooter>
      ) : null}
    </Card>
  )
}

/**
 * Which ad accounts the Ads menu works with, for the whole workspace: Meta ad
 * accounts and TikTok advertisers of the connections. Everyone with Ads access
 * sees the choice; members with `ads` change it. A network with no listed
 * account has nothing to choose and is not shown.
 */
export function AdsAccountSelection({
  canManage,
  workspaceId,
}: {
  canManage: boolean
  workspaceId: string
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const settings = useQuery(
    orpc.adsAPI.getSettings.queryOptions({ input: { workspaceId } }),
  )
  const metaAccounts = useQuery(
    orpc.adsAPI.listReportingAdAccounts.queryOptions({
      input: { workspaceId, includeUnselected: true },
    }),
  )
  const statuses = useQuery(
    orpc.adsAPI.listConnectionStatuses.queryOptions({
      input: { workspaceId },
    }),
  )
  const save = useMutation(
    orpc.adsAPI.updateSettings.mutationOptions({
      // Every report, filter and count of the Ads menu depends on the choice.
      onSuccess: () => {
        toast.success(t("ads.accountSelection.saved"))
        return queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
      },
      onError: () => toast.error(t("ads.accountSelection.saveError")),
    }),
  )

  if (settings.isPending || metaAccounts.isPending || statuses.isPending) {
    return <Skeleton className="h-40" />
  }
  if (!(settings.data && metaAccounts.data && statuses.data)) {
    return null
  }
  const meta: AdAccountOption[] = metaAccounts.data.data.map((account) => ({
    id: account.id,
    name: account.name,
    detail: account.currency,
  }))
  const tiktokItem = statuses.data.items.find(
    (item) => item.kind === "tiktokAds",
  )
  const tiktok: AdAccountOption[] = (tiktokItem?.advertisers ?? []).map(
    (advertiser) => ({
      id: advertiser.advertiserId,
      name: advertiser.name,
      detail: null,
    }),
  )
  if (meta.length === 0 && tiktok.length === 0) {
    return null
  }
  const { adAccounts } = settings.data
  const networks = [
    {
      accounts: meta,
      isListComplete: metaAccounts.data.complete,
      network: "meta" as const,
      title: t("ads.connections.kinds.adsWide.title"),
    },
    {
      // The advertisers are the connection's own list.
      accounts: tiktok,
      isListComplete: true,
      network: "tiktok" as const,
      title: t("ads.connections.kinds.tiktokAds.title"),
    },
  ].filter(({ accounts }) => accounts.length > 0)
  // Remount after a save or a reload so the draft starts from what is stored.
  const formKey = `${adAccounts.meta?.join(",") ?? "all"}|${adAccounts.tiktok?.join(",") ?? "all"}`

  return (
    <AccountSelectionForm
      canManage={canManage}
      isSaving={save.isPending}
      key={formKey}
      networks={networks}
      onSave={(changes) => save.mutate({ workspaceId, adAccounts: changes })}
      saved={adAccounts}
    />
  )
}
