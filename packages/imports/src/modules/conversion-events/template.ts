import {
  type ConversionEventImportField,
  conversionEventImportFields,
} from "@chatbotx.io/database/partials"
import ExcelJS from "exceljs"

export type ConversionEventTemplateLabels = Record<
  ConversionEventImportField,
  string
>

const FIELDS = conversionEventImportFields.options

export const createConversionEventImportTemplate = async (input: {
  sheetName: string
  labels: ConversionEventTemplateLabels
  examples: Record<ConversionEventImportField, string | number>[]
}): Promise<Buffer> => {
  const workbook = new ExcelJS.Workbook()
  const worksheet = workbook.addWorksheet(input.sheetName)
  worksheet.addRow(FIELDS.map((field) => input.labels[field]))
  for (const example of input.examples) {
    worksheet.addRow(FIELDS.map((field) => example[field]))
  }
  worksheet.getRow(1).font = { bold: true }
  worksheet.columns = FIELDS.map(() => ({ width: 24 }))
  const data = await workbook.xlsx.writeBuffer()
  return Buffer.from(data)
}
