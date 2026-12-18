#!/usr/bin/env node
/**
 * Ticketing SQL tests (2611-DEV-775) against a LOCAL Postgres with every
 * migration applied. No mocks: rules run in one rolled-back transaction, races
 * run on two real connections.
 *
 *   npm run test:sql                                   local Supabase stack
 *   TICKET_TEST_CONTAINER=name npm run test:sql        psql inside a container
 *
 * TICKET_TEST_DB_URL may point elsewhere, but only at a loopback host. The race
 * tests must commit, and delete what they created.
 */
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'

const container = process.env.TICKET_TEST_CONTAINER
const url = process.env.TICKET_TEST_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)) {
  console.error('test-ticket-sql: refusing a non-local database.')
  process.exit(1)
}
const flags = ['-v', 'ON_ERROR_STOP=1', '-X', '-q', '-At']
const [cmd, args] = container
  ? ['docker', ['exec', '-i', container, 'psql', '-U', 'postgres', ...flags]]
  : ['psql', [url, ...flags]]

function psql(sql) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args)
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, out: out.trim(), err: err.trim() }))
    child.stdin.end(sql)
  })
}
async function must(sql) {
  const r = await psql(sql)
  if (r.code !== 0) throw new Error(r.err)
  return r.out
}

let failed = 0
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'ok' : 'FAIL'} ${label}${ok ? '' : ` ${detail}`}`)
  if (!ok) failed++
}

const rules = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/ticketing.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const passed = (rules.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`SQL rules (${passed} checks)`, rules.code === 0 && passed > 0, rules.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

// 2611-DEV-823: cancel_event / restore_event, same harness.
const cancel = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/event-cancel.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const cancelPassed = (cancel.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`event cancel SQL (${cancelPassed} checks)`, cancel.code === 0 && cancelPassed > 0, cancel.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

// 2611-DEV-896: event_journey stages, exits and tiering, same harness.
const journey = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/journey.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const journeyPassed = (journey.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`event journey SQL (${journeyPassed} checks)`, journey.code === 0 && journeyPassed > 0, journey.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

// 2611-DEV-906: admissions hold every registration, same harness.
const adm = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/admissions.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const admPassed = (adm.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`admissions SQL (${admPassed} checks)`, adm.code === 0 && admPassed > 0, adm.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

// 2612-DEV-915: views in public run with the caller's rights, same harness.
const views = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/views.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const viewsPassed = (views.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`view security SQL (${viewsPassed} checks)`, views.code === 0 && viewsPassed > 0, views.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

// 2612-DEV-921: invite-link opens, same harness.
const visits = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/share-visits.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const visitsPassed = (visits.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`share link visits SQL (${visitsPassed} checks)`, visits.code === 0 && visitsPassed > 0, visits.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

// 2612-DEV-926: requests for a place, letting in, role approval, same harness.
const writers = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/writers.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const writersPassed = (writers.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`registration writers SQL (${writersPassed} checks)`, writers.code === 0 && writersPassed > 0, writers.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

// 2612-DEV-936: unmatched Zoom participants, same harness.
const unmatched = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/unmatched.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const unmatchedPassed = (unmatched.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`unmatched Zoom participants SQL (${unmatchedPassed} checks)`, unmatched.code === 0 && unmatchedPassed > 0, unmatched.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

// 2612-DEV-937: the stage view's revenue per place, and who may read it.
const revenue = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/journey-revenue.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const revenuePassed = (revenue.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`journey revenue SQL (${revenuePassed} checks)`, revenue.code === 0 && revenuePassed > 0, revenue.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

// 2612-DEV-940: /admin/stats numbers agree with each event's journey_rows.
const stats = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/stats.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const statsPassed = (stats.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`stats SQL (${statsPassed} checks)`, stats.code === 0 && statsPassed > 0, stats.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

// 2612-DEV-958: switching a place between online and in person.
const switchMode = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/switch-mode.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const switchPassed = (switchMode.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`switch mode SQL (${switchPassed} checks)`, switchMode.code === 0 && switchPassed > 0, switchMode.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

// 2612-DEV-1078: a single holds its place from payment until used; a pack holds none.
const holds = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/holds.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const holdsPassed = (holds.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`held places SQL (${holdsPassed} checks)`, holds.code === 0 && holdsPassed > 0, holds.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

// 2612-DEV-964: tree_nodes and downline-profile policies without recursion.
const tree = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/tree-nodes.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const treePassed = (tree.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`tree_nodes policies SQL (${treePassed} checks)`, tree.code === 0 && treePassed > 0, tree.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

// 2612-DEV-984: Monday meetings from Google or Zoom get only the Speaker role.
const monday = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/monday-roles.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const mondayPassed = (monday.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`Monday roles SQL (${mondayPassed} checks)`, monday.code === 0 && mondayPassed > 0, monday.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

// 2612-DEV-1002: every SQL function body still compiles; get_event_years.
const bodies = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/function-bodies.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const bodiesPassed = (bodies.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`SQL function bodies (${bodiesPassed} checks)`, bodies.code === 0 && bodiesPassed > 0, bodies.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))
// 2612-DEV-1006: SECURITY DEFINER guards fail closed with no JWT claims.
// 2612-DEV-1027: leads and first-member-wins attribution, same harness.
const leads = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/leads.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const leadsPassed = (leads.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`leads SQL (${leadsPassed} checks)`, leads.code === 0 && leadsPassed > 0, leads.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

const guards = await psql(`BEGIN;\n${readFileSync(new URL('../supabase/tests/rpc-guards.sql', import.meta.url), 'utf8')}\nROLLBACK;`)
const guardsPassed = (guards.err.match(/NOTICE: {2}ok /g) ?? []).length
check(`RPC guards SQL (${guardsPassed} checks)`, guards.code === 0 && guardsPassed > 0, guards.err.split('\n').filter((l) => !l.includes('NOTICE')).join('\n'))

const CLAIM = `SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);`
/** Session A holds its locks for a second; B starts meanwhile and must wait. */
async function race(a, b) {
  const first = psql(`${CLAIM} BEGIN; ${a}; SELECT pg_sleep(1); COMMIT;`)
  await new Promise((r) => setTimeout(r, 400))
  const t = Date.now()
  const second = await psql(`${CLAIM} ${b};`)
  return { first: await first, second, waited: Date.now() - t }
}
const uuid = () => crypto.randomUUID()
const product = `(SELECT id FROM ticket_products WHERE series_key = 'tuesday' AND kind = 'single')`
const ev = uuid()
const passes = [uuid(), uuid(), uuid(), uuid()]
const order = uuid()
const redeem = (pass, event) =>
  `SELECT count(*) FROM redeem_pass_entries('${pass}', '${event}', '[{"name":"Race"}]', 'in_person', 'qr', NULL)`
const evOpen = uuid()
const evOpen2 = uuid()
const evRoom = uuid()

try {
  await must(`
    INSERT INTO calendar_events (id, title, start_time, end_time, week_number, source, series_key, in_person_capacity) VALUES
      ('${ev}', 'ticket race', now() - interval '1 hour', now() + interval '1 hour', 1, 'zoom', 'tuesday', 1),
      ('${evOpen}', 'ticket race', now() - interval '1 hour', now() + interval '1 hour', 1, 'zoom', 'tuesday', NULL),
      ('${evOpen2}', 'ticket race', now() - interval '1 hour', now() + interval '1 hour', 1, 'zoom', 'tuesday', NULL);
    INSERT INTO ticket_passes (id, product_id, holder_name, holder_email, entries_total, expires_at, unlock_code, qr_token)
      SELECT p, ${product}, 'Race', 'race@example.com', 1, now() + interval '1 day', p::text, p::text
      FROM unnest(ARRAY['${passes.join("','")}']::uuid[]) p;
    INSERT INTO ticket_orders (id, buyer_name, buyer_email, product_id, total_cents, stripe_checkout_session_id)
      VALUES ('${order}', 'Race', 'race@example.com', ${product}, 500, '${order}');`)

  const seat = await race(redeem(passes[0], ev), redeem(passes[1], ev))
  const seats = await must(`SELECT count(*) FROM ticket_admissions WHERE event_id = '${ev}'`)
  check('two passes, last seat: one admitted', seat.first.code === 0 && seat.second.err.includes('event is full') && seats === '1', JSON.stringify(seat))
  check('the second really waited on a lock', seat.waited > 300, `${seat.waited} ms`)

  const entry = await race(redeem(passes[2], evOpen), redeem(passes[2], evOpen))
  check('one pass, last entry: one admitted', entry.first.code === 0 && entry.second.err.includes('not enough entries'), JSON.stringify(entry))

  // Different events, so only the pass lock can stop this one.
  const spread = await race(redeem(passes[3], evOpen), redeem(passes[3], evOpen2))
  check('one pass, last entry, two events: one admitted', spread.first.code === 0 && spread.second.err.includes('not enough entries'), JSON.stringify(spread))

  const f = (code) => `SELECT fulfill_ticket_order('${order}', '${order}', '${code}', '${code}')->>'just_fulfilled'`
  const fulfil = await race(f(uuid()), f(uuid()))
  const made = await must(`SELECT count(*) FROM ticket_passes WHERE order_id = '${order}'`)
  // 906: one seat left, two in-person registrations at once. 2612-DEV-934: the
  // old table is frozen, so the race is between two first registrations on an
  // event with no product yet; each would create the free product.
  await must(`INSERT INTO calendar_events (id, title, start_time, end_time, week_number, source, in_person_capacity)
    VALUES ('${evRoom}', 'seat race', now() + interval '1 day', now() + interval '1 day 1 hour', 1, 'google', 1)`)
  const admit = (email) => `SELECT register_free_admission('${evRoom}', 'Race', '${email}', NULL, 'in_person', 'registration', NULL, '${uuid()}', '${uuid()}')`
  const cross = await race(admit('race@example.com'), admit('race2@example.com'))
  const taken = await must(`SELECT in_person_seats_taken('${evRoom}', NULL)`)
  const freeProducts = await must(`SELECT count(*) FROM ticket_products WHERE event_id = '${evRoom}' AND kind = 'free_registration'`)
  check('last seat, two first registrations: one wins', cross.first.code === 0 && /full/i.test(cross.second.err) && taken === '1', JSON.stringify(cross))
  check('one free product made between them', freeProducts === '1', freeProducts)
  check('the second registration really waited on the seat lock', cross.waited > 300, `${cross.waited} ms`)

  check('two fulfilments: one just_fulfilled, one pass', /\btrue\b/.test(fulfil.first.out) && /\bfalse\b/.test(fulfil.second.out) && made === '1', JSON.stringify(fulfil))
} finally {
  await must(`
    DELETE FROM ticket_admissions WHERE event_id IN ('${ev}', '${evOpen}', '${evOpen2}', '${evRoom}');
    DELETE FROM ticket_passes WHERE product_id IN (SELECT id FROM ticket_products WHERE event_id = '${evRoom}');
    DELETE FROM ticket_products WHERE event_id = '${evRoom}';
    DELETE FROM ticket_passes WHERE id IN ('${passes.join("','")}') OR order_id = '${order}';
    DELETE FROM ticket_orders WHERE id = '${order}';
    DELETE FROM calendar_events WHERE id IN ('${ev}', '${evOpen}', '${evOpen2}', '${evRoom}');`)
}
process.exit(failed ? 1 : 0)
