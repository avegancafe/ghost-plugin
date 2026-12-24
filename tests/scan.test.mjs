// Runs workflows/scan.js the way Claude Code does (meta, then a body with
// top-level await and return), with stand-in agents. Nothing touches a site.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../workflows/scan.js', import.meta.url), 'utf8')
const AsyncFunction = (async () => {}).constructor
const body = new AsyncFunction('args', 'agent', 'pipeline', 'parallel', 'phase', 'log', source.replace('export const meta', 'const meta'))

const settle = async run => { try { return await run() } catch { return null } }
const parallel = thunks => Promise.all(thunks.map(settle))
const pipeline = (items, ...stages) => Promise.all(items.map((item, i) => settle(async () => {
  let value = item
  for (const stage of stages) value = await stage(value, item, i)
  return value
})))

async function scan(args, answer) {
  const calls = []
  const agent = async (prompt, options) => {
    calls.push({ prompt, ...options })
    return answer({ prompt, ...options })
  }
  const output = await body(args, agent, pipeline, parallel, () => {}, () => {})
  return { output, calls, site: id => output.sites.find(site => site.id === id) }
}

const spokeo = { id: 'spokeo', name: 'Spokeo', domain: 'spokeo.com', lookup: true, optOut: 'https://www.spokeo.com/optout', needs: ['listing URL', 'email'] }
const acxiom = { id: 'acxiom', name: 'Acxiom', domain: 'acxiom.com', lookup: false, optOut: 'https://www.acxiom.com/optout/', needs: ['name'] }
const person = { name: 'Testa Fakename', places: ['Springfield, IL'], ageRange: '40-49' }
const base = { subject: 'self', person, sites: [spokeo], today: '2026-01-02' }

const listing = (path, more) => ({ url: `https://www.spokeo.com/${path}`, opened: true, matched: ['name', 'place'], shows: ['phone'], ...more })
const removal = { opened: true, url: 'https://www.spokeo.com/optout', asks: ['listing URL', 'email'] }
const found = listings => ({ status: 'found', listings, removal, note: '' })
const verdicts = (...list) => ({ verdicts: list.map((verdict, i) => ({ number: i + 1, verdict, reason: 'because' })) })
const answers = (look, verify) => ({ phase }) => (phase === 'Look' ? look : verify)

test('a listing both agents agree on is confirmed', async () => {
  const { site, output } = await scan(base, answers(found([listing('a')]), verdicts('same_person')))
  assert.equal(site('spokeo').status, 'confirmed')
  assert.equal(site('spokeo').listings[0].status, 'confirmed')
  assert.equal(output.counts.confirmed, 1)
  assert.equal(output.date, '2026-01-02')
})

test('a namesake is dropped, and only the right listing stays', async () => {
  const { site } = await scan(base, answers(found([listing('a'), listing('b')]), verdicts('different_person', 'same_person')))
  assert.deepEqual(site('spokeo').listings.map(l => l.url), ['https://www.spokeo.com/b'])
  assert.deepEqual(site('spokeo').someone_else, [{ url: 'https://www.spokeo.com/a', reason: 'because' }])
  const only = await scan(base, answers(found([listing('a')]), verdicts('different_person')))
  assert.equal(only.site('spokeo').status, 'someone_else')
})

test('a listing nobody opened, or the second agent could not judge, is only possible', async () => {
  const unopened = await scan(base, answers(found([listing('a', { opened: false })]), verdicts('same_person')))
  assert.equal(unopened.site('spokeo').status, 'possible')
  const unsure = await scan(base, answers(found([listing('a')]), null))
  assert.equal(unsure.site('spokeo').status, 'possible')
  const failed = await scan(base, ({ phase }) => {
    if (phase === 'Verify') throw new Error('agent failed')
    return found([listing('a')])
  })
  assert.equal(failed.site('spokeo').status, 'possible')
})

test('a blocked site or a failed agent is never reported as clear', async () => {
  const blocked = await scan(base, answers({ status: 'could_not_check', listings: [], removal: { opened: false, url: '', asks: [] }, note: 'Bot check.' }))
  assert.equal(blocked.site('spokeo').status, 'could_not_check')
  const sites = [spokeo, acxiom]
  for (const answer of [() => null, () => { throw new Error('agent failed') }]) {
    const { output } = await scan({ ...base, sites }, answer)
    assert.deepEqual(output.sites.map(s => [s.id, s.status]), [['spokeo', 'could_not_check'], ['acxiom', 'could_not_check']])
  }
})

test('links to other domains are not trusted', async () => {
  const look = {
    ...found([listing('a', { url: 'https://spokeo.com.evil.example/a' }), listing('b', { url: 'https://evil.example/?spokeo.com' })]),
    removal: { opened: true, url: 'https://evil.example/optout', asks: ['Social Security number'] },
  }
  const { site, calls } = await scan(base, answers(look))
  assert.deepEqual(site('spokeo').listings, [])
  assert.equal(site('spokeo').status, 'could_not_check')
  assert.equal(site('spokeo').removal.url, spokeo.optOut)
  assert.deepEqual(site('spokeo').removal.asks, spokeo.needs)
  assert.match(site('spokeo').note, /another domain/)
  assert.equal(calls.length, 1)
})

