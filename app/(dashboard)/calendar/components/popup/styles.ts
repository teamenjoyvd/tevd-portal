/**
 * Status colour maps for the calendar event popup.
 *
 * Every entry resolves to a `--status-*` token PAIR (bg + fg) from
 * styles/brand-tokens.css, which is redefined under [data-theme="dark"].
 * These were hardcoded light-mode hexes, so the popup was unreadable on dark.
 * Never reintroduce a literal here — and never a Tailwind `dark:` class:
 * this project toggles data-theme on <html>, so `dark:` tracks the OS setting
 * instead. See docs/design/DESIGN-SYSTEM.md.
 */

export const SLOT_STATUS_STYLES = {
  open:      { bg: 'var(--status-neutral-bg)', color: 'var(--status-neutral-fg)' },
  contested: { bg: 'var(--status-pending-bg)', color: 'var(--status-pending-fg)' },
  filled:    { bg: 'var(--status-success-bg)', color: 'var(--status-success-fg)' },
}

export const REQUEST_STATUS_STYLES = {
  pending:  { bg: 'var(--status-pending-bg)', color: 'var(--status-pending-fg)' },
  approved: { bg: 'var(--status-success-bg)', color: 'var(--status-success-fg)' },
  denied:   { bg: 'var(--status-alert-bg)',   color: 'var(--status-alert-fg)'   },
  // 2608-DEV-749 — a withdrawn/revoked role is neutral, not an alert: nothing
  // went wrong, the slot simply reopened.
  cancelled: { bg: 'var(--status-neutral-bg)', color: 'var(--status-neutral-fg)' },
}

/** ADR-022 journey: a stage, or the exit that replaced it. */
export const JOURNEY_STYLES = {
  registered:     { bg: 'var(--status-neutral-bg)', color: 'var(--status-neutral-fg)' },
  email_received: { bg: 'var(--status-info-bg)',    color: 'var(--status-info-fg)'    },
  clicked:        { bg: 'var(--status-pending-bg)', color: 'var(--status-pending-fg)' },
  in_meeting:     { bg: 'var(--status-info-bg)',    color: 'var(--status-info-fg)'    },
  participated:   { bg: 'var(--status-success-bg)', color: 'var(--status-success-fg)' },
  cancelled:      { bg: 'var(--status-neutral-bg)', color: 'var(--status-neutral-fg)' },
  revoked:        { bg: 'var(--status-neutral-bg)', color: 'var(--status-neutral-fg)' },
  zoom_pending:   { bg: 'var(--status-pending-bg)', color: 'var(--status-pending-fg)' },
  zoom_failed:    { bg: 'var(--status-alert-bg)',   color: 'var(--status-alert-fg)'   },
  no_email:       { bg: 'var(--status-alert-bg)',   color: 'var(--status-alert-fg)'   },
}

