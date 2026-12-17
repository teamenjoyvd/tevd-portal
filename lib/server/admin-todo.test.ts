import { describe, expect, it } from 'vitest'
import { countPlaces, todoItems, TODO_HREF } from './admin-todo'

describe('admin Home to-do (2612-DEV-1074)', () => {
  const none = { trips: 0, roles: 0, coOwnership: 0, los: 0, payments: 0, tickets: 0, events: 0 }

  it('shows nothing when nothing waits', () => {
    expect(todoItems(none)).toEqual([])
  })

  it('keeps only lines with work, in a fixed order, each with its page', () => {
    expect(todoItems({ ...none, events: 1, trips: 4, payments: 2 })).toEqual([
      { key: 'trips', count: 4, href: TODO_HREF.trips },
      { key: 'payments', count: 2, href: TODO_HREF.payments },
      { key: 'events', count: 1, href: TODO_HREF.events },
    ])
  })

  it('links every line to an admin page', () => {
    for (const href of Object.values(TODO_HREF)) expect(href).toMatch(/^\/admin\//)
  })

  it('counts places like the event page: cancelled and revoked do not take one', () => {
    expect(countPlaces([
      { mode: 'online', exit: null },
      { mode: 'online', exit: 'waitlisted' },
      { mode: 'online', exit: 'cancelled' },
      { mode: 'in_person', exit: null },
      { mode: 'in_person', exit: 'revoked' },
      { mode: null, exit: null },
    ])).toEqual({ online: 2, inPerson: 1 })
  })
})
