import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { parseArgs, openPrArgs, readyThenPush, isRealCiRun, waitForRealCi } = require('./pr.js')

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

/** 2611-DEV-809 — a draft PR shipped with npm run pr merged on all-skipped CI. */
describe('readyThenPush', () => {
  const recorder = (fail = '') => {
    const calls = []
    const run = (cmd, args) => {
      const line = `${cmd} ${args.slice(0, 2).join(' ')}`
      calls.push(line)
      return { ok: !line.startsWith(fail || '\0'), stdout: '', stderr: '' }
    }
    return { calls, run }
  }

  it('marks a draft PR ready before it pushes', () => {
    const { calls, run } = recorder()
    expect(readyThenPush('dev/2611-DEV-809', { number: 7, isDraft: true }, run)).toEqual({ ok: true })
    expect(calls).toEqual(['gh pr ready', 'git push --no-verify'])
  })

  it('only pushes when the PR is already ready or does not exist', () => {
    for (const pr of [{ number: 7, isDraft: false }, undefined]) {
      const { calls, run } = recorder()
      readyThenPush('dev/2611-DEV-809', pr, run)
      expect(calls).toEqual(['git push --no-verify'])
    }
  })

  it('does not push when the PR cannot be marked ready', () => {
    const { calls, run } = recorder('gh pr ready')
    expect(readyThenPush('dev/2611-DEV-809', { number: 7, isDraft: true }, run).ok).toBe(false)
    expect(calls).toEqual(['gh pr ready'])
  })
})

describe('isRealCiRun', () => {
  const skipped = { status: 'completed', conclusion: 'skipped' }

  it('is false for a draft-time run where every job skipped', () => {
    expect(isRealCiRun([skipped, skipped])).toBe(false)
    expect(isRealCiRun([])).toBe(false)
  })

  it('is true once any job is queued, running or finished for real', () => {
    expect(isRealCiRun([skipped, { status: 'queued', conclusion: null }])).toBe(true)
    expect(isRealCiRun([{ status: 'completed', conclusion: 'failure' }])).toBe(true)
  })
})

describe('waitForRealCi', () => {
  const SHA = 'abcdef1234567890'
  /** A fake gh: run ids per poll, and jobs per run id. */
  const fakeGh = (runsPerPoll, jobsById) => {
    let poll = 0
    return (_cmd, args) => {
      const path = args[1]
      if (path.includes('/workflows/ci.yml/runs')) {
        expect(path).toContain(`head_sha=${SHA}`)
        const ids = runsPerPoll[Math.min(poll++, runsPerPoll.length - 1)]
        return { ok: true, stdout: JSON.stringify(ids), stderr: '' }
      }
      const id = Number(path.match(/runs\/(\d+)\/jobs/)[1])
      return { ok: true, stdout: JSON.stringify(jobsById[id]), stderr: '' }
    }
  }
  const skipped = { status: 'completed', conclusion: 'skipped' }

  it('waits past the all-skipped draft run until a real run appears', () => {
    let t = 0
    const run = fakeGh([[1], [1], [2, 1]], { 1: [skipped, skipped], 2: [{ status: 'in_progress', conclusion: null }] })
    const result = waitForRealCi(SHA, { run, sleep: (ms) => (t += ms), now: () => t, pollMs: 10, timeoutMs: 1000 })
    expect(result).toEqual({ ok: true, runId: 2 })
    expect(t).toBe(20)
  })

  it('gives up without a real run, so auto-merge is never turned on', () => {
    let t = 0
    const run = fakeGh([[1]], { 1: [skipped] })
    const result = waitForRealCi(SHA, { run, sleep: (ms) => (t += ms), now: () => t, pollMs: 10, timeoutMs: 50 })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('abcdef1')
  })
})
