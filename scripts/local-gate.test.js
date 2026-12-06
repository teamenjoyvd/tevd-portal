import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { prePushHookRunsGate } = require('./local-gate.js')

// 2612-DEV-1010: the "pre-push hook is not enabled" warning asks git which
// hook it runs, instead of comparing core.hooksPath to the literal ".githooks".
const withHook = (body) => ({ gitPath: () => '/repo/.githooks/pre-push', read: () => body })

describe('prePushHookRunsGate', () => {
  it('is true for the repo hook, wherever core.hooksPath points', () => {
    expect(prePushHookRunsGate(withHook('#!/bin/sh\nexec node scripts/local-gate.js pre-push\n'))).toBe(true)
  })

  it('is true for a .git/hooks/pre-push that hands off to .githooks/pre-push', () => {
    expect(prePushHookRunsGate(withHook('#!/bin/sh\nexec "$(git rev-parse --show-toplevel)/.githooks/pre-push" "$@"\n'))).toBe(true)
  })

  it('is false for some other pre-push hook', () => {
    expect(prePushHookRunsGate(withHook('#!/bin/sh\nnpm test\n'))).toBe(false)
  })

  it('is false when there is no hook file or git cannot say', () => {
    expect(prePushHookRunsGate({ gitPath: () => '/repo/.git/hooks/pre-push', read: () => { throw new Error('ENOENT') } })).toBe(false)
    expect(prePushHookRunsGate({ gitPath: () => null })).toBe(false)
  })
})
