import { formatCurrency, formatDate } from '@/lib/format'
import { footers, inLang, type EmailMessage, type Lang } from './types'

// For the team.

export function paymentToCheck(lang: Lang, p: { from: string; amount: number; forWhat: string; method: string; date: string; url: string }): EmailMessage {
  const t = inLang(lang)
  const heading = t('Ново плащане за проверка', 'New payment to check')
  const sum = formatCurrency(p.amount)
  return {
    subject: `${heading}: ${p.from}, ${sum}`,
    heading,
    facts: [
      { label: t('От', 'From'), value: p.from },
      { label: t('Сума', 'Amount'), value: sum },
      { label: t('За', 'For'), value: p.forWhat },
      { label: t('Начин', 'Method'), value: p.method },
      { label: t('Дата', 'Date'), value: formatDate(p.date) },
    ],
    button: { label: t('Проверете плащането', 'Check the payment'), url: p.url },
    footer: footers.admin(t),
  }
}

export type AttentionItem = { title: string; text: string; bad?: boolean; url: string }

export function morningSummary(lang: Lang, { items }: { items: AttentionItem[] }): EmailMessage {
  const t = inLang(lang)
  const heading = t(`За внимание днес: ${items.length}`, `Needs attention today: ${items.length}`)
  return {
    subject: heading,
    heading,
    items: items.map(({ url, ...item }) => ({ ...item, action: { label: t('Отворете', 'Open'), url } })),
    footer: footers.admin(t),
  }
}
