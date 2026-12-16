'use client'

import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { t } from '@/lib/i18n'

type Props = { groups: { name: string; samples: { id: string; name: string }[] }[]; selected: string }

/** The email is in the URL, so a link to one can be shared with another admin. */
export function EmailPreviewPicker({ groups, selected }: Props) {
  const router = useRouter()
  const ids = groups.flatMap((g) => g.samples.map((s) => s.id))
  const at = ids.indexOf(selected)
  const show = (id: string) => router.replace(`/admin/settings?tab=preview&email=${id}`, { scroll: false })

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={selected} onValueChange={show}>
        <SelectTrigger aria-label={t('admin.settings.emailPreview.choose', 'en')} className="w-full sm:w-80">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {groups.map((g) => (
            <SelectGroup key={g.name}>
              <SelectLabel>{g.name}</SelectLabel>
              {g.samples.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      <Button variant="outline" disabled={at <= 0} onClick={() => show(ids[at - 1])}>{t('admin.settings.emailPreview.prev', 'en')}</Button>
      <Button variant="outline" disabled={at >= ids.length - 1} onClick={() => show(ids[at + 1])}>{t('admin.settings.emailPreview.next', 'en')}</Button>
      <span className="text-sm text-text-secondary tabular-nums">{`${at + 1} / ${ids.length}`}</span>
    </div>
  )
}
