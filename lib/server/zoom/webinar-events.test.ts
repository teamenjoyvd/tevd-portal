/** 2612-DEV-972: what a Zoom webinar event does, linked or not. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const linkedConfig = vi.fn()
const reimport = vi.fn()
const alertAdmins = vi.fn()
const discoverOne = vi.fn()
const forgetWebinar = vi.fn()
vi.mock('./sessions', () => ({
  linkedConfig: (...a: unknown[]) => linkedConfig(...a),
  reimport: (...a: unknown[]) => reimport(...a),
  alertAdmins: (...a: unknown[]) => alertAdmins(...a),
}))
vi.mock('./discovery', () => ({
  discoverOne: (...a: unknown[]) => discoverOne(...a),
  forgetWebinar: (...a: unknown[]) => forgetWebinar(...a),
}))

const { onWebinarChange } = await import('./webinar-events')
const db = {} as Parameters<typeof onWebinarChange>[0]
const config = { eventRef: '61234567890', seriesKey: null, eventType: 'hybrid', inPersonCapacity: null, onlineCapacity: null }

beforeEach(() => {
  vi.clearAllMocks()
  reimport.mockResolvedValue([])
})

describe('onWebinarChange', () => {
  it('re-reads a linked webinar at once when it changes', async () => {
    linkedConfig.mockResolvedValue(config)
    expect(await onWebinarChange(db, '61234567890', 'updated')).toBe('reimported')
    expect(reimport).toHaveBeenCalledWith(db, config)
    expect(alertAdmins).toHaveBeenCalledWith(db, [])
    expect(discoverOne).not.toHaveBeenCalled()
  })

  it("passes on the re-import's problems to admins", async () => {
    linkedConfig.mockResolvedValue(config)
    reimport.mockResolvedValue(['webinar 61234567890: Zoom settings no longer allow tickets (wrong_settings).'])
    await onWebinarChange(db, '61234567890', 'updated')
    expect(alertAdmins).toHaveBeenCalledWith(db, ['webinar 61234567890: Zoom settings no longer allow tickets (wrong_settings).'])
  })

  it('keeps the events of a linked webinar deleted in Zoom and tells admins', async () => {
    linkedConfig.mockResolvedValue(config)
    expect(await onWebinarChange(db, '61234567890', 'deleted')).toBe('alerted')
    expect(reimport).not.toHaveBeenCalled()
    expect(alertAdmins.mock.calls[0][1][0]).toContain('deleted in Zoom')
  })

  it('puts a new webinar nobody linked under Needs attention at once', async () => {
    linkedConfig.mockResolvedValue(null)
    expect(await onWebinarChange(db, '61234567890', 'created')).toBe('discovered')
    expect(discoverOne).toHaveBeenCalledWith(db, '61234567890')
    expect(reimport).not.toHaveBeenCalled()
  })

  it('drops the entry of an unlinked webinar deleted in Zoom', async () => {
    linkedConfig.mockResolvedValue(null)
    expect(await onWebinarChange(db, '61234567890', 'deleted')).toBe('forgotten')
    expect(forgetWebinar).toHaveBeenCalledWith(db, '61234567890')
    expect(discoverOne).not.toHaveBeenCalled()
  })
})
