import { describe, expect, it } from 'vitest'
import { reorderBentos } from './BentoGrid'

// 2612-DEV-1016: the guard from #660's review fix, which never reached main.
describe('reorderBentos', () => {
  const order = ['a', 'b', 'c', 'd']

  it('moves the dragged bento onto the target position', () => {
    expect(reorderBentos(order, 'a', 'c')).toEqual(['b', 'c', 'a', 'd'])
    expect(reorderBentos(order, 'd', 'b')).toEqual(['a', 'd', 'b', 'c'])
  })

  it('returns the same order, untouched, when either bento is not in it', () => {
    // Without the guard arrayMove(order, -1, n) moves the LAST bento.
    expect(reorderBentos(order, 'new', 'b')).toBe(order)
    expect(reorderBentos(order, 'a', 'new')).toBe(order)
    expect(order).toEqual(['a', 'b', 'c', 'd'])
  })
})
