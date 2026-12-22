/**
 * Account Quotas: one chip per linked account showing the lowest % left, in the bottom status bar or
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
 * The Claude address, organisation and plan need this package's backend (dashboard/); without it the
 * accounts are numbered.
 */
import {
  atom,
  Button,
  host,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SegmentedControl,
  ToggleRow,
  useQuery,
  useValue
} from '@hermes/plugin-sdk'
import { useEffect, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'account-quotas'
const CLAUDE = 'claude-subscription-directsdk-experimental'
// The plugin's own backend (ctx.rest), set on register. Without it the accounts stay numbered.
let rest = null
// Both preferences are kept in the plugin's own storage, set on register.
const PLACES = [
  { id: 'statusbar', label: 'Bottom bar' },
  { id: 'composer', label: 'Under the chat input' }
]
const $prefs = atom({ hideEmails: true, place: 'statusbar' })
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

/**
 * Puts what each Claude login records on its account: `logins` is `{ profile: { email, organisation?,
 * plan? } }`. Only when the account's agents agree on the address. The short name (`alias`) is used
 * only when no other account would get the same one; otherwise the account keeps its number.
 */
function nameAccounts(accounts, logins = {}) {
  const found = accounts.map(a => {
    if (a.slug !== CLAUDE) return null
    const mine = a.profiles.map(p => logins[p]).filter(l => l?.email)
    if (new Set(mine.map(l => l.email)).size !== 1) return null
    const agreed = key => (new Set(mine.map(l => l[key])).size === 1 ? mine[0][key] : undefined)
    return { email: mine[0].email, organisation: agreed('organisation'), plan: agreed('plan') }
  })
  const short = login => login?.email.split('@')[0]
  return accounts.map((a, i) => {
    const login = found[i]
    if (!login) return a
    const unique = found.filter(other => short(other) === short(login)).length === 1
    return { ...a, ...login, alias: unique ? short(login) : undefined }
  })
}

/**
 * Unless "Show emails" is on (it is off at first), drops everything taken from an address. The address and the organisation read
 * "Hidden", and the chip loses the short name, so it falls back to the account's number.
 */
function maskAccounts(accounts, hideEmails) {
  if (!hideEmails) return accounts
  return accounts.map(a =>
    a.email ? { ...a, email: 'Hidden', organisation: a.organisation && 'Hidden', alias: undefined } : a
  )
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

const tone = left => (left <= 0 ? 'var(--ui-red)' : left <= 30 ? 'var(--ui-orange)' : 'var(--ui-green)')

/** "Claude sam" when the address is known, else "Claude 1". */
const label = (name, account) => {
  const suffix = account.alias || account.number
  return name + (suffix ? ` ${suffix}` : '')
}

/** The chip's one figure: "Limit", the lowest account-wide % left, or nothing to say. */
function headline(account) {
  if (account.limitedUntil) return { figure: 'Limit', color: 'var(--ui-red)' }
  if (!account.meters.length) return { figure: null, color: MUTED }
  const left = Math.min(...account.meters.map(m => m.left))
  return { figure: `${left}%`, color: account.stale ? MUTED : tone(left) }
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

/** The two preferences, in the panel and in Settings. */
function Preferences() {
  const { hideEmails, place } = useValue($prefs)
  return jsxs('div', {
    style: { display: 'flex', flexDirection: 'column', gap: 8 },
    children: [
      jsx(ToggleRow, { label: 'Show emails', checked: !hideEmails, onChange: on => setPref('hideEmails', !on) }),
      jsxs('div', {
        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
        children: [
          span('Show the chips', { color: SECONDARY }),
          jsx(SegmentedControl, { options: PLACES, value: place, onChange: id => setPref('place', id), sizing: 'content' })
        ]
      })
    ]
  })
}

function Details({ account, now, readAt, failed, busy, onRefresh }) {
  const { meters, models, limitedUntil, running, linked, stale, asOf, email, organisation, plan } = account
  const facts = [fact('Email', email), fact('Organisation', organisation), fact('Plan', plan)].filter(Boolean)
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
      section('Display', [jsx(Preferences, {}, 'preferences')]),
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
  const { figure, color } = headline(account)
  const name = label(SHORT_NAMES[account.name] || account.name, account)
  return jsxs(Popover, {
    children: [
      jsx(PopoverTrigger, {
        asChild: true,
        children: jsxs('button', {
          type: 'button',
          title: `${name}${figure ? `: ${figure === 'Limit' ? 'limit reached' : `${figure} left`}` : ''}. Click for details`,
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
          children: [
            span(null, { width: 7, height: 7, borderRadius: '50%', background: color }),
            span(name, { color: SECONDARY }),
            figure && span(figure, { color, fontWeight: 600 })
          ]
        })
      }),
      jsx(PopoverContent, {
        side: 'top',
        align: 'end',
        style: { width: 340, maxWidth: '90vw', maxHeight: '75vh', overflowY: 'auto', padding: 14 },
        children: jsx(Details, { account, ...panel })
      })
    ]
  })
}

/** The chips; they scroll sideways when the window is narrow. */
function Bar({ place }) {
  const { hideEmails } = useValue($prefs)
  const reads = useQuery({ queryKey: [ID], queryFn: fetchReads, refetchInterval })
  const logins = useQuery({
    queryKey: [ID, 'logins'],
    // Asked of the default profile, where the backend is enabled, whichever agent's chat is open:
    // Hermes refuses a user plugin's backend to any other profile of a shared gateway.
    queryFn: () => rest('/logins?profile=default'),
    refetchInterval: POLL_MS,
    retry: false
  })
  // The countdowns move between readings.
  const [, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTick(t => t + 1), 30_000)
    return () => clearInterval(timer)
  }, [])
  const { data, error } = reads
  const now = Date.now()
  const accounts = data
    ? maskAccounts(nameAccounts(consolidate(data.reads, now), logins.data?.claude), hideEmails)
    : []
  const onRefresh = () => {
    void reads.refetch()
    void logins.refetch()
  }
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
      data && !accounts.length && span('No accounts'),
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
          `${account.slug}:${[...account.profiles].sort().join(',')}`
        )
      )
    ]
  })
}

/** Each place is registered; only the chosen one draws (and reads) anything. */
function Placed({ place }) {
  return useValue($prefs).place === place ? jsx(Bar, { place }) : null
}

export { consolidate, maskAccounts, nameAccounts, until }

export default {
  id: ID,
  name: 'Account Quotas',
  register(ctx) {
    rest = path => ctx.rest(path)
    storage = ctx.storage
    $prefs.set({
      hideEmails: storage.get('hideEmails', true) !== false,
      place: storage.get('place', 'statusbar') === 'composer' ? 'composer' : 'statusbar'
    })
    // The redesigned interface shows the status bar only in Advanced mode; under the input it always shows.
    ctx.register({ id: 'status', area: 'statusBar.right', render: () => jsx(Placed, { place: 'statusbar' }) })
    ctx.register({ id: 'underside', area: 'composer.underside', render: () => jsx(Placed, { place: 'composer' }) })
    ctx.registerSettingsPage?.({ id: 'settings', title: 'Account Quotas', render: () => jsx(Preferences, {}) })
  }
}
