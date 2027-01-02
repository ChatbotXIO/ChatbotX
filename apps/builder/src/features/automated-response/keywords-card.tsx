import type { AutomatedResponseType } from "@chatbotx.io/database/partials"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import type { ReactNode } from "react"
import { KeywordsTab } from "./keywords-tab"

interface KeywordsCardProps {
  /** The type being listed, created or edited. */
  activeType: AutomatedResponseType
  children: ReactNode
}

/** The card every keyword page sits in, headed by the Contact / Page switch. */
export function KeywordsCard({ activeType, children }: KeywordsCardProps) {
  return (
    <Card className="pt-0" pageFrame>
      <CardContent>
        <KeywordsTab activeType={activeType} />
        {children}
      </CardContent>
    </Card>
  )
}
