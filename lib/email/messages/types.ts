/** What one email says, in one language. The look is in `EmailMessageView` (ADR-025). */
export type Lang = 'bg' | 'en'

export type Action = { label: string; url: string }

export type EventCard = {
  title: string
  /** ISO start time. */
  start: string
  place?: string
  /** "Today" in place of the weekday: for mail that is only read that day. */
  today?: boolean
  /** The event will not take place: greyed and struck through. */
  off?: boolean
  /** What changed, shown struck through beside the new value. */
  wasStart?: string
  wasPlace?: string
}

export type EmailMessage = {
  subject: string
  /** The one place red is allowed, with a fact or item marked `bad`. */
  status?: { tone: 'good' | 'bad'; text: string; mark?: '!' }
  heading: string
  /** Read before the event, e.g. "forward this email". */
  lead?: string
  event?: EventCard
  facts?: { label: string; value: string; bad?: boolean }[]
  items?: { title: string; text: string; bad?: boolean; action: Action }[]
  text?: string
  /** A one-time code: the whole point of the email. */
  oneTimeCode?: string
  /** A ticket's code, right above the button that asks for it. */
  code?: { label: string; value: string }
  /** Only when there is something to do. Otherwise `link`. */
  button?: Action
  note?: string
  link?: Action
  /** Image source of a QR code: `cid:` in an email, a data URI in the preview. */
  qrSrc?: string
  smallPrint?: string
  /** Why this person got the email. */
  footer: string
}

/** Picks the reader's language. Both must be written, so neither can be forgotten. */
export const inLang = (lang: Lang) => (bg: string, en: string) => (lang === 'bg' ? bg : en)

type Pick = ReturnType<typeof inLang>

export const footers = {
  registered: (t: Pick) => t('Получавате този имейл, защото се регистрирахте за събитието.', 'You’re getting this email because you registered for this event.'),
  asked: (t: Pick) => t('Получавате този имейл, защото поискахте място за събитието.', 'You’re getting this email because you asked for a place at this event.'),
  ticket: (t: Pick) => t('Получавате този имейл, защото имате билет от teamenjoyvd.com.', 'You’re getting this email because you have a ticket from teamenjoyvd.com.'),
  bought: (t: Pick) => t('Получавате този имейл, защото купихте билет от teamenjoyvd.com.', 'You’re getting this email because you bought a ticket on teamenjoyvd.com.'),
  account: (t: Pick) => t('Получавате този имейл, защото имате профил в teamenjoyvd.com.', 'You’re getting this email because you have an account on teamenjoyvd.com.'),
  preferences: (t: Pick) => t('Можете да изберете кои имейли да получавате от Профил → Известия.', 'You can choose which emails you get under Profile → Notifications.'),
  admin: (t: Pick) => t('Получавате този имейл, защото сте администратор.', 'You’re getting this email because you’re an admin.'),
}

export const places = {
  zoom: (t: Pick) => t('Онлайн, в Zoom', 'Online, on Zoom'),
  online: (t: Pick) => t('Онлайн', 'Online'),
  inPerson: (t: Pick) => t('На място', 'In person'),
  either: (t: Pick) => t('Онлайн или на място', 'Online or in person'),
  next: (t: Pick) => t('Най-близкото събитие', 'The next event'),
}
