import { morningSummary, paymentToCheck } from './admin'
import { addressChanged, endChanged, eventBackOn, eventCancelled, joinLinkChanged, timeChanged } from './events'
import { guestArrived, guestCancelled, guestInterested, guestRegistered } from './guests'
import {
  aboApproved, aboNotApproved, documentExpires, paymentApproved, paymentDeclined, roleApproved, roleCancelled,
  roleNotApproved, spouseDeclined, spouseLinked, spouseRequest, tripApproved, tripCancelled, tripNotApproved,
} from './membership'
import {
  oneTimeCode, placeInPerson, placeOnline, placeRemoved, reminderInPerson, reminderOnline, requestReceived,
  requestRefused, ticketForOne, ticketForSeveral, ticketRefunded, ticketToForward,
} from './tickets'
import { inLang, places, type EmailMessage, type EventCard, type Lang } from './types'

// Every version of every email with made-up data, for Admin > Settings > Email
// preview and for the tests. Nothing here is read when an email is sent.

export type SampleContext = { baseUrl: string; qrSrc: string }
export type EmailSample = { id: string; name: string; build: (lang: Lang, ctx: SampleContext) => EmailMessage }
export type EmailSampleGroup = { name: string; missing?: boolean; samples: EmailSample[] }

const START = '2026-12-22T17:30:00Z' // 19:30 in Sofia
const card = (place?: string): EventCard => ({ title: 'Среща DreamTeam', start: START, place })
const online = (lang: Lang) => card(places.zoom(inLang(lang)))
const either = (lang: Lang) => card(places.either(inLang(lang)))
const room = card('ул. Примерна 1, София')
const ivan = (lang: Lang) => inLang(lang)('Иван Петров', 'Ivan Petrov')
const maria = (lang: Lang) => inLang(lang)('Мария', 'Maria')

const trip = { trip: 'Пролетно пътуване', destination: 'Рим', starts: '2027-04-10T09:00:00Z', ends: '2027-04-14T09:00:00Z' }
const guest = (lang: Lang, c: SampleContext, event: EventCard) => ({ guest: ivan(lang), event, guestsUrl: `${c.baseUrl}/profile` })
const ticket = (lang: Lang, c: SampleContext) => ({
  event: either(lang), online: true, inPerson: true, code: 'K7PM4XQD', joinUrl: c.baseUrl, qrSrc: c.qrSrc, paid: true,
})
const role = (lang: Lang, c: SampleContext) => ({ event: card(), role: inLang(lang)('Домакин', 'Host'), url: c.baseUrl })

