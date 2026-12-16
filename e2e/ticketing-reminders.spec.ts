import { expect, test } from '@playwright/test'
import { requireFakes, seedFreePlace, TicketRun } from './ticket-fixtures'

// 2612-DEV-1064: a due reminder leaves once, through the portal job, in the
// design and language of the other ticket emails.
const run = new TicketRun()
test.beforeAll(async ({ request }) => requireFakes(request))
test.afterAll(async () => run.cleanup())

test('each place is reminded once, with its own way in', async ({ request }) => {
  const event = await run.event({
    start_time: new Date(Date.now() + 3 * 3_600_000).toISOString(),
    end_time: new Date(Date.now() + 4 * 3_600_000).toISOString(),
    location: 'ул. Примерна 1', in_person_capacity: 5,
  })
  await run.product(event.id, 'free_registration')
  const people = { online: run.email('rem-online'), in_person: run.email('rem-room'), gone: run.email('rem-gone') }
  const online = await seedFreePlace(run.sb, { eventId: event.id, name: 'On Line', email: people.online, mode: 'online' })
  await seedFreePlace(run.sb, { eventId: event.id, name: 'In Room', email: people.in_person, mode: 'in_person' })
  const gone = await seedFreePlace(run.sb, { eventId: event.id, name: 'Gone', email: people.gone, mode: 'in_person' })
  const { error: langError } = await run.sb.from('email_languages').insert({ email: people.in_person, lang: 'en' })
  expect(langError).toBeNull()
  await run.sb.from('ticket_admissions').update({ status: 'revoked', cancelled_at: new Date().toISOString() }).eq('id', gone.admissionId)

  // Only this event's one-hour reminders become due.
  const { data: due, error } = await run.sb.from('notification_queue')
    .update({ send_at: new Date(Date.now() - 60_000).toISOString() })
    .eq('event_id', event.id).eq('type', 'event_reminder_1h').select('id')
  expect(error).toBeNull()
  expect(due).toHaveLength(2)

  await run.runJob(request, 'event-reminders')
  await run.runJob(request, 'event-reminders')

  const [toOnline, ...more] = await run.emailsTo(people.online)
  expect(more).toHaveLength(0)
  expect(toOnline.subject).toContain(`Днес в`)
  expect(toOnline.html).toContain(`/events/${event.id}/join?a=${online.admissionId}"`)
  expect(toOnline.html).not.toMatch(/(href|src)="[^"]*zoom/i)

  const [toRoom, ...again] = await run.emailsTo(people.in_person)
  expect(again).toHaveLength(0)
  expect(toRoom.subject).toContain('Today at')
  expect(toRoom.html).toContain('ул. Примерна 1')
  expect(toRoom.html).toContain('cid:ticket-qr')

  expect((await run.state()).emails.filter((e) => [e.to].flat().includes(people.gone))).toHaveLength(0)
  const { data: rows } = await run.sb.from('notification_queue').select('status').in('id', (due ?? []).map((r) => r.id))
  expect(rows?.map((r) => r.status)).toEqual(['sent', 'sent'])
})
