# ghost

Get your own info off data brokers and people search sites, with Claude.

ghost finds the sites that list you, double-checks each match, writes the removal
requests, and submits them once you say yes. It keeps a tracker, so a weekly
recheck picks up where the last one stopped.

**It's for your own information**, or for someone who asked you to help. It isn't a
tool for looking people up. **It submits nothing without a yes.**

It lives in [`avegancafe/ghost-plugin`](https://github.com/avegancafe/ghost-plugin)
and is listed in [`avegancafe-marketplace`](https://github.com/avegancafe/avegancafe-marketplace).

## Install

```
/plugin marketplace add avegancafe/avegancafe-marketplace
/plugin install ghost@avegancafe-marketplace
```

Start a new session afterwards.

## Use

Say "get me off people search sites", or type:

| Command | What it does |
|---|---|
| `/ghost:remove-my-info` | The whole flow, from scan to requests |
| `/ghost:remove-my-info spokeo radaris` | Only the sites you name |
| `/ghost:remove-my-info recheck` | Looks again at what's due, and says what changed |
| `/ghost:remove-my-info status` | Reads your tracker back |

## How it works

1. **Ask.** Name, city and an age range. No birth date, ID or Social Security number.
2. **Scan.** A [dynamic workflow](https://code.claude.com/docs/en/workflows) checks
   the sites in parallel. A second agent opens each match, so a namesake isn't
   counted as you. The agents can search and read, and can't submit anything.
3. **Approve.** You get one table: each site, the listing, and exactly what would
   be sent. You pick the rows.
4. **Send.** One site at a time through
   [Claude in Chrome](https://code.claude.com/docs/en/chrome). Without it, you get
   links and text to paste.
5. **Recheck.** Weekly, if you set that up. It opens the listings in your tracker to
   see which are gone. Resubmitting waits for your yes too.

Bot checks, terms boxes, signatures and ID uploads are always left to you.

### Where it runs

| Place | Scan | Sending |
|---|---|---|
| Claude Code (terminal, desktop, IDE) | In parallel, as a workflow | Chrome, or paste |
| Claude chat and Duet | The same steps, one site after another | Chrome where it's connected, or paste |

Workflows need a paid plan, and on Pro you turn them on in `/config`. A full scan
starts at least 25 agents, and up to 47 if every site has a match. That counts toward
your usage limits. Try three sites
first if that matters.

## What it can't do

- **Make you disappear.** Brokers buy new data and list people again, some ignore
  requests, and the public records behind a listing stay public.
- **See everything.** Many sites block automated browsers or hide results behind
  payment. ghost reports those as unknown, not as clear.
- **Give you rights you don't have.** Where your state has no deletion law, you're
  relying on each site's own opt-out. California residents have a free one-stop
  route, [DROP](https://privacy.ca.gov/drop/).

## Your data

- The scan searches for your name and city, and may use the other names, past cities
  and age range you gave. The search engine and the sites see those searches. A request sends the site whatever its form requires. You see it first.
- The tracker is `~/.ghost/tracker.md` in Claude Code. It holds sites, listing links,
  dates and statuses. Listing links often contain your name, so keep it private.
- Claude Code keeps its own transcripts under `~/.claude/projects/`. Those include
  what you typed and what each agent was asked.
- Nothing is sent to this repo or its author.

## The site list

[`sites.json`](skills/remove-my-info/references/sites.json) has 33 sites with their
opt-out pages and what each one asks for. On December 24, 2026, 18 of those pages
were opened and read, Spokeo's from a stored copy. The other 15 are marked `"checked": null` with the reason,
mostly bot checks, so confirm those before relying on them. Pages move. Corrections
are welcome.

[`other-routes.md`](skills/remove-my-info/references/other-routes.md) covers state
platforms, New York, and tools for mail, calls and search results.

## Contributing

Open a PR and bump `version` in
[`.claude-plugin/plugin.json`](.claude-plugin/plugin.json). When you change a site,
open its page yourself and set `checked` to that day. CI runs these:

```
claude plugin validate .
node --test tests/*.test.mjs
```

The tests run the workflow script with stand-in agents. They don't touch any site.

## Releasing

Merging a `plugin.json` version bump to `main` is the release.
[`release.yml`](.github/workflows/release.yml) then sends a `plugin-released` event to
`avegancafe-marketplace`, whose sync workflow updates this plugin's entry there.

It needs the `MARKETPLACE_DISPATCH_TOKEN` repo secret: a fine-grained PAT scoped to
`avegancafe/avegancafe-marketplace` only, with Contents read & write.

```
gh secret set MARKETPLACE_DISPATCH_TOKEN -R avegancafe/ghost-plugin
```

Without it the release run fails and the marketplace entry stops tracking new versions.

## Credit

The idea comes from a set of four prompts shared in a short video: find the sites,
write the requests, submit them, recheck weekly.
