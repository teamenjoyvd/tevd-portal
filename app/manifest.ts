import type { MetadataRoute } from 'next'

/**
 * 2612-DEV-978: the portal installs like an app (Add to Home Screen, or the
 * browser's Install). No service worker yet; push brings one (A3).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'teamenjoyVD',
    short_name: 'teamenjoyVD',
    description: 'Team Portal for teamenjoyVD',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#FAF8F3',
    theme_color: '#1a3c2e',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
}