test('the removal address on file is replaced only by a page an agent opened', async () => {
  const guess = { opened: false, url: 'https://www.spokeo.com/guess', asks: [] }
  const look = page => answers({ ...found([]), status: 'nothing_shown', removal: page })
  assert.equal((await scan(base, look(guess))).site('spokeo').removal.url, spokeo.optOut)
  const moved = { opened: true, url: 'https://privacy.spokeo.com/new', asks: [] }
  const { site } = await scan(base, look(moved))
  assert.equal(site('spokeo').removal.url, moved.url)
  assert.deepEqual(site('spokeo').removal.asks, spokeo.needs, 'an empty list does not wipe what is known')
  const unknown = await scan({ ...base, sites: [{ ...spokeo, optOut: null }] }, look(guess))
  assert.deepEqual([unknown.site('spokeo').removal.url, unknown.site('spokeo').removal.opened_today], [guess.url, false])
})

test('a recheck opens the saved links, needs no personal details, and wants two votes for gone', async () => {
  const known = ['https://www.spokeo.com/a', 'https://www.spokeo.com/b', 'https://www.spokeo.com/c', 'https://evil.example/d']
  const pages = (...states) => ({ pages: states.map((state, i) => ({ number: i + 1, state, reason: 'seen' })) })
  const { site, calls } = await scan(
    { subject: 'self', sites: [{ ...spokeo, known }], today: '2026-01-09' },
    ({ phase }) => (phase === 'Look' ? pages('still_up', 'gone', 'gone') : pages('gone', 'cannot_tell')),
  )
  assert.equal(site('spokeo').status, 'rechecked')
  assert.deepEqual(site('spokeo').listings.map(l => l.status), ['still_up', 'gone', 'cannot_tell'])
  assert.equal(calls.length, 2)
  assert.doesNotMatch(calls.map(call => call.prompt).join(), /evil/)
  const failed = await scan({ subject: 'self', sites: [{ ...spokeo, known }] }, () => null)
  assert.ok(failed.site('spokeo').listings.every(l => l.status === 'cannot_tell'))
})

test('a form host shared by other companies is trusted only at the address on file', async () => {
  const onFile = 'https://forms.example/webform/ours'
  const broker = { ...acxiom, optOut: onFile }
  const at = url => scan({ ...base, sites: [broker] }, () => ({ brokers: [{ id: 'acxiom', removal: { opened: true, url, asks: ['x'] }, note: '' }] }))
  assert.equal((await at(`${onFile}/?lang=en`)).site('acxiom').removal.opened_today, true)
  const other = await at('https://forms.example/webform/theirs')
  assert.deepEqual([other.site('acxiom').removal.url, other.site('acxiom').removal.opened_today], [onFile, false])
})

test('matches past the cap come back as possible, not dropped', async () => {
  const seven = Array.from({ length: 7 }, (_, i) => listing(`p${i}`, i === 0 ? { url: 'http://www.spokeo.com/p0' } : {}))
  const { site } = await scan(base, answers(found(seven), verdicts(...Array(5).fill('different_person'))))
  assert.equal(site('spokeo').status, 'possible')
  assert.deepEqual(site('spokeo').listings.map(l => l.url.slice(-2)), ['p5', 'p6'])
  assert.equal(site('spokeo').someone_else[0].url, 'https://www.spokeo.com/p0')
  assert.equal('extra' in site('spokeo'), false)
})

test('a removal page shared by sister sites covers listings on each of them', async () => {
  const group = { ...spokeo, domains: ['spokeo.com', 'sister.example'] }
  const { site, calls } = await scan({ ...base, sites: [group] }, answers(found([listing('a', { url: 'https://www.sister.example/a' })]), verdicts('same_person')))
  assert.equal(site('spokeo').status, 'confirmed')
  assert.match(calls[0].prompt, /limited to spokeo\.com, then sister\.example/)
})

test('agents get only the details they need', async () => {
  const more = { ...person, email: 'testa@example.com', phone: '555-0100', ssn: '000-00-0000' }
  const { calls } = await scan({ ...base, person: more, sites: [spokeo, acxiom] }, () => null)
  const prompts = calls.map(call => call.prompt).join('\n')
  assert.doesNotMatch(prompts, /example\.com|555-0100|000-00-0000/)
  const broker = calls.find(call => call.phase === 'Brokers')
  assert.doesNotMatch(broker.prompt, /Fakename|Springfield|40-49/)
  assert.ok(calls.every(call => call.agentType === 'ghost:scout'))
})

test('brokers go out in batches and all come back', async () => {
  const sites = Array.from({ length: 9 }, (_, i) => ({ ...acxiom, id: `broker-${i}` }))
  const { output, calls } = await scan({ ...base, sites }, ({ label }) => ({
    brokers: label.split(', ').slice(1).map(id => ({ id, removal: { opened: true, url: acxiom.optOut, asks: ['name'] }, note: '' })),
  }))
  assert.equal(calls.length, 3)
  assert.equal(output.sites.length, 9)
  assert.equal(output.counts.could_not_check, 3)
  assert.equal(output.counts.no_public_listing, 6)
})

test('it reads args passed as text, and refuses to run without a person or a subject', async () => {
  const { site } = await scan(JSON.stringify(base), answers(found([listing('a')]), verdicts('same_person')))
  assert.equal(site('spokeo').status, 'confirmed')
  await assert.rejects(scan(undefined, () => null), /remove-my-info/)
  await assert.rejects(scan({ ...base, subject: undefined }, () => null), /subject/)
})

test('schemas stay under the size auto mode allows', async () => {
  const { calls } = await scan({ ...base, sites: [spokeo, acxiom] }, answers(found([listing('a')]), null))
  assert.deepEqual([...new Set(calls.map(call => call.phase))].sort(), ['Brokers', 'Look', 'Verify'])
  calls.push(...(await scan({ ...base, sites: [{ ...spokeo, known: ['https://www.spokeo.com/a'] }] }, () => null)).calls)
  for (const call of calls) assert.ok(JSON.stringify(call.schema).length < 4096, call.label)
})
