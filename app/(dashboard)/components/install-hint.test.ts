import { describe, expect, it } from 'vitest'
import { installKind } from './install-hint'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36'
const base = { standalone: false, dismissed: false, hasPrompt: false, userAgent: ANDROID, touchPoints: 5 }

describe('installKind (2612-DEV-978)', () => {
  it("uses the browser's own Install where it offers one", () => {
    expect(installKind({ ...base, hasPrompt: true })).toBe('prompt')
  })

  it('shows the Share steps on an iPhone and an iPad', () => {
    expect(installKind({ ...base, userAgent: IPHONE })).toBe('ios')
    expect(installKind({ ...base, userAgent: IPAD, touchPoints: 5 })).toBe('ios')
  })

  it('shows nothing on a Mac, or where installing is not offered', () => {
    expect(installKind({ ...base, userAgent: IPAD, touchPoints: 0 })).toBeNull()
    expect(installKind(base)).toBeNull()
  })

  it('shows nothing once installed or dismissed', () => {
    expect(installKind({ ...base, hasPrompt: true, standalone: true })).toBeNull()
    expect(installKind({ ...base, userAgent: IPHONE, dismissed: true })).toBeNull()
  })
})
