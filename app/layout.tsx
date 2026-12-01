import type { Metadata, Viewport } from 'next'
import { ClerkProvider } from '@clerk/nextjs'
import { cookies } from 'next/headers'
import type { Lang } from '@/lib/i18n/translations'
import { LangProvider } from '@/lib/context/LangProvider'
import Providers from './providers'
// Fonts ship from node_modules, not from Google at build time (2611-DEV-841):
// next/font/google downloads them while compiling, and a failed download made
// the root layout fail, so every page returned 500 until the E2E server timed
// out. The families and weights are the ones next/font loaded before.
import '@fontsource-variable/playfair-display/wght.css'
import '@fontsource-variable/montserrat/wght.css'
import '@fontsource/cormorant-garamond/300.css'
import '@fontsource/cormorant-garamond/600.css'
import './globals.css'
import '../styles/brand-tokens.css'

export const metadata: Metadata = {
  title: 'teamenjoyvd',
  description: 'Team Portal for teamenjoyVD',
  // 2612-DEV-978: Add to Home Screen on iPhone opens full screen.
  appleWebApp: { capable: true, title: 'teamenjoyVD', statusBarStyle: 'default' },
}

export const viewport: Viewport = {
  // The browser paints its own bar from these; CSS variables do not reach it.
  // Light: --brand-parchment, dark: --brand-void (styles/brand-tokens.css).
  themeColor: [
    // colour-literal-ok: browser UI colour, read outside CSS (--brand-parchment)
    { media: '(prefers-color-scheme: light)', color: '#FAF8F3' },
    // colour-literal-ok: browser UI colour, read outside CSS (--brand-void)
    { media: '(prefers-color-scheme: dark)', color: '#1A1F18' },
  ],
}

// SEQ277: 'sm' removed, 'xl' added to match useFontSize.ts ALLOWED array.
const ALLOWED_FONT_SIZES = ['md', 'lg', 'xl'] as const
type FontSizeCookie = typeof ALLOWED_FONT_SIZES[number]

function resolveFont(raw: string | undefined): FontSizeCookie {
  return (ALLOWED_FONT_SIZES as readonly string[]).includes(raw ?? '') ? (raw as FontSizeCookie) : 'md'
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies()
  const fontSizeCookie = resolveFont(cookieStore.get('tevd-font-size')?.value)
  const lang = (cookieStore.get('tevd_lang')?.value === 'bg' ? 'bg' : 'en') as Lang

  return (
    <ClerkProvider afterSignOutUrl="/">
      <html
        lang={lang}
        data-font-size={fontSizeCookie}
      >
        <head>
          {/*
            Blocking inline script: apply stored theme + gate the bento-enter
            animation BEFORE first paint. Merged into one script tag to avoid a
            second parser-blocking round-trip; both must still run synchronously
            during HTML parse (before first paint), so this stays inline/non-deferred.
            - Theme: prevents flash-of-light-mode on refresh when dark is stored.
            - Animation gate (SEQ298): sessionStorage persists across hard reloads
              (Ctrl+F5) within a session but clears on new tab / browser restart —
              matching 'first ever load' exactly. On subsequent loads
              data-animated="done" is set before paint, suppressing the animation
              via CSS before any tile mounts.
          */}
          <script
            dangerouslySetInnerHTML={{
              __html: `(function(){try{var t=localStorage.getItem('tevd-theme');if(t==='dark'||t==='light'){document.documentElement.setAttribute('data-theme',t);}}catch(e){}try{if(sessionStorage.getItem('tevd-visited')){document.documentElement.setAttribute('data-animated','done');}else{sessionStorage.setItem('tevd-visited','1');}}catch(e){}})();`,
            }}
          />
        </head>
        <body className="font-body" style={{ backgroundColor: 'var(--bg-global)', color: 'var(--text-primary)' }}>
          <LangProvider initialLang={lang}>
            <Providers>
              {children}
            </Providers>
          </LangProvider>
        </body>
      </html>
    </ClerkProvider>
  )
}
