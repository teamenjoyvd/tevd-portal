// 2612-DEV-931: one CSV writer for every export (ADR-022 R8).
//
// - A byte-order mark, so Excel opens UTF-8 (Cyrillic names) correctly.
// - `;` by default: Bulgarian Excel splits on `;`, not `,`.
// - RFC 4180 quoting and CRLF line ends.
// - Every text cell goes through csvSafe: guests type their own names, and a
//   value opening with = + - @ TAB or CR would run as a formula. Numbers are
//   written as numbers and never prefixed.

export type CsvCell = string | number | null | undefined
export type CsvOptions = { separator?: ';' | ',' }

const BOM = '﻿'

/** RFC 4180: wrap in double quotes, doubling any inside. */
export function csvQuote(value: string): string {
  return `"${value.replace(/"/g, '""')}"`
}

/**
 * Neutralises a leading formula character. Quoting does not stop a formula:
 * the CSV parser strips the quotes before the spreadsheet sees the value. A
 * leading apostrophe makes the cell text and is not shown. Text only.
 */
export function csvSafe(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
}

function cell(value: CsvCell): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  return csvQuote(csvSafe(value))
}

/** A whole file: BOM, header, rows, CRLF after each line. */
export function toCsv(header: string[], rows: CsvCell[][], options: CsvOptions = {}): string {
  const sep = options.separator ?? ';'
  const lines = [header.map(cell).join(sep), ...rows.map((r) => r.map(cell).join(sep))]
  return BOM + lines.join('\r\n') + '\r\n'
}

/** The response headers for a CSV download. */
export function csvHeaders(filename: string): HeadersInit {
  return {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename.replace(/["\r\n]/g, '')}"`,
  }
}
