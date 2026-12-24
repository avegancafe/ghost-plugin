export const meta = {
  name: 'scan',
  description: 'The scan step of /ghost:remove-my-info, which asks for the details and starts it. Looks for your own listings on people search sites and double-checks each match. Sends nothing.',
  phases: [
    { title: 'Look', detail: 'one agent per people search site' },
    { title: 'Verify', detail: 'a second agent opens each claimed listing, so a namesake is not counted' },
    { title: 'Brokers', detail: 'check the opt-out pages of brokers with no public listing' },
  ],
}

// Started by the remove-my-info skill:
//   Workflow({ name: 'ghost:scan', args: { subject, person, sites, today } })
//
//   subject  'self', or 'authorized' for someone who asked for this
//   person   { name, places: ['City, ST'], otherNames?, ageRange? }; nothing else is read.
//            Not needed when every lookup site carries known links.
//   sites    rows from references/sites.json: { id, name, domain, domains?, lookup, optOut,
//            needs }, plus known: [listing links] to recheck listings already in the tracker
//   today    'YYYY-MM-DD', because a workflow script has no clock
//
// It returns facts for the tracker and the approval table. It never submits.

const input = typeof args === 'string' ? JSON.parse(args) : args
const hasSites = Boolean(input && Array.isArray(input.sites) && input.sites.length)
const searches = hasSites && input.sites.some(site => site.lookup && !isRecheck(site))
if (!hasSites || (searches && !(input.person && input.person.name))) {
  throw new Error('Nothing to scan. Run /ghost:remove-my-info, which asks for the few details this needs and then starts the scan.')
}
if (input.subject !== 'self' && input.subject !== 'authorized') {
  throw new Error("args.subject must be 'self' or 'authorized'. ghost only scans for your own listings, or for someone who asked you to.")
}

// Only these details reach an agent, whatever else was passed in.
const given = input.person || {}
const person = [
  given.name ? `Name: ${given.name}` : '',
  list('Other names', given.otherNames),
  list('Lives or lived in', given.places),
  given.ageRange ? `Age range: ${given.ageRange}` : '',
].filter(Boolean).join('\n')

const MAX_LISTINGS = 5
const BROKERS_PER_AGENT = 4
const text = { type: 'string' }
const texts = { type: 'array', items: text }

const removalPage = {
  type: 'object',
  additionalProperties: false,
  required: ['opened', 'url', 'asks'],
  properties: {
    opened: { type: 'boolean', description: 'true only if you read the removal page itself' },
    url: { ...text, description: 'the removal page address on the site, or an empty string' },
    asks: { ...texts, description: 'each thing the form requires, as the page names it' },
  },
}

const LOOK = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'listings', 'removal', 'note'],
  properties: {
    status: {
      type: 'string',
      enum: ['found', 'nothing_shown', 'could_not_check'],
      description: 'nothing_shown means a search ran and showed no match. Blocked, paywalled or not loading is could_not_check.',
    },
    listings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['url', 'opened', 'matched', 'shows'],
        properties: {
          url: text,
          opened: { type: 'boolean', description: 'true only if you opened this listing and read it' },
          matched: { type: 'array', items: { type: 'string', enum: ['name', 'other_name', 'place', 'age'] } },
          shows: { ...texts, description: 'kinds of details shown, such as "phone" or "past addresses", never the details themselves' },
        },
      },
    },
    removal: removalPage,
    note: { ...text, description: 'one short sentence, with no personal details' },
  },
}

const VERIFY = {
  type: 'object',
  additionalProperties: false,
  required: ['verdicts'],
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['number', 'verdict', 'reason'],
        properties: {
          number: { type: 'integer' },
          verdict: { type: 'string', enum: ['same_person', 'different_person', 'cannot_tell'] },
          reason: { ...text, description: 'one short sentence, with no personal details' },
        },
      },
    },
  },
}

const RECHECK = {
  type: 'object',
  additionalProperties: false,
  required: ['pages'],
  properties: {
    pages: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['number', 'state', 'reason'],
        properties: {
          number: { type: 'integer' },
          state: { type: 'string', enum: ['still_up', 'gone', 'cannot_tell'] },
          reason: { ...text, description: 'one short sentence, with no personal details' },
        },
      },
    },
  },
}

const BROKERS = {
  type: 'object',
  additionalProperties: false,
  required: ['brokers'],
  properties: {
    brokers: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'removal', 'note'],
        properties: { id: text, removal: removalPage, note: text },
      },
    },
  },
}

const rechecks = input.sites.filter(isRecheck)
const lookups = input.sites.filter(site => site.lookup && !isRecheck(site))
const brokers = input.sites.filter(site => !site.lookup && !isRecheck(site))
log(`Rechecking ${rechecks.length} sites, searching ${lookups.length} and checking ${brokers.length} brokers. Nothing is sent.`)

