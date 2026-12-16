// ── lib/format.ts — EET/EEST Regional Standards (ISS-0124) ─────────────────
// All date/time/currency formatting for the tevd-portal.
// Standards: Eastern European Time (EET/EEST), DD.MM.YYYY, 24h, EUR.
// timeZone is explicit on every formatter — Vercel server runs UTC; without
// this, server and client produce different strings → React hydration error #418.

import type { JSONContent } from '@tiptap/core'
import { TranslationKey } from '@/lib/i18n/translations'

export const TZ = 'Europe/Sofia'

// [2611-DEV-879] bg-BG appends the year marker "г." ("18.03.2026 г."), so
// the numeric dates are put together from parts instead of taken whole.
const SOFIA_DATE_FMT = new Intl.DateTimeFormat('bg-BG', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: TZ,
})

function sofiaDate(iso: string): string {
  const parts = SOFIA_DATE_FMT.formatToParts(new Date(iso))
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? ''
  return `${part('day')}.${part('month')}.${part('year')}`
}

/** 18.03.2026 */
export function formatDate(iso: string): string {
  return sofiaDate(iso)
}

/** сряда, 18.03.2026 (weekday + full date, for event popups) */
export function formatLongDate(iso: string): string {
  const weekday = new Date(iso).toLocaleDateString('bg-BG', { weekday: 'long', timeZone: TZ })
  return `${weekday}, ${sofiaDate(iso)}`
}

/** 14:30 (24h) */
export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('bg-BG', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: TZ,
  })
}

/** 18.03.2026, 14:30 */
export function formatDateTime(iso: string): string {
  return `${sofiaDate(iso)}, ${formatTime(iso)}`
}

/** Вт 01.12 / Tue 01.12 — short weekday plus day.month, in the UI language (2611-DEV-843) */
export function formatWeekdayDayMonth(iso: string, lang: 'en' | 'bg'): string {
  return `${formatWeekdayShort(iso, lang)} ${formatDayMonth(iso)}`
}

/** Вт / Tue — short weekday, capitalised, in the UI language, Sofia time (2611-DEV-875) */
export function formatWeekdayShort(iso: string, lang: 'en' | 'bg'): string {
  const weekday = new Date(iso).toLocaleDateString(lang === 'bg' ? 'bg-BG' : 'en-GB', { weekday: 'short', timeZone: TZ })
  return `${weekday.charAt(0).toUpperCase()}${weekday.slice(1)}`
}

/** Вторник / Tuesday — full weekday, capitalised, Sofia time (2612-DEV-1060) */
export function formatWeekdayLong(iso: string, lang: 'en' | 'bg'): string {
  const weekday = new Date(iso).toLocaleDateString(lang === 'bg' ? 'bg-BG' : 'en-GB', { weekday: 'long', timeZone: TZ })
  return `${weekday.charAt(0).toUpperCase()}${weekday.slice(1)}`
}

const MONTHS_BG = ['яну', 'фев', 'мар', 'апр', 'май', 'юни', 'юли', 'авг', 'сеп', 'окт', 'ное', 'дек']

/** дек / Dec — short month for a date tile, Sofia time. bg-BG's own short month is a number (2612-DEV-1060) */
export function formatMonthShort(iso: string, lang: 'en' | 'bg'): string {
  const date = new Date(iso)
  return lang === 'bg'
    ? MONTHS_BG[Number(date.toLocaleDateString('en-GB', { month: 'numeric', timeZone: TZ })) - 1]
    : date.toLocaleDateString('en-GB', { month: 'short', timeZone: TZ })
}

/** 01.12 */
export function formatDayMonth(iso: string): string {
  return new Date(iso).toLocaleDateString('bg-BG', { day: '2-digit', month: '2-digit', timeZone: TZ }).replace(/\.$/, '')
}

/** 1.234,00 € */
export function formatCurrency(amount: number, currency = 'EUR'): string {
  return new Intl.NumberFormat('de-DE', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
  }).format(amount)
}

/** MAR (3-char uppercase month for iOS-style date square) */
export function calMonth(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { month: 'short', timeZone: TZ }).toUpperCase()
}

/** Day number (no leading zero) for iOS-style date square */
export function calDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', timeZone: TZ })
}

/** Wednesday, 18 March 2026 — English twin of formatLongDate, for en emails */
export function formatLongDateEn(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: TZ,
  })
}

/** 18 Mar 2026 — medium English date for admin/member-facing UI */
export function formatDateMediumEn(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: TZ,
  })
}

/** 18 March 2026 — long English date for profile / travel doc display */
export function formatDateLongEn(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: TZ,
  })
}

// Cached formatter for Sofia datetime-local input conversion.
// Shared by toSofiaLocalInput and fromSofiaLocalInput — creating a new
// Intl.DateTimeFormat instance on every call is expensive.
const SOFIA_INPUT_FMT = new Intl.DateTimeFormat('sv-SE', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})

