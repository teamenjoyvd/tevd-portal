import QRCode from 'qrcode'
import { renderEmailMessage } from '@/lib/email/messages/EmailMessageView'
import { emailSampleGroups } from '@/lib/email/messages/samples'
import { t } from '@/lib/i18n'
import { getBaseUrl } from '@/lib/utils/base-url'
import { EmailFrame } from './EmailFrame'
import { EmailPreviewPicker } from './EmailPreviewPicker'
import { EmailPreviewSend } from './EmailPreviewSend'

const LANGS = [['bg', 'Български'], ['en', 'English']] as const

/** 2612-DEV-1060: every email in both languages, with made-up data. Sends only the test an admin asks for. */
export async function EmailPreviewTab({ selected, ownEmail }: { selected?: string; ownEmail: string }) {
  const groups = emailSampleGroups.map((g) => ({ name: g.name, samples: g.samples.map(({ id, name }) => ({ id, name })) }))
  const all = emailSampleGroups.flatMap((g) => g.samples)
  const sample = all.find((s) => s.id === selected) ?? all[0]
  const missing = emailSampleGroups.some((g) => g.missing && g.samples.includes(sample))

  const baseUrl = await getBaseUrl()
  const qrSrc = await QRCode.toDataURL('SAMPLE-NOT-A-TICKET', { width: 368, margin: 1 })
  const versions = await Promise.all(LANGS.map(async ([lang, label]) => {
    const message = sample.build(lang, { baseUrl, qrSrc })
    return { lang, label, subject: message.subject, html: await renderEmailMessage(message, lang, baseUrl) }
  }))

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-lg font-semibold text-text-primary">{t('admin.settings.emailPreview.title', 'en')}</h2>
        <p className="text-sm text-text-secondary mt-1 max-w-prose">{t('admin.settings.emailPreview.desc', 'en')}</p>
      </div>
      <EmailPreviewPicker groups={groups} selected={sample.id} />
      <EmailPreviewSend id={sample.id} ids={all.map((s) => s.id)} own={ownEmail} />
      {missing && <p className="text-sm font-medium text-text-primary">{t('admin.settings.emailPreview.missing', 'en')}</p>}
      <div className="grid gap-6 md:grid-cols-2 items-start">
        {versions.map((v) => (
          <section key={v.lang} aria-label={v.label} className="min-w-0 w-full max-w-[520px]">
            <h3 className="text-sm font-semibold text-text-primary">{v.label}</h3>
            <p lang={v.lang} data-testid={`subject-${v.lang}`} className="text-sm text-text-secondary mb-2 break-words md:min-h-10">
              {t('admin.settings.emailPreview.subject', 'en')}: {v.subject}
            </p>
            <EmailFrame html={v.html} title={`${sample.name}, ${v.label}`} />
          </section>
        ))}
      </div>
    </div>
  )
}
