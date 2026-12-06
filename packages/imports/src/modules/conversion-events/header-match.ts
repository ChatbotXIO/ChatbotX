import {
  type ConversionEventImportColumnMap,
  type ConversionEventImportField,
  conversionEventImportFields,
} from "@chatbotx.io/database/partials"
import { normalizeImportHeader } from "../../utils"

/**
 * The header of each field in every language of the builder's conversion
 * import template (`conversionImport.template` in the locale files), so a file
 * made from the template in any language imports with no `columnMap`. A test
 * checks every locale's labels are recognised.
 */
const LOCALIZED_HEADER_LABELS = {
  eventId: [
    "معرّف الحدث",
    "Hadisə ID",
    "Begivenheds-ID",
    "Ereignis-ID",
    "ID del evento",
    "Tapahtuman tunnus",
    "ID de l'événement",
    "מזהה אירוע",
    "ID peristiwa",
    "ID evento",
    "イベントID",
    "Gebeurtenis-ID",
    "ID do evento",
    "ID eveniment",
    "Händelse-ID",
    "Olay kimliği",
    "事件ID",
    "Mã sự kiện",
  ],
  eventName: [
    "الحدث",
    "Hadisə",
    "Begivenhed",
    "Ereignis",
    "Evento",
    "Tapahtuma",
    "Événement",
    "אירוע",
    "Peristiwa",
    "イベント",
    "Gebeurtenis",
    "Eveniment",
    "Händelse",
    "Olay",
    "事件",
    "Sự kiện",
  ],
  eventTime: [
    "وقت الحدث",
    "Hadisə vaxtı",
    "Tidspunkt for begivenhed",
    "Ereigniszeit",
    "Hora del evento",
    "Tapahtuma-aika",
    "Heure de l'événement",
    "זמן האירוע",
    "Waktu peristiwa",
    "Ora dell'evento",
    "イベント日時",
    "Tijdstip van gebeurtenis",
    "Hora do evento",
    "Ora evenimentului",
    "Tidpunkt för händelsen",
    "Olay zamanı",
    "事件时间",
    "事件時間",
    "Thời gian",
  ],
  psid: ["PSID"],
  phone: [
    "الهاتف",
    "Telefon",
    "Teléfono",
    "Puhelin",
    "Téléphone",
    "טלפון",
    "Telepon",
    "Telefono",
    "電話番号",
    "Telefoon",
    "Telefone",
    "电话",
    "電話",
    "Số điện thoại",
  ],
  email: [
    "البريد الإلكتروني",
    "E-poçt",
    "E-mail",
    "E-Mail",
    "Correo electrónico",
    "Sähköposti",
    "אימייל",
    "Email",
    "メールアドレス",
    "E-post",
    "E-posta",
    "电子邮件",
    "電子郵件",
  ],
  orderId: [
    "معرّف الطلب",
    "Sifariş ID",
    "Ordre-ID",
    "Bestell-ID",
    "ID del pedido",
    "Tilauksen tunnus",
    "ID de commande",
    "מזהה הזמנה",
    "ID pesanan",
    "ID ordine",
    "注文ID",
    "Bestel-ID",
    "ID do pedido",
    "ID da encomenda",
    "ID comandă",
    "Order-ID",
    "Sipariş kimliği",
    "订单ID",
    "訂單ID",
    "Mã đơn hàng",
  ],
  orderNumber: [
    "Store order number",
    "Mağaza sifariş nömrəsi",
    "Butikkens ordrenummer",
    "Shop-Bestellnummer",
    "Número de pedido de la tienda",
    "Kaupan tilausnumero",
    "Numéro de commande boutique",
    "מספר הזמנה בחנות",
    "Nomor pesanan toko",
    "Numero ordine negozio",
    "ストア注文番号",
    "Winkelbestelnummer",
    "Número do pedido da loja",
    "Número da encomenda da loja",
    "Număr comandă magazin",
    "Butikens ordernummer",
    "Mağaza sipariş numarası",
    "Số đơn hàng cửa hàng",
    "店铺订单号",
    "店鋪訂單編號",
    "رقم طلب المتجر",
  ],
  value: [
    "القيمة",
    "Dəyər",
    "Værdi",
    "Wert",
    "Valor",
    "Arvo",
    "Valeur",
    "ערך",
    "Nilai",
    "Valore",
    "金額",
    "Waarde",
    "Valoare",
    "Värde",
    "Değer",
    "金额",
    "Giá trị",
  ],
  currency: [
    "العملة",
    "Valyuta",
    "Valuta",
    "Währung",
    "Moneda",
    "Valuutta",
    "Devise",
    "מטבע",
    "Mata uang",
    "通貨",
    "Moeda",
    "Monedă",
    "Para birimi",
    "币种",
    "幣別",
    "Tiền tệ",
  ],
} as const satisfies Record<ConversionEventImportField, readonly string[]>

const HEADER_CANDIDATES = {
  eventId: ["eventid", "id", "transactionid", "maevent", "masukien"],
  eventName: ["eventname", "event", "action", "type", "tensukien", "sukien"],
  eventTime: [
    "eventtime",
    "time",
    "date",
    "datetime",
    "occurredat",
    "orderdate",
    "timestamp",
    "thoigian",
    "ngay",
  ],
  psid: [
    "psid",
    "igsid",
    "messagingid",
    "pagescopedid",
    "senderid",
    "userid",
    "waid",
  ],
  phone: ["phone", "phonenumber", "mobile", "tel", "sodienthoai", "sdt"],
  email: ["email", "emailaddress", "mail"],
  orderId: ["orderid", "ordernumber", "order", "madonhang", "invoice"],
  orderNumber: ["storeordernumber", "storeorder"],
  value: ["value", "amount", "total", "revenue", "price", "giatri", "tongtien"],
  currency: ["currency", "currencycode", "tiente"],
} as const satisfies Record<ConversionEventImportField, readonly string[]>

const normalizedCandidates = Object.fromEntries(
  conversionEventImportFields.options.map((field) => [
    field,
    new Set(
      [...HEADER_CANDIDATES[field], ...LOCALIZED_HEADER_LABELS[field]].map(
        normalizeImportHeader,
      ),
    ),
  ]),
) as Record<ConversionEventImportField, Set<string>>

/** Guesses which file column feeds each field, by the header's name. A column feeds one field at most. */
export const matchConversionEventImportHeaders = (
  headers: readonly string[],
): ConversionEventImportColumnMap => {
  const matchedColumns = new Set<string>()
  const result: ConversionEventImportColumnMap = {}

  for (const field of conversionEventImportFields.options) {
    const match = headers.find(
      (header) =>
        !matchedColumns.has(header) &&
        normalizedCandidates[field].has(normalizeImportHeader(header)),
    )
    if (match) {
      result[field] = match
      matchedColumns.add(match)
    }
  }
  return result
}
