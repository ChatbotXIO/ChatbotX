"use client"

import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@chatbotx.io/ui/components/ui/chart"
import { AreaChart as AC, Area, XAxis, YAxis } from "recharts"
import { useChartCardProvider } from "./chart-card-context"
import ChartHeader from "./chart-header"

type AreaChartProps = {
  title?: string
  valueLabel: string
  data: Array<{ label: string; value: number }>
  helpText?: string
  domain?: [number, number]
}

export default function AreaChart({
  title,
  valueLabel,
  data,
  helpText,
  domain,
}: AreaChartProps) {
  const hasCardProvider = useChartCardProvider()
  const content = (
    <>
      {title && <ChartHeader helpText={helpText} title={title} />}

      <CardContent>
        <ChartContainer
          config={{
            value: { label: valueLabel },
          }}
        >
          <AC data={data}>
            <XAxis dataKey="label" />
            <YAxis domain={domain} width="auto" />
            <Area
              dataKey="value"
              fill="var(--color-chart-1)"
              stroke="var(--color-chart-1)"
              type="monotone"
            />
            <ChartTooltip content={<ChartTooltipContent />} />
          </AC>
        </ChartContainer>
      </CardContent>
    </>
  )

  return hasCardProvider ? content : <Card>{content}</Card>
}
