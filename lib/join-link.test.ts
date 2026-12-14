import { describe, expect, it } from 'vitest'
import { joinPagePath } from './join-link'

describe('joinPagePath', () => {
  it('is the event join page with the place in ?a=, as the emails send it', () => {
    expect(joinPagePath('e1', 'a1')).toBe('/events/e1/join?a=a1')
  })
})