/**
 * Converts a UTC ISO string to a "YYYY-MM-DDTHH:mm" string in Europe/Sofia
 * for use as the value of a <input type="datetime-local">.
 *
 * sv-SE locale produces "YYYY-MM-DD HH:mm:ss" natively — replace the space
 * with "T" and slice to 16 chars.
 */
export function toSofiaLocalInput(iso: string): string {
  return SOFIA_INPUT_FMT.format(new Date(iso)).replace(' ', 'T').slice(0, 16)
}

/**
 * Converts a "datetime-local" string (interpreted as Europe/Sofia local time)
 * to a UTC ISO string suitable for API/DB submission.
 *
 * Strategy: construct a Date from the naive string (JS treats it as local TZ),
 * then measure the Sofia offset at that instant via a sv-SE round-trip and
 * correct the UTC value. Handles DST automatically.
 *
 * Call this client-side only (uses Intl — already guaranteed since the form
 * component is 'use client').
 */
export function fromSofiaLocalInput(local: string): string {
  // Parse the naive datetime-local string as a UTC instant first
  const naiveDate = new Date(local + ':00Z')

  // Format that instant in Sofia TZ to get the Sofia wall-clock representation
  const sofiaWall = SOFIA_INPUT_FMT.format(naiveDate)

  // Parse that wall-clock back as UTC to measure the offset
  const sofiaAsUtc = new Date(sofiaWall.replace(' ', 'T') + 'Z')

  // Offset in ms: how many ms ahead Sofia is relative to UTC at this instant
  const offsetMs = naiveDate.getTime() - sofiaAsUtc.getTime()

  // True UTC = naive UTC minus offset
  return new Date(naiveDate.getTime() + offsetMs).toISOString()
}

/**
 * Today's date in Europe/Sofia local time, as "YYYY-MM-DD".
 *
 * `new Date().toISOString().slice(0, 10)` uses UTC, which lags Sofia by up
 * to 3h (EEST) — at Sofia 00:30 that still returns yesterday's UTC date.
 * Use this wherever a DATE-column filter needs the Sofia calendar day.
 */
export function todayInSofia(): string {
  return SOFIA_INPUT_FMT.format(new Date()).slice(0, 10)
}

/**
 * Canonical relative-time formatter. Accepts an elapsed-ms diff and a typed
 * translation function. Handles clock skew (negative diff) and sub-minute
 * resolution via the 'home.time.justNow' key.
 *
 * Used by: SocialsTile (and any future component needing "X ago" strings).
 */
export function timeAgoMs(
  diff: number,
  t: (k: TranslationKey) => string,
): string {
  if (diff < 60000) return t('home.time.justNow')
  const mins  = Math.floor(diff / 60000)
  const hours = Math.floor(diff / 3600000)
  const days  = Math.floor(diff / 86400000)
  if (mins < 60)  return `${mins}${t('home.time.minutesAgo')}`
  if (hours < 24) return `${hours}${t('home.time.hoursAgo')}`
  return `${days}${t('home.time.daysAgo')}`
}

/**
 * Extracts a plain-text excerpt from a Tiptap JSONContent document.
 *
 * Walks the node tree recursively:
 * - Text leaf nodes contribute their text directly (no space inserted between
 *   adjacent text nodes sharing a parent — preserves mark-split words like
 *   <b>He</b>llo which Tiptap represents as two sibling text nodes).
 * - hardBreak nodes contribute a space.
 * - Block-level nodes (paragraph, heading, listItem) append a space after
 *   their children so consecutive blocks are separated in the excerpt.
 * Final string collapses multiple whitespace runs and trims before truncating.
 *
 * Safe to call in client components — no Tiptap extensions or generateHTML.
 * Returns '' for null input (trips created before the jsonb migration).
 */
export function excerptFromJSONContent(
  doc: JSONContent | null,
  maxLength = 160,
): string {
  if (!doc) return ''

  const parts: string[] = []

  function walk(node: JSONContent): void {
    if (node.type === 'text' && typeof node.text === 'string') {
      parts.push(node.text)
    } else if (node.type === 'hardBreak') {
      parts.push(' ')
    } else if (Array.isArray(node.content)) {
      for (const child of node.content) walk(child)
      // Separate block-level nodes with a space so consecutive paragraphs,
      // headings, and list items don't run together in the excerpt string.
      if (['paragraph', 'heading', 'listItem'].includes(node.type || '')) {
        parts.push(' ')
      }
    }
  }

  walk(doc)

  const full = parts.join('').replace(/\s+/g, ' ').trim()
  if (full.length <= maxLength) return full
  return full.slice(0, maxLength).trimEnd() + '…'
}
