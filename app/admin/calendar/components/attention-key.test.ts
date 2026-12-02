import { describe, expect, it } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { ATTENTION_KEY } from './NeedsAttention'

// 2612-DEV-988: import, create, edit, delete, restore and sync all refresh
// ['admin-calendar']. Needs attention must refresh with them, or an imported
// webinar keeps asking to be imported until the page is reloaded.
describe('Needs attention query key', () => {
  it('is refreshed by everything that refreshes the event list', async () => {
    const qc = new QueryClient()
    qc.setQueryData(ATTENTION_KEY, { zoom: [] })
    expect(qc.getQueryState(ATTENTION_KEY)?.isInvalidated).toBe(false)
    await qc.invalidateQueries({ queryKey: ['admin-calendar'] })
    expect(qc.getQueryState(ATTENTION_KEY)?.isInvalidated).toBe(true)
  })
})