const [rechecked, looked, brokerResults] = await Promise.all([
  rechecks.length ? pipeline(rechecks, site => recheck(site)) : [],
  lookups.length ? pipeline(lookups, look, verify) : [],
  brokers.length ? parallel(batches(brokers, BROKERS_PER_AGENT).map(batch => () => checkBrokers(batch))) : [],
])

// Every site that was asked for comes back, so a failed agent can't pass for a clean result.
const sites = [
  ...rechecks.map((site, i) => rechecked[i] || unchecked(site, 'the check stopped before it finished')),
  ...lookups.map((site, i) => looked[i] || unchecked(site, 'the check stopped before it finished')),
  ...batches(brokers, BROKERS_PER_AGENT).flatMap((batch, i) =>
    brokerResults[i] || batch.map(site => unchecked(site, 'the check stopped before it finished'))),
]
const count = status => sites.filter(site => site.status === status).length

return {
  date: input.today || null,
  counts: {
    confirmed: count('confirmed'),
    possible: count('possible'),
    someone_else: count('someone_else'),
    nothing_shown: count('nothing_shown'),
    could_not_check: count('could_not_check'),
    no_public_listing: count('no_public_listing'),
    rechecked: count('rechecked'),
  },
  sites,
}

async function look(site) {
  const found = await agent(
    `Check whether ${site.name} (${domains(site).join(', ')}) has a public listing for one person who wants it removed.

${person}

1. Search the web for the name and place, limited to ${domains(site).join(', then ')}.
2. If the site has a free name search you can open as a page, open it.
3. Open each listing that could be this person, up to ${MAX_LISTINGS}. A match needs the name plus a place or the age range. The name alone is not a match.
4. Open the site's removal page${site.optOut ? `, last known at ${site.optOut}` : ' by following the links in its footer or help pages. Do not guess an address'}. Note what the form requires. Do not fill it in.

Use status could_not_check if the site refused you, showed a bot check, or hid the answer behind payment.`,
    { label: site.id, phase: 'Look', agentType: 'ghost:scout', schema: LOOK },
  )
  if (!found) return unchecked(site, 'the check stopped before it finished')

  const all = (found.listings || []).map(listing => ({ ...listing, url: secure(listing.url) }))
  const onSite = all.filter(listing => isListing(listing.url, site))
  const listings = onSite.slice(0, MAX_LISTINGS)
  const notes = [found.note]
  if (onSite.length < all.length) notes.push(`${all.length - onSite.length} result(s) pointed to another site and were left out.`)

  const status = listings.length ? 'found' : found.status === 'nothing_shown' ? 'nothing_shown' : 'could_not_check'
  // Listings past the cap skip the second check, so they come back as possible, not dropped.
  const extra = onSite.slice(MAX_LISTINGS).map(({ url, shows }) => ({ url, shows, status: 'possible', reason: 'not checked: too many matches' }))
  return { ...result(site, status, { listings, removal: found.removal, notes }), extra }
}

// Opens links already in the tracker. "Gone" counts only if two agents each say so.
async function recheck(site) {
  const links = site.known.map(secure).filter(url => isListing(url, site))
  if (!links.length) return unchecked(site, 'none of the saved links are on this site')
  const first = await readPages(site, links, 'Look')
  const maybeGone = links.filter(url => first.get(url).state === 'gone')
  const second = maybeGone.length ? await readPages(site, maybeGone, 'Verify') : new Map()
  const listings = links.map(url => {
    const { state, reason } = first.get(url)
    const agreed = state !== 'gone' || second.get(url).state === 'gone'
    return { url, status: agreed ? state : 'cannot_tell', reason: agreed ? reason : 'only one of two checks found it gone' }
  })
  const left = site.known.length - links.length
  return result(site, 'rechecked', {
    listings,
    removal: null,
    notes: [left ? `${left} saved link(s) are on another domain and were not opened.` : ''],
  })
}

async function readPages(site, urls, stage) {
  const answer = await agent(
    `These ${site.name} pages listed someone who asked for them to be removed. Open each one and say whether it still shows a person's details.

${urls.map((url, i) => `${i + 1}. ${url}`).join('\n')}

- still_up: the page opened and still shows the listing.
- gone: the page opened and says the record was removed or doesn't exist, or the site answered "not found".
- cannot_tell: anything else, such as a bot check, a refusal, a page that didn't load, or a page that only shows a search box.`,
    { label: `${site.id}: ${stage === 'Look' ? 'recheck' : 'confirm gone'}`, phase: stage, agentType: 'ghost:scout', schema: RECHECK },
  ).catch(() => null)
  const pages = new Map(((answer && answer.pages) || []).map(page => [page.number, page]))
  return new Map(urls.map((url, i) => [url, pages.get(i + 1) || { state: 'cannot_tell', reason: 'the check did not finish' }]))
}

