import { describe, expect, it } from 'vitest'
import { appBaseUrl, joinPageUrl } from './app-url.ts'

describe('appBaseUrl (2612-DEV-1030)', () => {
  it('prefers APP_BASE_URL, without a trailing slash', () => {
    expect(appBaseUrl('https://preview.example.com/', 'https://iymwxdewcpvpjgzewtzk.supabase.co')).toBe('https://preview.example.com')
  })
  it('falls back to the production site only on PROD', () => {
    expect(appBaseUrl(undefined, 'https://ynykjpnetfwqzdnsgkkg.supabase.co')).toBe('https://www.teamenjoyvd.com')
    expect(appBaseUrl(undefined, 'https://iymwxdewcpvpjgzewtzk.supabase.co')).toBeNull()
    expect(appBaseUrl('not a url', undefined)).toBeNull()
  })
  it('builds the portal join page', () => {
    expect(joinPageUrl('https://x.test', 'e1', 'a1')).toBe('https://x.test/events/e1/join?a=a1')
  })
})
