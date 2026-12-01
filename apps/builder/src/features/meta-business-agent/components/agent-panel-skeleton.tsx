import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"

const CHECKLIST_ROWS = ["businessInfo", "faqs", "instructions", "store"]

/** The panel's two-column geometry while the first overview loads. */
export const AgentPanelSkeleton = () => (
  <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
    <div className="flex flex-col gap-6">
      <Skeleton className="h-28 w-full" />
      <div className="flex flex-col gap-2">
        {CHECKLIST_ROWS.map((row) => (
          <Skeleton className="h-12 w-full" key={row} />
        ))}
      </div>
    </div>
    <Skeleton className="h-[520px] w-full" />
  </div>
)