async function verify({ extra = [], ...site }) {
  if (site.status !== 'found') return site
  const checked = await agent(
    `Decide whether each page below is about this person or about someone else with the same name.

${person}

${site.listings.map((listing, i) => `${i + 1}. ${listing.url}`).join('\n')}

Open each page yourself. Look for reasons it is a different person: another city, another age, another middle name. Answer same_person only if the page shows the name and at least one more detail above, and nothing on it conflicts. If you can't open a page, or it shows too little, answer cannot_tell.`,
    { label: `${site.id}: verify`, phase: 'Verify', agentType: 'ghost:scout', schema: VERIFY },
  ).catch(() => null)

  const verdicts = new Map(((checked && checked.verdicts) || []).map(v => [v.number, v]))
  const judged = site.listings
    .map((listing, i) => ({ ...listing, verdict: 'cannot_tell', reason: 'the second check did not finish', ...pick(verdicts.get(i + 1)) }))
  const someoneElse = judged.filter(listing => listing.verdict === 'different_person').map(({ url, reason }) => ({ url, reason }))
  const listings = judged
    .filter(listing => listing.verdict !== 'different_person')
    .map(({ opened, matched, verdict, reason, ...rest }) => ({
      ...rest,
      status: opened && verdict === 'same_person' ? 'confirmed' : 'possible',
      reason,
    }))
    .concat(extra)
  const status = listings.some(l => l.status === 'confirmed') ? 'confirmed' : listings.length ? 'possible' : 'someone_else'
  return { ...site, status, listings, someone_else: someoneElse }
}

async function checkBrokers(batch) {
  // These agents get no personal details: there is no public listing to look up.
  const checked = await agent(
    `Open the opt-out page of each company below and note what its form requires. Do not fill anything in.

${batch.map(site => `- id ${site.id}: ${site.name} (${site.domain})${site.optOut ? `, last known at ${site.optOut}` : ''}`).join('\n')}

If a page moved, follow the company's own links to the new one. Do not guess an address.`,
    { label: batch.map(site => site.id).join(', '), phase: 'Brokers', agentType: 'ghost:scout', schema: BROKERS },
  )
  const byId = new Map(((checked && checked.brokers) || []).map(b => [b.id, b]))
  return batch.map(site => {
    const broker = byId.get(site.id)
    return broker
      ? result(site, 'no_public_listing', { listings: [], removal: broker.removal, notes: [broker.note] })
      : unchecked(site, 'the check stopped before it finished')
  })
}

function result(site, status, { listings, removal, notes }) {
  const page = removal || { opened: false, url: '', asks: [] }
  // A removal page is trusted only on the site's own domain, or at the exact address on
  // file: some sites use a form host they share with other companies. It replaces the
  // address on file only if an agent opened it.
  const trusted = isOn(page.url, site.domain) || (host(page.url) !== '' && bare(page.url) === bare(site.optOut))
  const kept = notes.filter(Boolean)
  if (page.url && !trusted) kept.push('The removal page it reported is on another domain, so check it before using it.')
  return {
    id: site.id,
    name: site.name,
    status,
    listings,
    removal: {
      url: trusted && (page.opened || !site.optOut) ? page.url : site.optOut || '',
      opened_today: Boolean(trusted && page.opened),
      asks: trusted && page.opened && page.asks.length ? page.asks : [].concat(site.needs || []),
    },
    note: kept.join(' '),
  }
}

function unchecked(site, why) {
  return result(site, 'could_not_check', { listings: [], removal: null, notes: [`Not checked: ${why}.`] })
}

function isRecheck(site) {
  return Array.isArray(site.known) && site.known.length > 0
}

function pick(verdict) {
  return verdict ? { verdict: verdict.verdict, reason: verdict.reason } : {}
}

function host(url) {
  const match = /^https:\/\/([a-z0-9.-]+)(?::443)?(?:[/?#]|$)/i.exec(url || '')
  return match ? match[1].toLowerCase() : ''
}

function isOn(url, domain) {
  const name = host(url)
  return name === domain || name.endsWith(`.${domain}`)
}

function domains(site) {
  return Array.isArray(site.domains) && site.domains.length ? site.domains : [site.domain]
}

function isListing(url, site) {
  return domains(site).some(domain => isOn(url, domain))
}

function secure(url) {
  return String(url || '').replace(/^http:/i, 'https:')
}

function bare(url) {
  return String(url || '').replace(/[?#].*$/, '').replace(/\/$/, '')
}

function batches(items, size) {
  const out = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

function list(label, values) {
  return Array.isArray(values) && values.length ? `${label}: ${values.join('; ')}` : ''
}
