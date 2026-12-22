import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agent, chips, CLAUDE, load, modelWeek, nodes, panels, provider, session, visible, week } from './harness.mjs'

const show = async (reads, { logins, saved = { hideEmails: false }, place = 'status', failed = [] } = {}) => {
  const plugin = await load({ saved })
  plugin.state.reads = { data: { reads, failed }, dataUpdatedAt: Date.now() }
  plugin.state.logins = { data: logins && { claude: logins } }
  const tree = plugin.registered[place].render()
  return { plugin, tree }
}
const plain = value => JSON.parse(JSON.stringify(value))
const nodesOf = (tree, type) => nodes(tree).filter(n => n.type === type)

const two = [
  agent('Alpha', provider(CLAUDE, [session(10), week(20)])),
  agent('Beta', provider(CLAUDE, [session(30), week(60, 120)]))
]
const logins = {
  alpha: { email: 'sam@example.com', organisation: 'Example Org', plan: 'Team' },
  beta: { email: 'robin@example.org', organisation: "robin@example.org's Organization", plan: 'Max' }
}

test('one account', async () => {
  const { tree } = await show([agent('Alpha', provider(CLAUDE, [session(10), week(20)]))])
  assert.deepEqual(chips(tree), ['Claude 80%'])
})

test('several accounts without the backend are numbered', async () => {
  const { tree } = await show(two)
  assert.deepEqual(chips(tree), ['Claude 1 80%', 'Claude 2 40%'])
  assert.ok(!panels(tree)[0].includes('Email'))
})

test('agents on one account share a chip', async () => {
  const windows = [session(10), week(20)]
  const { tree } = await show([agent('Alpha', provider(CLAUDE, windows)), agent('Beta', provider(CLAUDE, windows))])
  assert.deepEqual(chips(tree), ['Claude 80%'])
  assert.ok(panels(tree)[0].includes('Running now Alpha, Beta'))
})

test('the backend names the accounts when emails are shown', async () => {
  const { tree } = await show(two, { logins })
  assert.deepEqual(chips(tree), ['Claude sam 80%', 'Claude robin 40%'])
  for (const fact of ['sam@example.com', 'Example Org', 'Team', 'Running now', 'Refresh']) {
    assert.ok(panels(tree)[0].includes(fact), fact)
  }
})

test('an agent with several logins (left out by the backend) keeps its account numbered', async () => {
  const { tree } = await show(two, { logins: { alpha: logins.alpha } })
  assert.deepEqual(chips(tree), ['Claude sam 80%', 'Claude 2 40%'])
})

test('agents on one account with different addresses are not named', async () => {
  const { nameAccounts } = await load()
  const [account] = nameAccounts([{ slug: CLAUDE, profiles: ['a', 'b'] }], {
    a: { email: 'sam@example.com' },
    b: { email: 'robin@example.com' }
  })
  assert.equal(account.email, undefined)
})

test('the same short name twice falls back to numbers', async () => {
  const { tree } = await show(two, {
    logins: { alpha: { email: 'sam@example.com' }, beta: { email: 'sam@example.org' } }
  })
  assert.deepEqual(chips(tree), ['Claude 1 80%', 'Claude 2 40%'])
})

test('no Claude plugin: other providers only, no names', async () => {
  const { tree } = await show([agent('Alpha', provider('openai-codex', [week(25)]))], { logins: {} })
  assert.deepEqual(chips(tree), ['Codex 75%'])
})

test('Nous plan gauges', async () => {
  const gauges = [{ title: 'Monthly', left_fraction: 0.4, resets_at_ms: Date.now() + 36e5, scope: 'all' }]
  const { tree } = await show([agent('Alpha', provider('nous', [], { plan_usage: { plan: 'Plus', gauges } }))])
  assert.deepEqual(chips(tree), ['Nous 40%'])
  assert.ok(panels(tree)[0].includes('Plan Plus'))
})

