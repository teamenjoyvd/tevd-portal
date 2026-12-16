import { ordinal } from '@/lib/bp-return'
import { formatDayMonth } from '@/lib/format'
import { footers, inLang, type EmailMessage, type EventCard, type Lang } from './types'

// A guest did something. For the member who invited them.

type Guest = { guest: string; event: EventCard; guestsUrl: string }

function guestBody(lang: Lang, { event, guestsUrl }: Guest) {
  const t = inLang(lang)
  return { event, link: { label: t('Вижте гостите си', 'See your guests'), url: guestsUrl }, footer: footers.preferences(t) }
}

/** `nth`: which time this is for them in the series, from the 2nd. */
export function guestRegistered(lang: Lang, props: Guest & { nth?: number | null }): EmailMessage {
  const t = inLang(lang)
  const { guest, nth = null } = props
  const day = formatDayMonth(props.event.start)
  if (nth !== null && nth > 1) {
    // A hyphen that does not break: „2-ри“ stays on one line.
    const time = ordinal(nth, lang).replace('-', '\u2011')
    return {
      ...guestBody(lang, props),
      subject: t(`${guest} идва отново на ${day}`, `${guest} is coming back on ${day}`),
      heading: t(`${guest} идва за ${time} път`, `${guest} is coming for the ${time} time`),
      text: t('Гостът ви използва вашата покана.', 'They used your invitation.'),
    }
  }
  return {
    ...guestBody(lang, props),
    subject: t(`${guest} се регистрира за ${day}`, `${guest} registered for ${day}`),
    heading: t(`${guest} се регистрира`, `${guest} registered`),
    text: t('Гостът ви използва вашата покана и вече има личен линк за включване.', 'They used your invitation. We’ve sent them a personal link to join.'),
  }
}

export function guestArrived(lang: Lang, props: Guest & { via: 'online' | 'door' }): EmailMessage {
  const t = inLang(lang)
  const heading = props.via === 'online'
    ? t(`${props.guest} се включи`, `${props.guest} has joined`)
    : t(`${props.guest} пристигна`, `${props.guest} has arrived`)
  return { ...guestBody(lang, { ...props, event: { ...props.event, today: true } }), subject: heading, heading }
}

export function guestCancelled(lang: Lang, props: Guest): EmailMessage {
  const t = inLang(lang)
  const day = formatDayMonth(props.event.start)
  return {
    ...guestBody(lang, props),
    subject: t(`${props.guest} няма да дойде на ${day}`, `${props.guest} can’t come on ${day}`),
    heading: t(`${props.guest} няма да дойде`, `${props.guest} can’t come`),
    text: t('Можете да изпратите нова покана за следващо събитие.', 'You can send a new invitation for another event.'),
  }
}

export function guestInterested(lang: Lang, props: Guest): EmailMessage {
  const t = inLang(lang)
  const heading = t(`${props.guest} иска да научи повече`, `${props.guest} wants to hear more`)
  return {
    ...guestBody(lang, props),
    subject: heading,
    heading,
    text: t('След събитието вашият гост прояви интерес да се присъедини към клуба. Свържете се скоро, докато впечатленията са пресни.', 'After the event, your guest said they’re interested in joining the club. Get in touch soon, while it’s still fresh.'),
  }
}
