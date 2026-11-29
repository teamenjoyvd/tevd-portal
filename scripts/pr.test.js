import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { parseArgs, openPrArgs } = require('./pr.js')

/** 2611-DEV-839 — `npm run pr` reused a merged PR and could not take a body. */
describe('parseArgs', () => {
  it('keeps flags and reads --body-file', () => {
    const { flags, bodyFile } = parseArgs(['--no-merge', '--body-file', 'pr.md', '--watch'])
    expect([...flags]).toEqual(['--no-merge', '--watch'])
    expect(bodyFile).toBe('pr.md')
  })

  it('defaults to no body file', () => {
    expect(parseArgs([]).bodyFile).toBeNull()
  })

  it('refuses --body-file without a path', () => {
    expect(() => parseArgs(['--body-file'])).toThrow('--body-file needs a path.')
    expect(() => parseArgs(['--body-file', '--no-merge'])).toThrow('--body-file needs a path.')
  })
})

describe('openPrArgs', () => {
  it('looks up only open PRs for the branch', () => {
    const args = openPrArgs('dev/2611-DEV-769')
    expect(args.slice(0, 2)).toEqual(['pr', 'list'])
    expect(args[args.indexOf('--head') + 1]).toBe('dev/2611-DEV-769')
    expect(args[args.indexOf('--state') + 1]).toBe('open')
  })
})
