import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const sites = JSON.parse(read('skills/remove-my-info/references/sites.json'))

test('every site has what the scan and the approval table need', () => {
  assert.equal(new Set(sites.map(site => site.id)).size, sites.length, 'ids are unique')
  for (const site of sites) {
    assert.match(site.id, /^[a-z0-9-]+$/, site.id)
    assert.match(site.domain, /^[a-z0-9.-]+\.[a-z]+$/, site.id)
    assert.equal(typeof site.lookup, 'boolean', site.id)
    if (site.domains) assert.equal(site.domains[0], site.domain, site.id)
    if (site.optOut) assert.equal(new URL(site.optOut).protocol, 'https:', site.id)
    for (const key of ['needs', 'yours']) assert.ok(Array.isArray(site[key]), `${site.id}: ${key}`)
  }
})

test('a site is either dated or says why it is unchecked', () => {
  for (const site of sites) {
    if (site.checked) {
      assert.match(site.checked, /^\d{4}-\d{2}-\d{2}$/, site.id)
      assert.ok(site.optOut && !site.unchecked, site.id)
    } else {
      assert.ok(site.unchecked, `${site.id} needs a reason in "unchecked"`)
    }
  }
})

test('the README counts match the list', () => {
  const readme = read('README.md').replace(/\s+/g, ' ')
  const opened = sites.filter(site => site.checked).length
  assert.ok(readme.includes(`has ${sites.length} sites`), 'total')
  assert.ok(readme.includes(`${opened} of those pages were opened`), 'opened')
  assert.ok(readme.includes(`The other ${sites.length - opened} are marked`), 'unchecked')
})
