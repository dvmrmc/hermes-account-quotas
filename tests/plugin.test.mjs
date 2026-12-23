import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agent, chips, CLAUDE, load, modelWeek, nodes, panels, provider, session, visible, week } from './harness.mjs'

const show = async (reads, { saved, place = 'status', failed = [] } = {}) => {
  const plugin = await load({ saved })
  plugin.state.reads = { data: { reads, failed }, dataUpdatedAt: Date.now() }
  const tree = plugin.registered[place].render()
  return { plugin, tree }
}
const plain = value => JSON.parse(JSON.stringify(value))
const nodesOf = (tree, type) => nodes(tree).filter(n => n.type === type)

const two = [
  agent('Alpha', provider(CLAUDE, [session(10), week(20)])),
  agent('Beta', provider(CLAUDE, [session(30), week(60, 120)]))
]
test('one account', async () => {
  const { tree } = await show([agent('Alpha', provider(CLAUDE, [session(10), week(20)]))])
  assert.deepEqual(chips(tree), ['Claude S 90% · W 80%'])
})

test('several accounts of one provider are numbered', async () => {
  const { tree } = await show(two)
  assert.deepEqual(chips(tree), ['Claude 1 S 90% · W 80%', 'Claude 2 S 70% · W 40%'])
  assert.ok(panels(tree)[0].includes('Running now Alpha'))
})

test('agents on one account share a chip', async () => {
  const windows = [session(10), week(20)]
  const { tree } = await show([agent('Alpha', provider(CLAUDE, windows)), agent('Beta', provider(CLAUDE, windows))])
  assert.deepEqual(chips(tree), ['Claude S 90% · W 80%'])
  assert.ok(panels(tree)[0].includes('Running now Alpha, Beta'))
})

test('no Claude account: other providers only', async () => {
  const { tree } = await show([agent('Alpha', provider('openai-codex', [week(25)]))])
  assert.deepEqual(chips(tree), ['Codex W 75%'])
})

test('Nous plan gauges', async () => {
  const gauges = [{ title: 'Monthly', left_fraction: 0.4, resets_at_ms: Date.now() + 36e5, scope: 'all' }]
  const { tree } = await show([agent('Alpha', provider('nous', [], { plan_usage: { plan: 'Plus', gauges } }))])
  assert.deepEqual(chips(tree), ['Nous 40%'])
  assert.ok(panels(tree)[0].includes('Plan Plus'))
})

test('an API-key provider in use is listed in the warning; an unused one is not', async () => {
  const { tree } = await show([
    agent('Alpha', provider('openrouter', [], { name: 'OpenRouter' }), provider('mistral', [], { is_current: false }))
  ])
  assert.deepEqual(chips(tree), ['⚠ 1'])
  assert.ok(panels(tree)[0].includes('OpenRouter: no reading (Alpha)'))
  assert.ok(!visible(tree).includes('mistral'))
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
  assert.deepEqual(chips(tree), ['Claude S 60% · W 12%', 'Nous Limit', '⚠ 1'])
  assert.ok(panels(tree)[0].includes('Example model week (this model only)'))
  assert.ok(panels(tree)[2].includes('Grok: Hermes cannot read its quota (Beta)'))
})

test('another window lower than session and week is shown alone', async () => {
  const monthly = { ...week(95), label: 'Monthly' }
  const { tree } = await show([agent('Alpha', provider(CLAUDE, [session(10), week(20), monthly]))])
  assert.deepEqual(chips(tree), ['Claude 5%'])
})

test('dots: one per limit, green from 50% left, yellow from 20%, red below', async () => {
  const account = (s, w, extra = []) => agent('Alpha', provider(CLAUDE, [session(s), week(w), ...extra]))
  const lights = tree =>
    nodesOf(tree, 'span').filter(n => n.props.style?.width === 8).map(n => n.props.style.background)
  const saved = { style: 'dots' }
  const [green, yellow, red] = ['var(--ui-green)', 'var(--ui-yellow)', 'var(--ui-red)']
  let { tree } = await show([account(50, 51)], { saved })
  assert.deepEqual(chips(tree), ['Claude'])
  assert.deepEqual(lights(tree), [green, yellow])
  assert.ok(visible(tree).includes('Claude: session 50%, week 49% left'))
  assert.deepEqual(lights((await show([account(80, 81)], { saved })).tree), [yellow, red])
  const monthly = { ...week(95), label: 'Monthly' }
  assert.deepEqual(lights((await show([account(10, 20, [monthly])], { saved })).tree), [green, green, red])
})

test('the chip style is chosen in the panel and saved', async () => {
  const { plugin, tree } = await show(two)
  nodesOf(tree, 'SegmentedControl')[1].props.onChange('dots')
  assert.equal(plugin.storage.style, 'dots')
  assert.deepEqual(chips(plugin.registered.status.render()), ['Claude 1', 'Claude 2'])
})

test('the accounts page has a section per provider and a card per account, without display options', async () => {
  const { plugin, tree } = await show([...two, agent('Gamma', provider('openai-codex', [week(25)]))])
  nodesOf(tree, 'Button').find(n => n.props.children === 'All accounts').props.onClick()
  assert.equal(plugin.state.sets.at(-1), false, 'the card closes before the page opens')
  assert.equal(plugin.state.path, plugin.registered.page.data.path)
  assert.equal(plugin.registered.nav.data.path, plugin.registered.page.data.path)
  const page = plugin.registered.page.render()
  assert.deepEqual(nodesOf(page, 'h2').map(n => n.props.children), ['Claude', 'Codex / ChatGPT'])
  assert.equal(nodesOf(page, 'section').filter(n => visible(n).startsWith('Limits')).length, 3)
  assert.equal(nodesOf(page, 'SegmentedControl').length, 0)
})

test('connections with no reading share one warning', async () => {
  const { plugin, tree } = await show([
    agent('Alpha', provider(CLAUDE, [week(20)]), provider('openai-codex', [week(25)])),
    agent('Beta', provider(CLAUDE), provider('openai-codex'))
  ])
  assert.deepEqual(chips(tree), ['Claude W 80%', 'Codex W 75%', '⚠ 2'])
  const warning = nodesOf(tree, 'button').at(-1).props.title
  assert.equal(warning, 'No quota reading\nClaude: no reading (Beta)\nCodex / ChatGPT: no reading (Beta)')
  assert.ok(visible(plugin.registered.page.render()).includes('Claude: no reading (Beta)'))
})

test('loading, error and agents that could not be read', async () => {
  const plugin = await load()
  assert.equal(visible(plugin.registered.status.render()).trim(), 'Accounts…')
  plugin.state.reads = { data: undefined, error: new Error('offline') }
  assert.equal(visible(plugin.registered.status.render()).trim(), 'Accounts unavailable')
  const { tree } = await show(two, { failed: ['Gamma'] })
  assert.ok(panels(tree)[0].includes('Could not read: Gamma'))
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
  assert.equal(nodesOf(plugin.registered.underside.render(), 'SegmentedControl')[0].props.value, 'composer')
})

test('a saved placement is restored', async () => {
  const { tree } = await show(two, { saved: { place: 'composer' }, place: 'underside' })
  assert.deepEqual(plain(chips(tree)), ['Claude 1 S 90% · W 80%', 'Claude 2 S 70% · W 40%'])
})