test('an API-key provider in use has a chip with no figure; an unused one has none', async () => {
  const { tree } = await show([
    agent('Alpha', provider('openrouter', [], { name: 'OpenRouter' }), provider('mistral', [], { is_current: false }))
  ])
  assert.deepEqual(chips(tree), ['OpenRouter'])
  assert.ok(panels(tree)[0].includes('No quota reading'))
})

test('local, user-defined and signed-out providers are skipped', async () => {
  const { tree } = await show([
    agent('Alpha', provider('ollama'), provider('custom', [], { is_user_defined: true }), provider(CLAUDE, [week(1)], { authenticated: false }))
  ])
  assert.deepEqual(chips(tree), [])
})

test('limit reached, model-only windows and past windows', async () => {
  const limit = { scope: 'account', resets_at: new Date(Date.now() + 36e5).toISOString() }
  const { tree } = await show([
    agent('Alpha', provider(CLAUDE, [session(40), week(88), modelWeek(100)]), provider('nous', [], { limit })),
    agent('Beta', provider('xai', [week(50, -1)]))
  ])
  assert.deepEqual(chips(tree), ['Claude 12%', 'Grok', 'Nous Limit'])
  assert.ok(panels(tree)[0].includes('Example model week (this model only)'))
  assert.ok(panels(tree)[1].includes('Hermes cannot read its quota'))
})

test('loading, error and agents that could not be read', async () => {
  const plugin = await load()
  assert.equal(visible(plugin.registered.status.render()).trim(), 'Accounts…')
  plugin.state.reads = { data: undefined, error: new Error('offline') }
  assert.equal(visible(plugin.registered.status.render()).trim(), 'Accounts unavailable')
  const { tree } = await show(two, { failed: ['Gamma'] })
  assert.ok(panels(tree)[0].includes('Could not read: Gamma'))
})

test('emails are hidden by default: addresses, organisations and the names taken from them', async () => {
  const { plugin, tree } = await show(two, { logins, saved: {} })
  assert.deepEqual(chips(tree), ['Claude 1 80%', 'Claude 2 40%'])
  assert.doesNotMatch(visible(tree), /@|sam|robin|Example Org/)
  assert.ok(panels(tree)[0].includes('Email Hidden Organisation Hidden Plan Team'))
  assert.equal(nodesOf(tree, 'ToggleRow')[0].props.checked, false)
  assert.equal(plugin.storage.hideEmails, undefined)
})

test('the toggle is saved and applies at once', async () => {
  const { plugin, tree } = await show(two, { logins })
  const toggle = nodesOf(tree, 'ToggleRow')[0]
  toggle.props.onChange(false)
  assert.equal(plugin.storage.hideEmails, true)
  assert.doesNotMatch(visible(plugin.registered.status.render()), /@|sam|robin/)
  toggle.props.onChange(true)
  assert.ok(visible(plugin.registered.status.render()).includes('sam@example.com'))
})

test('placement: status bar by default, or under the chat input, saved', async () => {
  const { plugin, tree } = await show(two)
  assert.equal(plugin.registered.status.area, 'statusBar.right')
  assert.equal(plugin.registered.underside.area, 'composer.underside')
  assert.equal(plugin.registered.underside.render(), null)
  nodesOf(tree, 'SegmentedControl')[0].props.onChange('composer')
  assert.equal(plugin.storage.place, 'composer')
  assert.equal(plugin.registered.status.render(), null)
  assert.equal(chips(plugin.registered.underside.render()).length, 2)
  assert.equal(plugin.settings().title, 'Account Quotas')
  assert.equal(nodesOf(plugin.settings().render(), 'SegmentedControl')[0].props.value, 'composer')
})

test('a saved placement is restored', async () => {
  const { tree } = await show(two, { saved: { place: 'composer' }, place: 'underside' })
  assert.deepEqual(plain(chips(tree)), ['Claude 1 80%', 'Claude 2 40%'])
})
