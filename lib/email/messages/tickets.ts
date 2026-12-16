import { formatCurrency, formatDate, formatDayMonth, formatTime } from '@/lib/format'
import { footers, inLang, type EmailMessage, type EventCard, type Lang } from './types'

// Tickets, places and joining. For guests and ticket holders.

type Place = { event: EventCard }

/** `event` is null when nothing is left to join. The code and QR code still are the ticket. */
export type Ticket = {
  event: EventCard | null
  online: boolean
  inPerson: boolean
  code: string
  joinUrl: string | null
  qrSrc: string
  /** Only a ticket somebody bought is non-refundable (2612-DEV-1058). */
  paid: boolean
  /** Shown when the ticket outlives this event. */
  expires?: string
}

const on = (event: EventCard) => `${event.title}, ${formatDayMonth(event.start)}`
const about = (what: string, event: EventCard | null) => (event === null ? what : `${what}: ${on(event)}`)

function ticketBody(lang: Lang, { event, online, inPerson, code, joinUrl, qrSrc, paid, expires }: Ticket) {
  const t = inLang(lang)
  const use = online && inPerson
    ? t('За онлайн участие въведете кода в деня на събитието. Ако идвате на място, покажете QR кода на входа.', 'To join online, enter the code on the day of the event. If you’re coming in person, show the QR code at the door.')
    : online
      ? t('Въведете кода в деня на събитието, за да се включите.', 'Enter the code on the day of the event to join.')
      : t('Покажете QR кода на входа.', 'Show the QR code at the door.')
  const until = expires === undefined ? '' : formatDate(expires)
  return {
    event: event ?? undefined,
    code: { label: online ? t('Код за онлайн участие', 'Code to join online') : t('Код на билета', 'Ticket code'), value: code },
    button: online && joinUrl !== null ? { label: t('Включете се онлайн', 'Join online'), url: joinUrl } : undefined,
    note: until === '' ? use : `${use} ${t(`Билетът е валиден до ${until}.`, `The ticket is valid through ${until}.`)}`,
    qrSrc: inPerson ? qrSrc : undefined,
    smallPrint: paid ? t('Билетът не подлежи на възстановяване.', 'This ticket is non-refundable.') : undefined,
    footer: footers.ticket(t),
  }
}

export function ticketForOne(lang: Lang, ticket: Ticket): EmailMessage {
  const t = inLang(lang)
  return {
    ...ticketBody(lang, ticket),
    subject: about(t('Вашият билет', 'Your ticket'), ticket.event),
    heading: t('Ето вашия билет', 'Here’s your ticket'),
  }
}

export function ticketForSeveral(lang: Lang, ticket: Ticket & { entries: number; expires: string }): EmailMessage {
  const t = inLang(lang)
  return {
    ...ticketBody(lang, ticket),
    subject: t(`Вашият билет за ${ticket.entries} събития`, `Your ticket for ${ticket.entries} events`),
    heading: t(`Ето вашия билет за ${ticket.entries} събития`, `Here’s your ticket for ${ticket.entries} events`),
  }
}

/** One of several tickets the buyer holds, to pass on. */
export function ticketToForward(lang: Lang, ticket: Ticket & { n: number; of: number }): EmailMessage {
  const t = inLang(lang)
  const which = t(`Билет ${ticket.n} от ${ticket.of}`, `Ticket ${ticket.n} of ${ticket.of}`)
  return {
    ...ticketBody(lang, ticket),
    subject: about(which, ticket.event),
    heading: which,
    lead: ticket.online
      ? t('Препратете този имейл на човека, за когото е билетът. Той ще се включи със собственото си име.', 'Forward this email to the person the ticket is for. They’ll join under their own name.')
      : t('Препратете този имейл на човека, за когото е билетът.', 'Forward this email to the person the ticket is for.'),
  }
}

export function placeInPerson(lang: Lang, { event, qrSrc }: Place & { qrSrc: string }): EmailMessage {
  const t = inLang(lang)
  return {
    subject: `${t('Запазихме ви място', 'Your place is booked')}: ${on(event)}`,
    heading: t('Запазихме ви място', 'Your place is booked'),
    event,
    note: t('Покажете този QR код на входа.', 'Show this QR code at the door.'),
    qrSrc,
    footer: footers.registered(t),
  }
}

