import { describe, expect, it } from 'vitest'
import { BP_CODE, newBpCode } from './links'

describe('newBpCode (2612-DEV-1027)', () => {
  it('is eight characters with no look-alikes', () => {
    for (let i = 0; i < 200; i++) {
      const code = newBpCode()
      expect(code).toMatch(BP_CODE)
      expect(code).not.toMatch(/[01ilo]/)
    }
  })
  it('is decided by the bytes', () => {
    expect(newBpCode(Buffer.from([0, 1, 2, 3, 4, 5, 6, 30]))).toBe('abcdefg9')
  })
})
