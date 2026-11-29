import { expect, test, type Page } from '@playwright/test'
import { randomBytes } from 'crypto'
import { mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import QRCode from 'qrcode'
import { signInAndGoto } from './auth-helpers'
import { TicketRun } from './ticket-fixtures'
import { generateUnlockCode } from '../lib/server/tickets/codes'

/**
 * The door scanner reads a pass QR at 390px (2611-DEV-816): through the live
 * camera, and through a photo, which is the path for an iPhone whose live camera
 * cannot start. Chromium's fake camera plays a frame holding LIVE_TOKEN's QR.
 */
const ADMIN_EMAIL = process.env.E2E_CLERK_ADMIN_EMAIL ?? 'e2e-admin-tevd-portal@example.com'
const LIVE_TOKEN = randomBytes(32).toString('base64url')

/** One 640x480 I420 frame, black modules on white, as Chromium's --use-file-for-fake-video-capture reads it. */
function qrFrame(text: string): string {
  const W = 640
  const H = 480
  const modules = QRCode.create(text, { errorCorrectionLevel: 'M' }).modules
  const cell = Math.floor(400 / (modules.size + 8))
  const left = Math.floor((W - modules.size * cell) / 2)
  const top = Math.floor((H - modules.size * cell) / 2)
  const luma = Buffer.alloc(W * H, 255)
  for (let r = 0; r < modules.size; r++)
    for (let c = 0; c < modules.size; c++)
      if (modules.get(r, c))
        for (let y = 0; y < cell; y++) luma.fill(0, (top + r * cell + y) * W + left + c * cell, (top + r * cell + y) * W + left + (c + 1) * cell)
  const chroma = Buffer.alloc((W / 2) * (H / 2) * 2, 128)
  const dir = join(tmpdir(), 'tevd-e2e')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `door-${process.pid}.y4m`)
  writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\nFRAME\n`), luma, chroma]))
  return file
}

test.use({
  viewport: { width: 390, height: 844 },
  permissions: ['camera'],
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${qrFrame(LIVE_TOKEN)}`],
  },
})

const run = new TicketRun()
test.afterAll(async () => run.cleanup())

async function passFor(eventId: string, holder: string, qrToken: string): Promise<void> {
  const product = await run.product(eventId, 'single')
  const { error } = await run.sb.from('ticket_passes').insert({
    product_id: product,
    holder_name: holder,
    holder_email: run.email(holder.split(' ')[0].toLowerCase()),
    entries_total: 1,
    expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    qr_token: qrToken,
    unlock_code: generateUnlockCode(),
    status: 'active',
  })
  if (error) throw error
}

async function openDoor(page: Page, title: string): Promise<void> {
  await signInAndGoto(page, ADMIN_EMAIL, '/admin/door')
  // Other events open today on a shared database show a picker first.
  await expect(page.locator('h1')).toBeVisible()
  const pick = page.getByRole('button', { name: title })
  if (await pick.isVisible()) await pick.click()
  await expect(page.getByRole('button', { name: 'Scan with camera' })).toBeVisible()
  await expect(page.getByText(title)).toBeVisible()
}

/**
 * The scanner's own API answer. On a cold dev server the first scan compiles the
 * camera chunk, qr-scanner and the route, which took over 20 s on CI (2611-DEV-818),
 * so the wait is on the response itself and a miss names it.
 */
function answered(page: Page, route: 'lookup' | 'redeem') {
  return page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `/api/admin/scanner/${route}`,
    { timeout: 90_000 },
  )
}

async function admit(page: Page, holder: string, lookup: ReturnType<typeof answered>): Promise<void> {
  expect((await lookup).status(), 'lookup answered').toBe(200)
  const status = page.getByRole('status').filter({ hasText: holder })
  await expect(status).toContainText('Valid')
  const redeem = answered(page, 'redeem')
  await page.getByRole('button', { name: /^Admit \(1\)$/ }).click()
  expect((await redeem).status(), 'redeem answered').toBe(200)
  await expect(page.getByRole('status').filter({ hasText: 'Admitted: 1' })).toBeVisible()
}

test('the live camera reads a pass and the admin admits it', async ({ page }) => {
  test.setTimeout(120_000)
  const event = await run.event()
  await passFor(event.id, 'Camera Holder', LIVE_TOKEN)
  await openDoor(page, event.title)

  const lookup = answered(page, 'lookup')
  await page.getByRole('button', { name: 'Scan with camera' }).click()
  await admit(page, 'Camera Holder', lookup)
})

test('a photo of the QR is read when the live camera is not used', async ({ page }) => {
  test.setTimeout(120_000)
  const event = await run.event()
  const token = randomBytes(32).toString('base64url')
  await passFor(event.id, 'Photo Holder', token)
  await openDoor(page, event.title)

  // A phone photo: the QR small and off-centre in a large frame.
  const qr = await QRCode.toBuffer(token, { width: 360, margin: 2 })
  const buffer = await framed(page, qr)
  const lookup = answered(page, 'lookup')
  await page.getByTestId('door-photo').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer })
  await admit(page, 'Photo Holder', lookup)
})

/** Puts the QR at the top-left of a 2000x1500 grey frame, drawn in the page's own canvas. */
async function framed(page: Page, qr: Buffer): Promise<Buffer> {
  const dataUrl = await page.evaluate(async (src) => {
    const img = new Image()
    img.src = src
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = 2000
    canvas.height = 1500
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#d0d0d0'
    ctx.fillRect(0, 0, 2000, 1500)
    ctx.drawImage(img, 150, 200)
    return canvas.toDataURL('image/png')
  }, `data:image/png;base64,${qr.toString('base64')}`)
  return Buffer.from(dataUrl.split(',')[1], 'base64')
}
