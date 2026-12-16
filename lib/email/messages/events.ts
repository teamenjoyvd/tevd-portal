import { sofiaDateKey } from '@/lib/calendar-dates'
import { formatDayMonth, formatTime } from '@/lib/format'
import { footers, inLang, type EmailMessage, type EventCard, type Lang } from './types'

// Something about an event changed. For everyone who has a place.

type Changed = { event: EventCard; url: string }

const on = (event: EventCard) => `${event.title}, ${formatDayMonth(event.start)}`

/** `url`: their own join page, null for someone coming in person. `newLink`: the meeting link changed too. */
export function timeChanged(lang: Lang, { event, url, newLink = false }: { event: EventCard & { wasStart: string }; url: string | null; newLink?: boolean }): EmailMessage {
  const t = inLang(lang)
  const time = formatTime(event.start)
  const moved = sofiaDateKey(event.start) !== sofiaDateKey(event.wasStart)
  const when = t(`${formatDayMonth(event.start)} в ${time}`, `${formatDayMonth(event.start)} at ${time}`)
  const kept = t('Мястото ви е запазено и не е нужно да правите нищо.', 'You still have your place, and there’s nothing you need to do.')
  const rejoin = newLink && url !== null
  return {
    subject: `${moved ? t(`Нова дата, ${when}`, `New date, ${when}`) : t(`Нов начален час, ${time}`, `New start time, ${time}`)}: ${event.title}`,
    heading: moved ? t(`Нова дата: ${when}`, `New date: ${when}`) : t(`Нов начален час: ${time}`, `We now start at ${time}`),
    event,
    text: rejoin
      ? t('Мястото ви е запазено. Има и нов линк за включване, затова използвайте бутона по-долу.', 'You still have your place. The link to join has changed too, so use the button below.')
      : kept,
    button: rejoin ? { label: t('Включете се онлайн', 'Join online'), url } : undefined,
    link: !rejoin && url !== null ? { label: t('Вижте събитието', 'See the event'), url } : undefined,
    footer: footers.registered(t),
  }
}

/** Only the end moved. */
export function endChanged(lang: Lang, { event, end }: { event: EventCard; end: string }): EmailMessage {
  const t = inLang(lang)
  const time = formatTime(end)
  return {
    subject: `${t(`Нов краен час, ${time}`, `New end time, ${time}`)}: ${on(event)}`,
    heading: t(`Събитието ще приключи в ${time}`, `The event now ends at ${time}`),
    event,
    text: t('Началният час е същият и мястото ви е запазено.', 'The start time is the same and you still have your place.'),
    footer: footers.registered(t),
  }
}

export function joinLinkChanged(lang: Lang, { event, url }: Changed): EmailMessage {
  const t = inLang(lang)
  return {
    subject: `${t('Нов линк за включване', 'New link to join')}: ${event.title}`,
    heading: t('Имате нов линк за включване', 'The link to join has changed'),
    event,
    text: t('Ако сте запазили стария линк, той вече не работи. Използвайте бутона по-долу.', 'If you saved the old link, it no longer works. Use the button below.'),
    button: { label: t('Включете се онлайн', 'Join online'), url },
    footer: footers.registered(t),
  }
}

/** Why this person is told, which decides what happens next for them. */
export type CancelledFor = { kind: 'place' } | { kind: 'several' } | { kind: 'single' } | { kind: 'role' }

export function eventCancelled(lang: Lang, { event, url, who }: Changed & { who: CancelledFor }): EmailMessage {
  const t = inLang(lang)
  const text = {
    place: () => t('Не е нужно да правите нищо. Извиняваме се за неудобството.', 'There’s nothing you need to do. We’re sorry for the inconvenience.'),
    // Written out, not a parameter: „със“ is only right before some numbers.
    several: () => t('Няма да загубите посещение. Удължихме билета ви със 7 дни.', 'You don’t lose an entry. We’ve extended your ticket by 7 days.'),
    single: () => t('Билетът ви беше само за това събитие. Ще се свържем с вас, за да уредим въпроса.', 'Your ticket was for this event only. We’ll contact you to sort it out.'),
    role: () => t('Имахте роля на това събитие. Вече не е нужно да се подготвяте за нея.', 'You had a role at this event. You no longer need to prepare for it.'),
  }[who.kind]()
  const footer = { place: footers.registered, several: footers.ticket, single: footers.bought, role: footers.preferences }[who.kind](t)
  return {
    subject: `${t('Отменено събитие', 'Cancelled')}: ${on(event)}`,
    status: { tone: 'bad', text: t('Отменено', 'Cancelled') },
    heading: t('Събитието няма да се състои', 'This event won’t take place'),
    event: { ...event, off: true, place: undefined },
    text,
    link: who.kind === 'place' || who.kind === 'several' ? { label: t('Вижте предстоящите събития', 'See upcoming events'), url } : undefined,
    footer,
  }
}

// ── Not sent today ───────────────────────────────────────────────────────────

export function addressChanged(lang: Lang, { event, url }: Changed): EmailMessage {
  const t = inLang(lang)
  return {
    subject: `${t('Нов адрес', 'New address')}: ${on(event)}`,
    heading: t('Събитието е на нов адрес', 'The event has a new address'),
    event,
    text: t('Часът е същият и мястото ви е запазено.', 'The time is the same and you still have your place.'),
    link: { label: t('Вижте събитието', 'See the event'), url },
    footer: footers.registered(t),
  }
}

export function eventBackOn(lang: Lang, { event, url }: Changed): EmailMessage {
  const t = inLang(lang)
  return {
    subject: `${t('Събитието ще се състои', 'Back on')}: ${on(event)}`,
    status: { tone: 'good', text: t('Отново в програмата', 'Back on') },
    heading: t('Събитието все пак ще се състои', 'The event is going ahead after all'),
    event,
    text: t('Проверете дали мястото ви още е запазено.', 'Please check that you still have your place.'),
    button: { label: t('Проверете мястото си', 'Check your place'), url },
    footer: footers.registered(t),
  }
}
