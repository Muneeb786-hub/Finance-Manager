import crypto from "crypto"

export type CsvRow = Record<string, string>

function parseRecords(csv: string): string[][] {
  const records: string[][] = []
  let cells: string[] = []
  let value = ""
  let quoted = false
  const endRecord = () => {
    cells.push(value.trim())
    if (cells.some(Boolean)) records.push(cells)
    cells = []
    value = ""
  }

  for (let index = 0; index < csv.length; index++) {
    const character = csv[index]
    if (character === '"') {
      if (quoted && csv[index + 1] === '"') {
        value += '"'
        index++
      } else {
        quoted = !quoted
      }
    } else if (character === "," && !quoted) {
      cells.push(value.trim())
      value = ""
    } else if ((character === "\n" || character === "\r") && !quoted) {
      endRecord()
    } else {
      value += character
    }
  }
  endRecord()
  return records
}

// "Payment Method", "paymentMethod" and "payment_method" all name the same column.
function normalizeHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "")
}

export function parseCsv(csv: string): CsvRow[] {
  const [headerRecord, ...records] = parseRecords(csv.replace(/^\uFEFF/, ""))
  if (!headerRecord) return []
  const headers = headerRecord.map(normalizeHeader)
  return records.map((values) =>
    Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]))
  )
}

/** Combine a CSV date with the optional UTC time column written by the exporter. */
export function parseCsvDate(date: string, time?: string): Date {
  if (time && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return new Date(`${date}T${time.padStart(8, "0")}Z`)
  }
  return new Date(date)
}

export function importFingerprint(userId: string, row: {
  type: string
  amount: number
  date: Date
  description: string
  categoryId: string
  accountId?: string | null
}, repeatedSourceId?: string) {
  return crypto.createHash("sha256").update([
    userId,
    row.type,
    row.amount.toFixed(4),
    row.date.toISOString(),
    row.description.trim().toLowerCase(),
    row.categoryId,
    row.accountId || "",
    ...(repeatedSourceId ? [repeatedSourceId] : []),
  ].join("|")).digest("hex")
}
