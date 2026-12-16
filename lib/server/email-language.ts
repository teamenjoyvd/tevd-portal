import { cookies } from 'next/headers'
import type { createServiceClient } from '@/lib/supabase/service'

type ServiceClient = ReturnType<typeof createServiceClient>
export type EmailLang = 'bg' | 'en'

/** What an address with no row reads (ADR-025). */
export const DEFAULT_EMAIL_LANG: EmailLang = 'bg'

const normalise = (email: string) => email.trim().toLowerCase()

/**
 * The language this visitor sees. `chosen`: they switched to it, as opposed to
 * the English every new browser starts with.
 */
export async function siteLanguage(): Promise<{ lang: EmailLang; chosen: boolean }> {
  const value = (await cookies()).get('tevd_lang')?.value
  return { lang: value === 'bg' ? 'bg' : 'en', chosen: value === 'bg' || value === 'en' }
}

/**
 * Remembers what the person behind this address reads (2612-DEV-1062). Call it
 * only for the person's own request, never for an admin acting on them. A
 * language they did not choose only fills a gap: opening the site on a new
 * phone must not turn their emails English. Writes nothing when nothing
 * changes, and never throws: the registration or purchase matters more.
 */
export async function rememberEmailLanguage(
  supabase: ServiceClient,
  email: string | null | undefined,
  { lang, chosen }: { lang: EmailLang; chosen: boolean },
): Promise<void> {
  const address = normalise(email ?? '')
  if (address === '') return
  try {
    const { data, error } = await supabase.from('email_languages').select('lang').eq('email', address).maybeSingle()
    if (error) throw error
    if (data !== null && (!chosen || data.lang === lang)) return
    const { error: writeError } = await supabase
      .from('email_languages')
      .upsert({ email: address, lang, updated_at: new Date().toISOString() }, { onConflict: 'email', ignoreDuplicates: !chosen })
    if (writeError) throw writeError
  } catch (err) {
    console.error('[email-language] not remembered', (err as { code?: string } | null)?.code ?? 'error')
  }
}

/** The language of each address, by lower-cased address. Unknown ones are absent. Throws on a read error. */
export async function emailLanguages(supabase: ServiceClient, emails: string[]): Promise<Map<string, EmailLang>> {
  const wanted = [...new Set(emails.map(normalise))].filter((e) => e !== '')
  const found = new Map<string, EmailLang>()
  // Addresses travel in the URL: keep each request short.
  for (let i = 0; i < wanted.length; i += 100) {
    const { data, error } = await supabase.from('email_languages').select('email, lang').in('email', wanted.slice(i, i + 100))
    if (error) throw error
    for (const row of data) found.set(row.email, row.lang === 'en' ? 'en' : 'bg')
  }
  return found
}

/** The language to write one email in. Never throws: an email in the default language beats none. */
export async function emailLanguage(supabase: ServiceClient, email: string): Promise<EmailLang> {
  try {
    return (await emailLanguages(supabase, [email])).get(normalise(email)) ?? DEFAULT_EMAIL_LANG
  } catch (err) {
    console.error('[email-language] not read', (err as { code?: string } | null)?.code ?? 'error')
    return DEFAULT_EMAIL_LANG
  }
}

/** An admin corrected a mistyped address: it is the same person, so the language moves along. */
export async function copyEmailLanguage(supabase: ServiceClient, from: string, to: string): Promise<void> {
  try {
    const lang = (await emailLanguages(supabase, [from])).get(normalise(from))
    if (lang !== undefined) await rememberEmailLanguage(supabase, to, { lang, chosen: false })
  } catch (err) {
    console.error('[email-language] not copied', (err as { code?: string } | null)?.code ?? 'error')
  }
}
