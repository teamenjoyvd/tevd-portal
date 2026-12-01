// 2612-DEV-978: when the home page offers to install the portal as an app.
export const INSTALL_DISMISSED_KEY = 'tevd-install-dismissed'

export type InstallKind = 'prompt' | 'ios' | null

/**
 * 'prompt' where the browser offers its own Install (Android, desktop Chrome),
 * 'ios' on an iPhone or iPad, where only Share → Add to Home Screen does it.
 * Nothing once installed or dismissed, or where neither works.
 */
export function installKind(env: { standalone: boolean; dismissed: boolean; hasPrompt: boolean; userAgent: string; touchPoints: number }): InstallKind {
  if (env.standalone || env.dismissed) return null
  if (env.hasPrompt) return 'prompt'
  // iPadOS reports a Mac user agent; touch points tell them apart.
  const ios = /iPhone|iPad|iPod/.test(env.userAgent) || (/Macintosh/.test(env.userAgent) && env.touchPoints > 1)
  return ios ? 'ios' : null
}