export function placeOnline(lang: Lang, { event, joinUrl, reminder }: Place & { joinUrl: string; reminder: boolean }): EmailMessage {
  const t = inLang(lang)
  const personal = t('Линкът е личен, затова не го препращайте.', 'This link is personal, so please don’t forward it.')
  return {
    subject: `${t('Запазихме ви място', 'Your place is booked')}: ${on(event)}`,
    heading: t('Запазихме ви място', 'Your place is booked'),
    event,
    button: { label: t('Включете се онлайн', 'Join online'), url: joinUrl },
    note: reminder ? `${personal} ${t('Ще ви напомним преди началото.', 'We’ll remind you before it starts.')}` : personal,
    footer: footers.registered(t),
  }
}

export function oneTimeCode(lang: Lang, { code, minutes }: { code: string; minutes: number }): EmailMessage {
  const t = inLang(lang)
  return {
    subject: t(`${code} е вашият код`, `${code} is your code`),
    heading: t('Вашият код', 'Your code'),
    oneTimeCode: code,
    text: t(`Въведете го, за да се включите от това устройство. Кодът е валиден ${minutes} минути.`, `Enter it to join from this device. The code is valid for ${minutes} minutes.`),
    note: t('Ако не сте поискали код, не го споделяйте с никого.', 'If you didn’t ask for a code, don’t share it with anyone.'),
    footer: footers.registered(t),
  }
}

export function reminderOnline(lang: Lang, { event, joinUrl }: Place & { joinUrl: string }): EmailMessage {
  const t = inLang(lang)
  const time = formatTime(event.start)
  return {
    subject: `${t(`Днес в ${time}`, `Today at ${time}`)}: ${event.title}`,
    heading: t(`Започваме в ${time}`, `We start at ${time}`),
    event: { ...event, today: true },
    button: { label: t('Включете се онлайн', 'Join online'), url: joinUrl },
    note: t('Линкът е личен, затова не го препращайте.', 'This link is personal, so please don’t forward it.'),
    footer: footers.registered(t),
  }
}

export function reminderInPerson(lang: Lang, { event, qrSrc }: Place & { qrSrc: string }): EmailMessage {
  const t = inLang(lang)
  const time = formatTime(event.start)
  return {
    subject: `${t(`Днес в ${time}`, `Today at ${time}`)}: ${event.title}`,
    heading: t(`Очакваме ви в ${time}`, `See you at ${time}`),
    event: { ...event, today: true },
    note: t('Покажете този QR код на входа.', 'Show this QR code at the door.'),
    qrSrc,
    footer: footers.registered(t),
  }
}

// ── Not sent today ───────────────────────────────────────────────────────────

export function requestReceived(lang: Lang, { event }: Place): EmailMessage {
  const t = inLang(lang)
  return {
    subject: `${t('Получихме заявката ви', 'We got your request')}: ${on(event)}`,
    heading: t('Получихме заявката ви', 'We got your request'),
    event,
    text: t('В момента всички места са заети. Ще ви пишем, щом имаме отговор.', 'All places are taken right now. We’ll email you as soon as we have an answer.'),
    footer: footers.asked(t),
  }
}

export function requestRefused(lang: Lang, { event, eventsUrl }: Place & { eventsUrl: string }): EmailMessage {
  const t = inLang(lang)
  const full = t('Няма свободни места', 'No places left')
  return {
    subject: `${full}: ${on(event)}`,
    status: { tone: 'bad', text: full },
    heading: t('За съжаление не успяхме да ви осигурим място', 'Sorry, we couldn’t get you a place'),
    event,
    link: { label: t('Вижте предстоящите събития', 'See upcoming events'), url: eventsUrl },
    footer: footers.asked(t),
  }
}

export function placeRemoved(lang: Lang, { event }: Place): EmailMessage {
  const t = inLang(lang)
  const heading = t('Регистрацията ви е отменена', 'Your registration was cancelled')
  return {
    subject: `${heading}: ${on(event)}`,
    status: { tone: 'bad', text: t('Отменено', 'Cancelled') },
    heading,
    event,
    text: t('Ако смятате, че е станала грешка, пишете ни.', 'If you think this is a mistake, write to us.'),
    footer: footers.registered(t),
  }
}

export function ticketRefunded(lang: Lang, { event, amount }: Place & { amount: number }): EmailMessage {
  const t = inLang(lang)
  const heading = t(`Възстановихме ви ${formatCurrency(amount)}`, `We’ve refunded you ${formatCurrency(amount)}`)
  return {
    subject: heading,
    heading,
    facts: [{ label: t('Билет', 'Ticket'), value: on(event) }],
    text: t('Сумата ще се върне по картата, с която сте платили. Билетът вече не е валиден.', 'The money goes back to the card you paid with. The ticket is no longer valid.'),
    footer: footers.bought(t),
  }
}
