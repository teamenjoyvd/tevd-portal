/**
 * [2608-DEV-765] The description fallback must not take a ticket or sponsor
 * link for the meeting link.
 */
import { describe, expect, it } from 'vitest'

import { extractMeetingUrl, hideHostLinks, mentionsWebinar } from './meeting-url.ts'

const ZOOM = 'https://us02web.zoom.us/j/81234567890?pwd=abc'
const EPAYGO = 'https://epaygo.bg/3640737494'
const a = (href: string, text = 'link') => `<a href="${href}">${text}</a>`

describe('extractMeetingUrl', () => {
  describe('unchanged behaviour', () => {
    it('prefers the conferenceData video entry point over any href', () => {
      const item = {
        conferenceData: {
          entryPoints: [
            { entryPointType: 'phone', uri: 'tel:+359' },
            { entryPointType: 'video', uri: 'https://meet.google.com/abc-defg-hij' },
          ],
        },
      }
      expect(extractMeetingUrl(item, a(ZOOM))).toBe('https://meet.google.com/abc-defg-hij')
    })

    it('falls back to the first entry point when none is video', () => {
      const item = { conferenceData: { entryPoints: [{ entryPointType: 'more', uri: 'https://x.example/more' }] } }
      expect(extractMeetingUrl(item, null)).toBe('https://x.example/more')
    })

    it('takes a single href, on a meeting host or not', () => {
      expect(extractMeetingUrl({}, `Join here: ${a(ZOOM)}`)).toBe(ZOOM)
      expect(extractMeetingUrl({}, a('https://example.com/stream'))).toBe('https://example.com/stream')
      expect(extractMeetingUrl({}, `<a href='${ZOOM}'>single quotes</a>`)).toBe(ZOOM)
    })

    it('returns null without a description or an href', () => {
      expect(extractMeetingUrl({}, null)).toBeNull()
      expect(extractMeetingUrl({}, 'Plain text https://us02web.zoom.us/j/1')).toBeNull()
    })
  })

  describe('epaygo and meeting link together', () => {
    it('picks the meeting link in either paste order', () => {
      expect(extractMeetingUrl({}, `Tickets ${a(EPAYGO)} Join ${a(ZOOM)}`)).toBe(ZOOM)
      expect(extractMeetingUrl({}, `Join ${a(ZOOM)} Tickets ${a(EPAYGO)}`)).toBe(ZOOM)
    })

    it('yields no meeting link from an epaygo link alone', () => {
      expect(extractMeetingUrl({}, a(EPAYGO))).toBeNull()
      expect(extractMeetingUrl({}, a('https://www.epaygo.bg/1'))).toBeNull()
    })

    it('still takes a lone unknown link beside an epaygo link', () => {
      expect(extractMeetingUrl({}, `${a(EPAYGO)} ${a('https://example.com/stream')}`)).toBe('https://example.com/stream')
    })
  })

  describe('other links in the description', () => {
    it('picks the meeting host over a sponsor or venue link above it', () => {
      const desc = `${a('https://sponsor.example')} ${a('https://maps.google.com/?q=venue')} ${a(ZOOM)}`
      expect(extractMeetingUrl({}, desc)).toBe(ZOOM)
    })

    it('takes the first of several meeting links', () => {
      expect(extractMeetingUrl({}, `${a(ZOOM)} ${a('https://teams.microsoft.com/l/meetup-join/x')}`)).toBe(ZOOM)
    })

    it('guesses nothing when several links and none is a meeting host', () => {
      expect(extractMeetingUrl({}, `${a('https://sponsor.example')} ${a('https://maps.example')}`)).toBeNull()
    })

    it('does not count a host that only ends in a meeting domain name', () => {
      expect(extractMeetingUrl({}, `${a('https://notzoom.us/j/1')} ${a(ZOOM)}`)).toBe(ZOOM)
    })
  })
})

describe('hideHostLinks (2612-DEV-974)', () => {
  it('turns a host start link into the attendee link, without the passcode', () => {
    expect(hideHostLinks('https://eu01web.zoom.us/s/67344255144?pwd=Ab.c1')).toBe('https://eu01web.zoom.us/j/67344255144')
    expect(hideHostLinks('Online: https://zoom.us/s/12345678901 tonight')).toBe('Online: https://zoom.us/j/12345678901 tonight')
    expect(hideHostLinks('https://agency.zoomgov.com/s/1234567890?pwd=x')).toBe('https://agency.zoomgov.com/j/1234567890')
  })

  it('rewrites every host link in HTML, hrefs included', () => {
    const html = '<a href="https://us02web.zoom.us/s/81234567890?pwd=a&amp;b=c">Start</a> https://us02web.zoom.us/s/81234567890?pwd=a'
    expect(hideHostLinks(html)).toBe('<a href="https://us02web.zoom.us/j/81234567890">Start</a> https://us02web.zoom.us/j/81234567890')
  })

  it('leaves attendee, registration and other links alone', () => {
    const text = 'https://us02web.zoom.us/j/81234567890?pwd=abc https://eu01web.zoom.us/webinar/register/WN_x https://example.com/s/12345678901'
    expect(hideHostLinks(text)).toBe(text)
    expect(hideHostLinks(null)).toBeNull()
  })

  it('makes the meeting link the attendee link when Google offers only the host link', () => {
    const desc = hideHostLinks('<a href="https://eu01web.zoom.us/s/67344255144?pwd=x">Join</a>')
    expect(hideHostLinks(extractMeetingUrl({}, desc))).toBe('https://eu01web.zoom.us/j/67344255144')
    const item = { conferenceData: { entryPoints: [{ entryPointType: 'video', uri: 'https://zoom.us/s/12345678901?pwd=y' }] } }
    expect(hideHostLinks(extractMeetingUrl(item, null))).toBe('https://zoom.us/j/12345678901')
  })
})

describe('mentionsWebinar (2612-DEV-974)', () => {
  it('finds an imported webinar id in a link, the description or the location', () => {
    expect(mentionsWebinar(['https://zoom.us/j/67344255144', null, null], ['67344255144'])).toBe(true)
    expect(mentionsWebinar([null, 'Webinar ID: 673 4425 5144', null], ['67344255144'])).toBe(true)
  })

  it('does not match a longer number or an unrelated entry', () => {
    expect(mentionsWebinar(['https://zoom.us/j/967344255144', null, null], ['67344255144'])).toBe(false)
    expect(mentionsWebinar([null, 'Coffee at 10', null], ['67344255144'])).toBe(false)
    expect(mentionsWebinar(['https://zoom.us/j/67344255144'], [])).toBe(false)
  })

  it('ignores an id that is not all digits', () => {
    expect(mentionsWebinar(['anything'], ['.*'])).toBe(false)
  })
})
