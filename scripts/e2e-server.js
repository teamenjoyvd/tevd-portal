#!/usr/bin/env node

/**
 * The app server the Playwright E2E runs on when E2E_SERVER=production
 * (2612-DEV-1028): a production build and `next start -p 3400`, as shipped.
 *
 * Why not `next dev`: under load the dev runtime starts failing renders of
 * ticketed pages for good ("Cannot read properties of null (reading
 * 'enqueueModel')", a React debug row sent twice). 25 registrations on main were
 * enough; the production build took the same load and the whole ticketing
 * project clean. 2611-DEV-803 and 2612-DEV-926 met the same fault and split the
 * projects to give each a fresh dev server.
 *
 * Safety: Playwright starts this with its own environment, already loaded from
 * the DEV files (playwright.config.ts) plus fakeEnv(). A production build and
 * `next start` read `.env.local` — PROD credentials on a developer's machine —
 * for every key that is still unset, so this refuses to run if any key in a
 * file production mode reads is unset, or if the database is not local or DEV.
 *
 * It builds only when the code changed since the last E2E build (commit plus
 * working tree), so CI's three Playwright runs share one build.
 */

const { spawn, spawnSync, execSync } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { nextEnvFiles, parseEnvFile } = require('./lib/env-files')
const { isSafeSupabaseTarget } = require('./lib/safe-supabase-target')

const root = path.join(__dirname, '..')

function refuse(message) {
  console.error(`[e2e-server] refusing: ${message}`)
  process.exit(1)
}

if (!isSafeSupabaseTarget(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '')) {
  refuse('NEXT_PUBLIC_SUPABASE_URL is not a local or DEV database')
}
const unset = []
for (const name of nextEnvFiles('production')) {
  const file = path.join(root, name)
  if (!fs.existsSync(file)) continue
  for (const key of Object.keys(parseEnvFile(file))) {
    if (process.env[key] === undefined) unset.push(`${key} (${name})`)
  }
}
if (unset.length > 0) refuse(`production mode would read these from env files: ${unset.join(', ')}`)

function treeStamp() {
  const git = (args) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' })
  return crypto.createHash('sha256').update(git('rev-parse HEAD')).update(git('status --porcelain')).update(git('diff')).digest('hex')
}

const stampFile = path.join(root, '.next', 'e2e-build-stamp')
const stamp = treeStamp()
const built = fs.existsSync(path.join(root, '.next', 'BUILD_ID')) && fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8') === stamp
if (built) {
  console.log('[e2e-server] reusing the E2E build of this tree')
} else {
  const build = spawnSync(process.execPath, [path.join(root, 'scripts', 'build.js')], { cwd: root, stdio: 'inherit', env: process.env })
  if (build.status !== 0) process.exit(build.status ?? 1)
  fs.writeFileSync(stampFile, stamp)
}

const server = spawn(process.execPath, [path.join(root, 'node_modules', 'next', 'dist', 'bin', 'next'), 'start', '-p', '3400'], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
})
const stop = () => server.kill()
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
server.on('exit', (code) => process.exit(code ?? 0))
