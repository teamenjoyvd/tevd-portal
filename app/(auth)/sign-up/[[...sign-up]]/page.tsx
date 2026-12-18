import { SignUp } from '@clerk/nextjs'
import { BackToSite, BrandLink } from '@/components/layout/BrandLink'
import { t } from '@/lib/i18n'
import { getLangFromCookies } from '@/lib/utils/lang-cookie'

const clerkAppearance = {
  elements: {
    rootBox: 'w-full',
    card: 'shadow-xl rounded-2xl border border-black/5',
    headerTitle: 'font-display',
    headerSubtitle: 'font-body',
    formButtonPrimary:
      'bg-[#bc4749] hover:bg-[#a33d3f] text-white font-body font-semibold rounded-xl transition-opacity',
    formFieldInput:
      'rounded-xl border-black/10 font-body focus:border-[#bc4749] focus:ring-[#bc4749]',
    footerActionLink: 'text-[#bc4749] font-body hover:text-[#a33d3f]',
    identityPreviewEditButton: 'text-[#bc4749]',
    socialButtonsBlockButton: 'rounded-xl border-black/10 font-body',
    dividerLine: 'bg-black/10',
  },
}

export default async function SignUpPage() {
  const lang = await getLangFromCookies()
  return (
    <div
      className="min-h-screen flex flex-col items-center justify-center px-4 py-12"
      style={{ backgroundColor: 'var(--brand-parchment)' }}
    >
      <div className="mb-8">
        <BrandLink label={t('nav.backToSite', lang)} size="lg" />
      </div>
      <SignUp appearance={clerkAppearance} />
      <div className="mt-6">
        <BackToSite label={t('nav.backToSite', lang)} />
      </div>
    </div>
  )
}
