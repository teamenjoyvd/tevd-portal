import { formatCurrency, formatDate, formatDayMonth } from '@/lib/format'
import { footers, inLang, type EmailMessage, type EventCard, type Lang } from './types'

// A member's account, roles, payments, trips and travel document.

const on = (event: EventCard) => `${event.title}, ${formatDayMonth(event.start)}`

/** One email: the number is confirmed, and welcome. */
export function aboApproved(lang: Lang, { name, abo, url }: { name: string; abo: string; url: string }): EmailMessage {
  const t = inLang(lang)
  return {
    subject: t('Добре дошли в teamenjoyVD', 'Welcome to teamenjoyVD'),
    status: { tone: 'good', text: t('Одобрено', 'Approved') },
    heading: t(`Добре дошли, ${name}!`, `Welcome, ${name}!`),
    text: t(`Потвърдихме вашия ABO номер ${abo}. Вече имате достъп до пътуванията, събитията, плащанията и библиотеката.`, `We’ve confirmed your ABO number, ${abo}. You now have access to trips, events, payments and the library.`),
    button: { label: t('Към портала', 'Open the portal'), url },
    footer: footers.account(t),
  }
}

export function aboNotApproved(lang: Lang, { abo, reason, url }: { abo: string; reason: string | null; url: string }): EmailMessage {
  const t = inLang(lang)
  const heading = t('Не успяхме да потвърдим вашия ABO номер', 'We couldn’t confirm your ABO number')
  return {
    subject: heading,
    status: { tone: 'bad', text: t('Не е одобрено', 'Not approved') },
    heading,
    facts: [{ label: t('Номер', 'Number'), value: abo }, ...why(lang, reason)],
    button: { label: t('Проверете данните си', 'Check your details'), url },
    footer: footers.account(t),
  }
}

/** The admin's own words, as typed. */
function why(lang: Lang, reason: string | null) {
  return reason === null || reason.trim() === '' ? [] : [{ label: inLang(lang)('Причина', 'Reason'), value: reason, bad: true }]
}

export function spouseRequest(lang: Lang, { from, url }: { from: string; url: string }): EmailMessage {
  const t = inLang(lang)
  const heading = t(`${from} иска да свърже профила си с вашия`, `${from} wants to link accounts with you`)
  return {
    subject: heading,
    heading,
    text: t('Ако одобрите заявката, профилите ви ще бъдат свързани като на съпрузи. Ако не познавате този човек, откажете я.', 'If you approve, the two accounts will be linked as spouses. If you don’t know this person, decline the request.'),
    button: { label: t('Прегледайте заявката', 'Review the request'), url },
    footer: footers.preferences(t),
  }
}

export function spouseLinked(lang: Lang, { name, url }: { name: string; url: string }): EmailMessage {
  const t = inLang(lang)
  return {
    subject: t('Профилите ви вече са свързани', 'Your accounts are now linked'),
    status: { tone: 'good', text: t('Одобрено', 'Approved') },
    heading: t(`Добре дошли, ${name}!`, `Welcome, ${name}!`),
    text: t('Заявката ви беше одобрена и профилите ви са свързани. Вече имате достъп до портала като член.', 'Your request was approved and your accounts are linked. You now have member access to the portal.'),
    button: { label: t('Към портала', 'Open the portal'), url },
    footer: footers.account(t),
  }
}

type Role = { event: EventCard; role: string; url: string }

const roleFact = (lang: Lang, role: string) => [{ label: inLang(lang)('Роля', 'Role'), value: role }]

export function roleApproved(lang: Lang, { event, role, url }: Role): EmailMessage {
  const t = inLang(lang)
  const heading = t('Ролята ви е потвърдена', 'Your role is confirmed')
  return {
    subject: `${heading}: ${on(event)}`,
    status: { tone: 'good', text: t('Одобрено', 'Approved') },
    heading,
    event,
    facts: roleFact(lang, role),
    link: { label: t('Вижте събитието', 'See the event'), url },
    footer: footers.preferences(t),
  }
}

export function roleNotApproved(lang: Lang, { event, role, url }: Role): EmailMessage {
  const t = inLang(lang)
  const heading = t('Заявката ви за роля не е одобрена', 'Your role request wasn’t approved')
  return {
    subject: `${heading}: ${on(event)}`,
    status: { tone: 'bad', text: t('Не е одобрено', 'Not approved') },
    heading,
    event,
    facts: roleFact(lang, role),
    link: { label: t('Вижте свободните роли', 'See the open roles'), url },
    footer: footers.preferences(t),
  }
}

/** `placeEnded`: the place that came with the role ended with it. */
export function roleCancelled(lang: Lang, { event, role, url, placeEnded }: Role & { placeEnded: boolean }): EmailMessage {
  const t = inLang(lang)
  const heading = t('Ролята ви е отменена', 'Your role was cancelled')
  const base = {
    subject: `${heading}: ${on(event)}`,
    status: { tone: 'bad' as const, text: t('Отменено', 'Cancelled') },
    heading,
    event,
    facts: roleFact(lang, role),
    footer: footers.preferences(t),
  }
  return placeEnded
    ? {
        ...base,
        text: t('Заедно с нея отпада и мястото ви на събитието. Ако искате да присъствате, регистрирайте се.', 'The place that came with it is gone too. If you’d still like to attend, please register.'),
        button: { label: t('Регистрирайте се', 'Register'), url },
      }
    : { ...base, link: { label: t('Вижте събитието', 'See the event'), url } }
}

type Payment = { amount: number; forWhat: string; url: string }