export const emailSampleGroups: EmailSampleGroup[] = [
  {
    name: 'Tickets and joining',
    samples: [
      { id: 'ticket-one', name: 'Ticket for one event', build: (l, c) => ticketForOne(l, ticket(l, c)) },
      { id: 'ticket-online', name: 'Ticket, online only', build: (l, c) => ticketForOne(l, { ...ticket(l, c), event: online(l), inPerson: false }) },
      { id: 'ticket-in-person', name: 'Ticket from the team, in person only', build: (l, c) => ticketForOne(l, { ...ticket(l, c), event: room, online: false, paid: false }) },
      { id: 'ticket-several', name: 'Ticket for several events', build: (l, c) => ticketForSeveral(l, { ...ticket(l, c), event: card(places.next(inLang(l))), entries: 5, expires: '2027-01-19T12:00:00Z' }) },
      { id: 'ticket-forward', name: 'One of several tickets, to pass on', build: (l, c) => ticketToForward(l, { ...ticket(l, c), code: 'R4TN8WKC', n: 2, of: 3 }) },
      { id: 'place-in-person', name: 'Free place, in person', build: (l, c) => placeInPerson(l, { event: room, qrSrc: c.qrSrc }) },
      { id: 'place-online', name: 'Place, online', build: (l, c) => placeOnline(l, { event: online(l), joinUrl: c.baseUrl, reminder: true }) },
      { id: 'one-time-code', name: 'One-time code', build: (l) => oneTimeCode(l, { code: '482913', minutes: 10 }) },
      { id: 'reminder-online', name: 'Reminder, online', build: (l, c) => reminderOnline(l, { event: online(l), joinUrl: c.baseUrl }) },
      { id: 'reminder-in-person', name: 'Reminder, in person', build: (l, c) => reminderInPerson(l, { event: room, qrSrc: c.qrSrc }) },
    ],
  },
  {
    name: 'Event changes',
    samples: [
      { id: 'time-changed', name: 'New time', build: (l, c) => timeChanged(l, { event: { ...online(l), start: '2026-12-22T18:00:00Z', wasStart: START }, url: c.baseUrl }) },
      { id: 'date-changed', name: 'New date', build: (l, c) => timeChanged(l, { event: { ...online(l), start: '2026-12-23T17:30:00Z', wasStart: START }, url: c.baseUrl }) },
      { id: 'end-changed', name: 'New end time', build: (l) => endChanged(l, { event: online(l), end: '2026-12-22T19:30:00Z' }) },
      { id: 'join-link-changed', name: 'New meeting link', build: (l, c) => joinLinkChanged(l, { event: online(l), url: c.baseUrl }) },
      { id: 'cancelled-place', name: 'Cancelled, free place', build: (l, c) => eventCancelled(l, { event: card(), url: c.baseUrl, who: { kind: 'place' } }) },
      { id: 'cancelled-several', name: 'Cancelled, ticket for several events', build: (l, c) => eventCancelled(l, { event: card(), url: c.baseUrl, who: { kind: 'several' } }) },
      { id: 'cancelled-single', name: 'Cancelled, ticket for that event only', build: (l, c) => eventCancelled(l, { event: card(), url: c.baseUrl, who: { kind: 'single' } }) },
      { id: 'cancelled-role', name: 'Cancelled, you had a role', build: (l, c) => eventCancelled(l, { event: card(), url: c.baseUrl, who: { kind: 'role' } }) },
    ],
  },
  {
    name: 'Your guests',
    samples: [
      { id: 'guest-registered', name: 'Guest registered', build: (l, c) => guestRegistered(l, guest(l, c, online(l))) },
      { id: 'guest-again', name: 'Guest registered again', build: (l, c) => guestRegistered(l, { ...guest(l, c, online(l)), nth: 2 }) },
      { id: 'guest-online', name: 'Guest joined online', build: (l, c) => guestArrived(l, { ...guest(l, c, online(l)), via: 'online' }) },
      { id: 'guest-door', name: 'Guest arrived in person', build: (l, c) => guestArrived(l, { ...guest(l, c, room), via: 'door' }) },
      { id: 'guest-cancelled', name: 'Guest cancelled', build: (l, c) => guestCancelled(l, guest(l, c, card())) },
      { id: 'guest-interested', name: 'Guest wants to hear more', build: (l, c) => guestInterested(l, guest(l, c, card())) },
    ],
  },
  {
    name: 'Membership',
    samples: [
      { id: 'abo-approved', name: 'ABO approved, and welcome', build: (l, c) => aboApproved(l, { name: maria(l), abo: '1234567', url: c.baseUrl }) },
      { id: 'abo-not-approved', name: 'ABO not approved', build: (l, c) => aboNotApproved(l, { abo: '1234567', reason: 'Името не съвпада', url: c.baseUrl }) },
      { id: 'spouse-request', name: 'Spouse asks to link', build: (l, c) => spouseRequest(l, { from: ivan(l), url: c.baseUrl }) },
      { id: 'spouse-linked', name: 'Spouse linked', build: (l, c) => spouseLinked(l, { name: inLang(l)('Иван', 'Ivan'), url: c.baseUrl }) },
      { id: 'role-approved', name: 'Role approved', build: (l, c) => roleApproved(l, role(l, c)) },
      { id: 'role-not-approved', name: 'Role not approved', build: (l, c) => roleNotApproved(l, role(l, c)) },
      { id: 'role-cancelled', name: 'Role taken back', build: (l, c) => roleCancelled(l, { ...role(l, c), placeEnded: true }) },
      { id: 'payment-approved', name: 'Payment approved', build: (l, c) => paymentApproved(l, { amount: 250, forWhat: trip.trip, date: '2026-12-12T12:00:00Z', url: c.baseUrl }) },
      { id: 'payment-declined', name: 'Payment declined', build: (l, c) => paymentDeclined(l, { amount: 250, forWhat: trip.trip, reason: 'Не открихме такъв превод', url: c.baseUrl }) },
      { id: 'trip-approved', name: 'Trip approved', build: (l, c) => tripApproved(l, { ...trip, url: c.baseUrl }) },
      { id: 'trip-not-approved', name: 'Trip not approved', build: (l, c) => tripNotApproved(l, { ...trip, url: c.baseUrl }) },
      { id: 'trip-cancelled', name: 'Trip place cancelled', build: (l) => tripCancelled(l, trip) },
      { id: 'document-soon', name: 'Document expires in 31 to 60 days', build: (l, c) => documentExpires(l, { document: 'passport', expires: '2027-01-30T12:00:00Z', daysLeft: 45, url: c.baseUrl }) },
      { id: 'document-urgent', name: 'Document expires within 30 days', build: (l, c) => documentExpires(l, { document: 'passport', expires: '2027-01-12T12:00:00Z', daysLeft: 28, url: c.baseUrl }) },
    ],
  },
  {
    name: 'Admin',
    samples: [
      {
        id: 'payment-to-check', name: 'New payment to check',
        build: (l, c) => paymentToCheck(l, { from: inLang(l)('Мария Петрова', 'Maria Petrova'), amount: 250, forWhat: trip.trip, method: inLang(l)('Банков превод', 'Bank transfer'), date: '2026-12-12T12:00:00Z', url: c.baseUrl }),
      },
      {
        id: 'morning-summary', name: 'Morning summary',
        build: (l, c) => {
          const t = inLang(l)
          return morningSummary(l, {
            items: [
              { title: 'Среща DreamTeam, 22.12', text: t('Неполучени имейли: 2. Без регистрация в Zoom: 1.', 'Emails not received: 2. Not registered in Zoom: 1.'), bad: true, url: c.baseUrl },
              { title: t('Билети за възстановяване: 1', 'Tickets to refund: 1'), text: t('Възстановете сумата в Stripe.', 'Refund the payment in Stripe.'), url: c.baseUrl },
            ],
          })
        },
      },
    ],
  },
  {
    name: 'Missing today',
    missing: true,
    samples: [
      { id: 'address-changed', name: 'The address changed', build: (l, c) => addressChanged(l, { event: { ...card('бул. Примерен 5, София'), wasPlace: 'ул. Примерна 1' }, url: c.baseUrl }) },
      { id: 'request-received', name: 'Request received, event is full', build: (l) => requestReceived(l, { event: card() }) },
      { id: 'request-refused', name: 'Request not accepted', build: (l, c) => requestRefused(l, { event: card(), eventsUrl: c.baseUrl }) },
      { id: 'place-removed', name: 'The team ended your place', build: (l) => placeRemoved(l, { event: card() }) },
      { id: 'ticket-refunded', name: 'Ticket refunded', build: (l) => ticketRefunded(l, { event: card(), amount: 5 }) },
      { id: 'event-back-on', name: 'Cancelled event is back on', build: (l, c) => eventBackOn(l, { event: card(), url: c.baseUrl }) },
      { id: 'spouse-declined', name: 'Spouse request declined', build: (l) => spouseDeclined(l, { reason: 'Грешен профил' }) },
    ],
  },
]
