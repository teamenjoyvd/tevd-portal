import { describe, expect, it } from 'vitest'
import { reminderRecipient, withRecipient } from './reminders'

describe('reminderRecipient', () => {
  it('reads the name and address the scheduler wrote', () => {
    expect(reminderRecipient({ email: 'ann@example.com', name: 'Ann', event_title: 'Evening' })).toEqual({ name: 'Ann', email: 'ann@example.com' })
  })

  it('treats a missing, blank or non-text value as unknown', () => {
    expect(reminderRecipient({ email: null, name: '  ' })).toEqual({ name: null, email: null })
    expect(reminderRecipient({ email: 4 })).toEqual({ name: null, email: null })
    expect(reminderRecipient(null)).toEqual({ name: null, email: null })
    expect(reminderRecipient(['ann@example.com'])).toEqual({ name: null, email: null })
  })
})

describe('withRecipient', () => {
  it('replaces the payload with the recipient', () => {
    const row = withRecipient({ id: 'r1', status: 'pending', payload: { email: 'bo@example.com', name: 'Bo', event_title: 'Evening' } })
    expect(row).toEqual({ id: 'r1', status: 'pending', recipient: { name: 'Bo', email: 'bo@example.com' } })
    expect('payload' in row).toBe(false)
  })
})