export function paymentApproved(lang: Lang, { amount, forWhat, date, url }: Payment & { date: string }): EmailMessage {
  const t = inLang(lang)
  const sum = formatCurrency(amount)
  return {
    subject: `${t('Одобрено плащане', 'Payment approved')}: ${sum}, ${forWhat}`,
    status: { tone: 'good', text: t('Одобрено', 'Approved') },
    heading: t('Плащането ви е одобрено', 'Your payment is approved'),
    facts: [{ label: t('Сума', 'Amount'), value: sum }, { label: t('За', 'For'), value: forWhat }, { label: t('Дата', 'Date'), value: formatDate(date) }],
    link: { label: t('Вижте плащанията си', 'See your payments'), url },
    footer: footers.preferences(t),
  }
}

export function paymentDeclined(lang: Lang, { amount, forWhat, reason, url }: Payment & { reason: string | null }): EmailMessage {
  const t = inLang(lang)
  const heading = t('Плащането ви не е одобрено', 'Your payment was declined')
  return {
    subject: `${heading}: ${forWhat}`,
    status: { tone: 'bad', text: t('Отказано', 'Declined') },
    heading,
    facts: [{ label: t('Сума', 'Amount'), value: formatCurrency(amount) }, { label: t('За', 'For'), value: forWhat }, ...why(lang, reason)],
    button: { label: t('Прегледайте плащането', 'Review the payment'), url },
    footer: footers.preferences(t),
  }
}

type Trip = { trip: string; destination: string; starts: string; ends: string }

function tripFacts(lang: Lang, { trip, destination, starts, ends }: Trip) {
  const t = inLang(lang)
  return [
    { label: t('Пътуване', 'Trip'), value: trip },
    { label: t('Дестинация', 'Destination'), value: destination },
    { label: t('Дати', 'Dates'), value: `${formatDayMonth(starts)} – ${formatDate(ends)}` },
  ]
}

export function tripApproved(lang: Lang, props: Trip & { url: string }): EmailMessage {
  const t = inLang(lang)
  return {
    subject: `${t('Мястото ви е потвърдено', 'Your place is confirmed')}: ${props.trip}`,
    status: { tone: 'good', text: t('Одобрено', 'Approved') },
    heading: t('Мястото ви за пътуването е потвърдено', 'Your place on the trip is confirmed'),
    facts: tripFacts(lang, props),
    text: t('В портала ще намерите програмата и сроковете за плащане.', 'You’ll find the details and payment dates in the portal.'),
    button: { label: t('Вижте пътуването', 'See the trip'), url: props.url },
    footer: footers.preferences(t),
  }
}

export function tripNotApproved(lang: Lang, props: Trip & { url: string }): EmailMessage {
  const t = inLang(lang)
  return {
    subject: `${t('Заявката ви не е одобрена', 'Your request wasn’t approved')}: ${props.trip}`,
    status: { tone: 'bad', text: t('Не е одобрено', 'Not approved') },
    heading: t('Заявката ви за пътуването не е одобрена', 'Your trip request wasn’t approved'),
    facts: tripFacts(lang, props),
    link: { label: t('Вижте другите пътувания', 'See other trips'), url: props.url },
    footer: footers.preferences(t),
  }
}

export function tripCancelled(lang: Lang, props: Trip): EmailMessage {
  const t = inLang(lang)
  return {
    subject: `${t('Участието ви е отменено', 'Your place was cancelled')}: ${props.trip}`,
    status: { tone: 'bad', text: t('Отменено', 'Cancelled') },
    heading: t('Участието ви в пътуването е отменено', 'Your place on the trip was cancelled'),
    facts: tripFacts(lang, props),
    text: t('Ако имате въпроси, свържете се с екипа.', 'If you have questions, contact the team.'),
    footer: footers.preferences(t),
  }
}

/** Red only once it is close: 30 days or less. */
export function documentExpires(lang: Lang, props: { document: 'passport' | 'id'; expires: string; daysLeft: number; url: string }): EmailMessage {
  const t = inLang(lang)
  const { daysLeft } = props
  const what = props.document === 'passport' ? t('Паспортът ви', 'Your passport') : t('Личната ви карта', 'Your ID card')
  const heading = t(`${what} изтича на ${formatDate(props.expires)}`, `${what} expires on ${formatDate(props.expires)}`)
  const left = daysLeft <= 0 ? t('Последен ден', 'Last day')
    : daysLeft === 1 ? t('Остава 1 ден', '1 day left')
    : t(`Остават ${daysLeft} дни`, `${daysLeft} days left`)
  const urgent = daysLeft <= 30
  return {
    subject: urgent
      ? `${left}: ${t(`${what.charAt(0).toLowerCase()}${what.slice(1)} изтича`, `${what.charAt(0).toLowerCase()}${what.slice(1)} is expiring`)}`
      : heading,
    status: urgent ? { tone: 'bad', mark: '!', text: left } : undefined,
    heading,
    text: t('Щом получите новия си документ, обновете данните в профила си, за да можете да се записвате за пътувания.', 'Once you have a new one, update it in your profile so you can keep registering for trips.'),
    button: { label: t('Обновете данните', 'Update your document'), url: props.url },
    footer: footers.preferences(t),
  }
}

// ── Not sent today ───────────────────────────────────────────────────────────

export function spouseDeclined(lang: Lang, { reason }: { reason: string | null }): EmailMessage {
  const t = inLang(lang)
  const heading = t('Заявката ви за свързване на профили е отказана', 'Your request to link accounts was declined')
  return {
    subject: heading,
    status: { tone: 'bad', text: t('Отказано', 'Declined') },
    heading,
    facts: why(lang, reason),
    footer: footers.account(t),
  }
}
