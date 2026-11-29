import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { checkSummary, candidates, classify } = require('./pr-refresh.js')

/** 2611-DEV-847 — refresh auto-merge PRs against main, one at a time. */
const run = (name, status, conclusion, workflowName = 'CI') => ({ __typename: 'CheckRun', name, status, conclusion, workflowName })

describe('checkSummary', () => {
  it('sees a failing check and a running one', () => {
    expect(checkSummary([run('Lint', 'COMPLETED', 'FAILURE')])).toEqual({ failing: true, pending: false })
    expect(checkSummary([run('Build', 'IN_PROGRESS', null)])).toEqual({ failing: false, pending: true })
    expect(checkSummary([{ __typename: 'StatusContext', state: 'ERROR' }])).toEqual({ failing: true, pending: false })
  })

  it('ignores skipped checks and its own workflow', () => {
    expect(checkSummary([run('Lint', 'COMPLETED', 'SKIPPED'), run('Token', 'IN_PROGRESS', null, 'PR refresh')]))
      .toEqual({ failing: false, pending: false })
  })
})

describe('candidates', () => {
  it('keeps same-repo, non-draft auto-merge PRs, oldest first', () => {
    const base = { isDraft: false, autoMergeRequest: {}, isCrossRepository: false }
    const prs = [
      { ...base, number: 3, createdAt: '2026-11-29T10:00:00Z' },
      { ...base, number: 1, createdAt: '2026-11-28T10:00:00Z' },
      { ...base, number: 2, createdAt: '2026-11-27T10:00:00Z', isDraft: true },
      { ...base, number: 4, createdAt: '2026-11-26T10:00:00Z', autoMergeRequest: null },
      { ...base, number: 5, createdAt: '2026-11-25T10:00:00Z', isCrossRepository: true },
    ]
    expect(candidates(prs).map((p) => p.number)).toEqual([1, 3])
  })
})

describe('classify', () => {
  it('updates a PR behind main, stops at one up to date, skips a failing one', () => {
    expect(classify({ statusCheckRollup: [] }, 2)).toBe('update')
    expect(classify({ statusCheckRollup: [run('Build', 'QUEUED', null)] }, 0)).toBe('stop')
    expect(classify({ statusCheckRollup: [run('Lint', 'COMPLETED', 'FAILURE')] }, 3)).toBe('skip')
  })
})
