/**
 * Account Quotas: one chip per linked account showing the session and week % left, in the bottom status bar or
 * under the chat input. Clicking a chip opens a panel with the account, every limit, its reset and
 * the agents on it.
 *
 * Read-only. Uses the gateway's own `model.options` call for each agent (the data behind the model
 * picker), so reading a quota never involves a login.
 *
 * Which readings belong to one account is worked out from the readings, not from saved login labels,
 * which can be out of date: agents on one account report the same reset time for its longest window.
 * Covers the agents on this computer.
 *
 * It has no backend and reads no files. Accounts of the same provider are numbered.
 */
import {
  atom,
  Button,
  host,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ROUTES_AREA,
  SegmentedControl,
  SIDEBAR_NAV_AREA,
  useQuery,
  useValue
} from '@hermes/plugin-sdk'
import { useEffect, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'account-quotas'
const PAGE = '/account-quotas'
// The preferences are kept in the plugin's own storage, set on register.
const STYLES = [
  { id: 'numbers', label: 'Numbers' },
  { id: 'dots', label: 'Dots' }
]
const PLACES = [
  { id: 'statusbar', label: 'Bottom bar' },
  { id: 'composer', label: 'Under the chat input' }
]
const $prefs = atom({ place: 'statusbar', style: 'numbers' })
let storage = null

function setPref(key, value) {
  storage?.set(key, value)
  $prefs.set({ ...$prefs.get(), [key]: value })
}
const POLL_MS = 120_000
// The first read of a login only starts the gateway's background fetch, so ask again soon.
const WARMUP_MS = 6_000
const WARMUP_TRIES = 5
// The same reset is reported a second or so apart by different agents.
const SAME_RESET_MS = 120_000
// The full list also holds providers nobody linked on purpose; only these count when the agent isn't on them.
const LINKED = /^(claude|anthropic$|openai-codex$|xai|nous$)/
const NOT_ACCOUNTS = new Set(['llamacpp', 'ollama', 'lmstudio'])
// Hermes has no quota reading for these.
const NO_READING = /^xai/
const MUTED = 'var(--ui-text-tertiary)'
const SECONDARY = 'var(--ui-text-secondary)'
const STROKE = 'var(--ui-stroke-secondary)'

const NAMES = [
  [/^(claude|anthropic)/, 'Claude'],
  [/^openai/, 'Codex / ChatGPT'],
  [/^(xai|grok)/, 'Grok'],
  [/^nous/, 'Nous Portal']
]
const SHORT_NAMES = { 'Codex / ChatGPT': 'Codex', 'Nous Portal': 'Nous' }
const providerName = row => NAMES.find(([re]) => re.test(row.slug))?.[1] || row.name || row.slug

const time = iso => (iso ? Date.parse(iso) : NaN)
const near = (a, b) => Math.abs(a - b) <= SAME_RESET_MS

function until(ms, now) {
  const minutes = Math.max(1, Math.round((ms - now) / 60_000))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  if (days) return `${days}d ${hours}h`
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`
}

const clock = ms => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
const dateTime = ms =>
  new Date(ms).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

const windowLabel = label =>
  /session/i.test(label) ? 'Session' : /^(current week|week|weekly)$/i.test(label) ? 'Week' : label

/** One provider row of one agent: account-wide windows (`meters`) and model-only ones (`models`). */
function readRow(row, now) {
  let windows = row.usage?.windows || []
  let asOf = null
  let stale = false
  if (!windows.length && time(row.usage?.last_known?.expires_at) > now) {
    windows = row.usage.last_known.windows || []
    asOf = time(row.usage.last_known.as_of) || null
    stale = true
  }
  if (!windows.length && row.plan_usage?.gauges?.length) {
    windows = row.plan_usage.gauges.map(g => ({
      label: g.title || g.label,
      used_percent: (1 - g.left_fraction) * 100,
      resets_at: g.resets_at_ms ? new Date(g.resets_at_ms).toISOString() : null,
      scope: g.scope === 'all' ? 'account' : 'model'
    }))
  }
  const current = windows
    .filter(w => Number.isFinite(w.used_percent))
    .filter(w => !w.resets_at || time(w.resets_at) > now)
  const meter = w => ({
    label: windowLabel(w.label),
    left: Math.round(Math.min(100, Math.max(0, 100 - w.used_percent))),
    reset: w.resets_at ? time(w.resets_at) : null
  })
  const meters = current.filter(w => w.scope !== 'model').map(meter)
  const models = current.filter(w => w.scope === 'model').map(meter)
  const limitedUntil =
    row.limit?.scope === 'account' && time(row.limit.resets_at) > now ? time(row.limit.resets_at) : null
  // The longest window identifies the account; an unused session window has a moving reset.
  const mark = Math.max(0, ...meters.map(m => m.reset || 0)) || limitedUntil
  return { meters, models, stale, asOf, limitedUntil, mark, plan: row.plan_usage?.plan || null }
}

function sameAccount(account, reading) {
  if (!reading.mark || !account.mark) return !reading.mark && !account.mark
  if (near(account.mark, reading.mark)) return true
  // One agent may only know "limit reached until X" while another still has the full reading.
  const resets = r => [r.limitedUntil, ...r.meters.map(m => m.reset)].filter(Boolean)
  const onlyLimit = !reading.meters.length || !account.meters.length
  return onlyLimit && resets(account).some(a => resets(reading).some(b => near(a, b)))
}

const usedSum = r => r.meters.reduce((sum, m) => sum + 100 - m.left, 0)
const better = (a, b) =>
  Boolean(a.meters.length) !== Boolean(b.meters.length)
    ? a.meters.length > 0
    : a.stale !== b.stale
      ? !a.stale
      : usedSum(a) > usedSum(b)

/** `[{ agent, profile, payload }]` -> one entry per real account. */
function consolidate(reads, now = Date.now()) {
  const accounts = []
  for (const { agent, profile, payload } of reads) {
    for (const row of payload?.providers || []) {
      if (row.authenticated === false || row.is_user_defined || NOT_ACCOUNTS.has(row.slug)) continue
      if (!row.is_current && !LINKED.test(row.slug)) continue
      const reading = readRow(row, now)
      let account = accounts.find(a => a.slug === row.slug && sameAccount(a, reading))
      if (!account) {
        account = { slug: row.slug, name: providerName(row), running: [], linked: [], profiles: [], ...reading }
        accounts.push(account)
      } else {
        const limitedUntil = account.limitedUntil || reading.limitedUntil
        const models = reading.models.length ? reading.models : account.models
        const plan = account.plan || reading.plan
        if (better(reading, account)) Object.assign(account, reading)
        Object.assign(account, { limitedUntil, models, plan })
      }
      ;(row.is_current ? account.running : account.linked).push(agent)
      account.profiles.push(profile)
    }
  }
  const order = a => {
    const i = NAMES.findIndex(([re]) => re.test(a.slug))
    return i < 0 ? NAMES.length : i
  }
  accounts.sort((a, b) => order(a) - order(b) || b.running.length - a.running.length)
  for (const a of accounts) {
    const twins = accounts.filter(b => b.name === a.name && b.mark)
    if (a.mark && twins.length > 1) a.number = twins.indexOf(a) + 1
  }
  return accounts
}

/** The agent's title, display name or folder name. */
const shownName = p => (p.ui_meta?.['hermes-bots']?.title || p.display_name || p.name).trim()

async function fetchReads() {
  const { profiles } = await host.request('profiles.list', { include_sessions: false })
  const reads = []
  const failed = []
  // One at a time: a background nicety must not crowd the gateway.
  for (const p of profiles || []) {
    const route = { connectionId: 'local', mode: 'local', profile: p.name, targetProfile: p.name }
    try {
      const payload = await host.requestProfile(route, 'model.options', { profile: p.name, explicit_only: false })
      reads.push({ agent: shownName(p), profile: p.name, payload })
    } catch {
      failed.push(shownName(p))
    }
  }
  return { reads, failed }
}

function refetchInterval(query) {
  const data = query.state.data
  const waiting = !data || consolidate(data.reads).some(a => !a.meters.length && !a.limitedUntil && !NO_READING.test(a.slug))
  return waiting && query.state.dataUpdateCount < WARMUP_TRIES ? WARMUP_MS : POLL_MS
}

/** Traffic light: green from 50% left, yellow from 20%, red below. */
const tone = left => (left < 20 ? 'var(--ui-red)' : left < 50 ? 'var(--ui-yellow)' : 'var(--ui-green)')

/** "Claude", or "Claude 1" when there are several accounts of one provider. */
const label = (name, account) => name + (account.number ? ` ${account.number}` : '')

/**
 * What the chip shows: "Limit", or the session ("S") and week ("W") percentages left. An account
 * without those windows, or with another one lower than both, shows its lowest figure alone.
 * `lights` are the dots of the other style: one each for session and week, and one more for another
 * limit lower than both.
 */
function headline(account) {
  if (account.limitedUntil) {
    return { figures: [{ text: 'Limit', color: 'var(--ui-red)' }], lights: [], color: 'var(--ui-red)' }
  }
  if (!account.meters.length) return { figures: [], lights: [], color: MUTED }
  const color = left => (account.stale ? MUTED : tone(left))
  const lowest = Math.min(...account.meters.map(m => m.left))
  const pair = [['Session', 'S'], ['Week', 'W']]
    .map(([label, letter]) => ({ letter, meter: account.meters.find(m => m.label === label) }))
    .filter(x => x.meter)
  const shown = pair.some(x => x.meter.left === lowest) ? pair : [{ meter: { left: lowest } }]
  const figure = ({ letter, meter }) => ({
    text: `${letter ? `${letter} ` : ''}${meter.left}%`,
    color: color(meter.left)
  })
  const other = pair.some(x => x.meter.left === lowest) ? [] : [{ meter: { left: lowest } }]
  return { figures: shown.map(figure), lights: [...pair, ...other].map(figure), color: color(lowest) }
}

const span = (children, style, key) => jsx('span', { style, children }, key)
const div = (children, style, key) => jsx('div', { style, children }, key)

const section = (title, children) =>
  jsxs('section', {
    style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 0 0', borderTop: `1px solid ${STROKE}` },
    children: [div(title, { color: MUTED, fontSize: '0.6875rem', fontWeight: 600, textTransform: 'uppercase' }), ...children]
  })

const fact = (name, value) =>
  value &&
  jsxs(
    'div',
    {
      style: { display: 'flex', gap: 12 },
      children: [span(name, { color: MUTED, width: 88, flexShrink: 0 }), span(value, { minWidth: 0, overflowWrap: 'anywhere' })]
    },
    name
  )

function Meter({ meter, stale, now, modelOnly }) {
  const color = stale ? MUTED : tone(meter.left)
  return jsxs('div', {
    style: { display: 'flex', flexDirection: 'column', gap: 4 },
    children: [
      jsxs('div', {
        style: { display: 'flex', justifyContent: 'space-between', gap: 8 },
        children: [
          span(meter.label + (modelOnly ? ' (this model only)' : ''), { fontWeight: 600 }),
          span(`${meter.left}% left`, { color, fontWeight: 600 })
        ]
      }),
      div(div(null, { height: '100%', width: `${meter.left}%`, background: color }), {
        height: 6,
        borderRadius: 3,
        overflow: 'hidden',
        background: STROKE
      }),
      meter.reset && div(`resets in ${until(meter.reset, now)} · ${dateTime(meter.reset)}`, { color: SECONDARY, fontSize: '0.75rem' })
    ]
  })
}

/** Where the chips go and how they look, chosen in the panel. */
function Preferences() {
  const { place, style } = useValue($prefs)
  return jsxs('div', {
    style: { display: 'flex', flexDirection: 'column', gap: 8 },
    children: [
      jsxs('div', {
        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
        children: [
          span('Show the chips', { color: SECONDARY }),
          jsx(SegmentedControl, { options: PLACES, value: place, onChange: id => setPref('place', id), sizing: 'content' })
        ]
      }),
      jsxs('div', {
        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
        children: [
          span('Show limits as', { color: SECONDARY }),
          jsx(SegmentedControl, { options: STYLES, value: style, onChange: id => setPref('style', id), sizing: 'content' })
        ]
      })
    ]
  })
}

/** One account: in a chip's card, and on the page (`onPage`), which has its own refresh and no display options. */
function Details({ account, now, readAt, failed, busy, onRefresh, onPage, onClose }) {
  const { meters, models, limitedUntil, running, linked, stale, asOf, plan } = account
  const facts = [fact('Plan', plan)].filter(Boolean)
  return jsxs('div', {
    style: { display: 'flex', flexDirection: 'column', gap: 12, fontSize: '0.8125rem', fontVariantNumeric: 'tabular-nums' },
    children: [
      div(label(account.name, account), { fontSize: '0.9375rem', fontWeight: 600 }),
      facts.length > 0 && section('Account', facts),
      section('Limits', [
        limitedUntil &&
          div(`Limit reached · resets in ${until(limitedUntil, now)} · ${dateTime(limitedUntil)}`, {
            color: 'var(--ui-red)',
            fontWeight: 600
          }),
        ...meters.map((meter, i) => jsx(Meter, { meter, stale, now }, `all-${i}`)),
        ...models.map((meter, i) => jsx(Meter, { meter, stale, now, modelOnly: true }, `model-${i}`)),
        !meters.length &&
          !models.length &&
          !limitedUntil &&
          div(NO_READING.test(account.slug) ? 'Hermes cannot read its quota' : 'No quota reading', { color: SECONDARY })
      ]),
      section('Agents', [
        fact('Running now', running.join(', ') || 'None'),
        fact('Can also use', linked.join(', '))
      ]),
      !onPage && section('Display', [jsx(Preferences, {}, 'preferences')]),
      !onPage &&
        jsx(Button, {
          variant: 'secondary',
          size: 'sm',
          // Closed first: the page hides the chip the card hangs from, and the card would jump to a corner.
          onClick: () => {
            onClose()
            host.navigate(PAGE)
          },
          children: 'All accounts'
        }),
      !onPage &&
      jsxs('div', {
        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingTop: 10, borderTop: `1px solid ${STROKE}` },
        children: [
          jsxs('div', {
            style: { color: MUTED, fontSize: '0.75rem' },
            children: [
              stale
                ? div(`Last known reading${asOf ? ` from ${clock(asOf)}` : ''}; the refresh failed`)
                : readAt && div(`Read at ${clock(readAt)}`),
              failed.length > 0 && div(`Could not read: ${failed.join(', ')}`)
            ]
          }),
          jsx(Button, { variant: 'secondary', size: 'sm', disabled: busy, onClick: onRefresh, children: busy ? 'Reading…' : 'Refresh' })
        ]
      })
    ]
  })
}

function Chip({ account, ...panel }) {
  const { figures, lights, color } = headline(account)
  const dots = useValue($prefs).style === 'dots' && lights.length > 0
  const spoken = (dots ? lights : figures).map(f => f.text.replace(/^S /, 'session ').replace(/^W /, 'week ')).join(', ')
  const name = label(SHORT_NAMES[account.name] || account.name, account)
  const [open, setOpen] = useState(false)
  return jsxs(Popover, {
    open,
    onOpenChange: setOpen,
    children: [
      jsx(PopoverTrigger, {
        asChild: true,
        children: jsxs('button', {
          type: 'button',
          title: `${name}${spoken ? `: ${spoken === 'Limit' ? 'limit reached' : `${spoken} left`}` : ''}. Click for details`,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            alignSelf: 'center',
            gap: 5,
            height: 18,
            padding: '0 8px',
            border: `1px solid ${STROKE}`,
            borderRadius: 9,
            flexShrink: 0,
            cursor: 'pointer'
          },
          children: dots
            ? [
                span(name, { color: SECONDARY }),
                ...lights.map((light, i) =>
                  span(null, { width: 8, height: 8, borderRadius: '50%', background: light.color }, `light-${i}`)
                )
              ]
            : [
                span(null, { width: 7, height: 7, borderRadius: '50%', background: color }),
                span(name, { color: SECONDARY }),
                ...figures.flatMap((f, i) => [
                  i > 0 && span('·', { color: MUTED }, `dot-${i}`),
                  span(f.text, { color: f.color, fontWeight: 600 }, f.text)
                ])
              ]
        })
      }),
      jsx(PopoverContent, {
        side: 'top',
        align: 'end',
        style: { width: 340, maxWidth: '90vw', maxHeight: '75vh', overflowY: 'auto', padding: 14 },
        children: jsx(Details, { account, onClose: () => setOpen(false), ...panel })
      })
    ]
  })
}

/** The chips; they scroll sideways when the window is narrow. */
const hasReading = a => a.meters.length > 0 || a.models.length > 0 || Boolean(a.limitedUntil)

/** "Claude: no reading (Alpha, Beta)": what the warning says about one connection. */
const unreadLine = a => {
  const agents = [...a.running, ...a.linked].join(', ')
  const why = NO_READING.test(a.slug) ? 'Hermes cannot read its quota' : 'no reading'
  return `${label(a.name, a)}: ${why} (${agents})`
}

/** The connections with nothing to read, as one list: in the warning's card and on the page. */
function Unread({ unread }) {
  return jsxs('div', {
    style: { display: 'flex', flexDirection: 'column', gap: 8, fontSize: '0.8125rem' },
    children: [
      div('No quota reading', { fontWeight: 600 }),
      ...unread.map(a => div(unreadLine(a), { color: SECONDARY, overflowWrap: 'anywhere' }, keyOf(a))),
      div('Usually an agent that is not signed in yet.', { color: MUTED, fontSize: '0.75rem' })
    ]
  })
}

function Warning({ unread }) {
  return jsxs(Popover, {
    children: [
      jsx(PopoverTrigger, {
        asChild: true,
        children: jsx('button', {
          type: 'button',
          title: ['No quota reading', ...unread.map(unreadLine)].join('\n'),
          style: {
            alignSelf: 'center',
            height: 18,
            padding: '0 8px',
            border: `1px solid ${STROKE}`,
            borderRadius: 9,
            flexShrink: 0,
            cursor: 'pointer',
            color: 'var(--ui-yellow)'
          },
          children: `⚠ ${unread.length}`
        })
      }),
      jsx(PopoverContent, {
        side: 'top',
        align: 'end',
        style: { width: 340, maxWidth: '90vw', maxHeight: '75vh', overflowY: 'auto', padding: 14 },
        children: jsx(Unread, { unread })
      })
    ]
  })
}

/** The readings as accounts, shared by the chips and the page. */
function useAccounts() {
  const reads = useQuery({ queryKey: [ID], queryFn: fetchReads, refetchInterval })
  // The countdowns move between readings.
  const [, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTick(t => t + 1), 30_000)
    return () => clearInterval(timer)
  }, [])
  const { data, error } = reads
  const now = Date.now()
  const all = data ? consolidate(data.reads, now) : []
  const accounts = all.filter(hasReading)
  const unread = all.filter(a => !hasReading(a))
  const onRefresh = () => void reads.refetch()
  return { reads, data, error, now, accounts, unread, onRefresh }
}

const keyOf = account => `${account.slug}:${[...account.profiles].sort().join(',')}`

function Bar({ place }) {
  const { reads, data, error, now, accounts, unread, onRefresh } = useAccounts()
  return jsxs('div', {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 6,
      minWidth: 0,
      // Under the chat input the row is as wide as the chat; in the status bar it shares it.
      maxWidth: place === 'composer' ? '100%' : '60vw',
      overflowX: 'auto',
      overflowY: 'hidden',
      scrollbarWidth: 'none',
      whiteSpace: 'nowrap',
      fontSize: '0.6875rem',
      fontVariantNumeric: 'tabular-nums',
      color: MUTED
    },
    children: [
      !data && span(error ? 'Accounts unavailable' : 'Accounts…'),
      data && !accounts.length && !unread.length && span('No accounts'),
      ...accounts.map(account =>
        jsx(
          Chip,
          {
            account,
            now,
            readAt: reads.dataUpdatedAt,
            failed: data.failed,
            busy: reads.isFetching,
            onRefresh
          },
          keyOf(account)
        )
      ),
      unread.length > 0 && jsx(Warning, { unread }, 'unread')
    ]
  })
}

/** Every account together: one section per provider, one card per account. */
function AccountsPage() {
  const { reads, data, error, now, accounts, unread, onRefresh } = useAccounts()
  const providers = [...new Set(accounts.map(a => a.name))]
  const card = account =>
    jsx(
      'div',
      {
        style: { width: 340, maxWidth: '100%', padding: 14, border: `1px solid ${STROKE}`, borderRadius: 10 },
        children: jsx(Details, { account, now, readAt: reads.dataUpdatedAt, failed: [], onPage: true })
      },
      keyOf(account)
    )
  return jsxs('div', {
    className: 'h-full',
    style: { overflowY: 'auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 24 },
    children: [
      jsxs('div', {
        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
        children: [
          jsx('h1', { style: { fontSize: '1.25rem', fontWeight: 600 }, children: 'Accounts' }),
          jsx(Button, {
            variant: 'secondary',
            size: 'sm',
            disabled: reads.isFetching,
            onClick: onRefresh,
            children: reads.isFetching ? 'Reading…' : 'Refresh'
          })
        ]
      }),
      !data && div(error ? 'Accounts unavailable' : 'Accounts…', { color: MUTED }),
      data && !accounts.length && !unread.length && div('No accounts', { color: MUTED }),
      data?.failed.length > 0 && div(`Could not read: ${data.failed.join(', ')}`, { color: MUTED }),
      ...providers.map(provider =>
        jsxs(
          'section',
          {
            style: { display: 'flex', flexDirection: 'column', gap: 10 },
            children: [
              jsx('h2', { style: { fontSize: '0.875rem', fontWeight: 600, color: SECONDARY }, children: provider }),
              div(accounts.filter(a => a.name === provider).map(card), {
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'flex-start',
                gap: 12
              })
            ]
          },
          provider
        )
      ),
      unread.length > 0 && jsx(Unread, { unread }, 'unread')
    ]
  })
}

/** Each place is registered; only the chosen one draws (and reads) anything. */
function Placed({ place }) {
  return useValue($prefs).place === place ? jsx(Bar, { place }) : null
}

export { consolidate, until }

export default {
  id: ID,
  name: 'Account Quotas',
  register(ctx) {
    storage = ctx.storage
    $prefs.set({
      place: storage.get('place', 'statusbar') === 'composer' ? 'composer' : 'statusbar',
      style: storage.get('style', 'numbers') === 'dots' ? 'dots' : 'numbers'
    })
    // The redesigned interface shows the status bar only in Advanced mode; under the input it always shows.
    ctx.register({ id: 'status', area: 'statusBar.right', render: () => jsx(Placed, { place: 'statusbar' }) })
    ctx.register({ id: 'underside', area: 'composer.underside', render: () => jsx(Placed, { place: 'composer' }) })
    ctx.register({ id: 'page', area: ROUTES_AREA, data: { path: PAGE }, render: () => jsx(AccountsPage, {}) })
    ctx.register({ id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: PAGE, label: 'Accounts', codicon: 'account' } })
  }
}
