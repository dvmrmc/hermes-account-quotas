// Loads desktop/plugin.js outside the app, with a stand-in for the SDK and React.
// Run with: node --experimental-vm-modules --test tests/*.test.mjs
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../desktop/plugin.js', import.meta.url), 'utf8')

export async function load({ saved = {} } = {}) {
  const state = { reads: { data: undefined }, logins: { data: undefined } }
  const context = vm.createContext({ Date, Math, Number, Set, Object, Boolean, setInterval, clearInterval })
  const jsx = (type, props) => (typeof type === 'function' ? type(props) : { type, props })
  const atom = value => ({ get: () => value, set: next => (value = next) })
  const sdk = {
    atom,
    useValue: store => store.get(),
    useQuery: options => (options.queryKey[1] === 'logins' ? state.logins : state.reads),
    host: {},
    Button: 'Button',
    Popover: 'Popover',
    PopoverTrigger: 'PopoverTrigger',
    PopoverContent: 'PopoverContent',
    SegmentedControl: 'SegmentedControl',
    ToggleRow: 'ToggleRow'
  }
  const modules = {
    '@hermes/plugin-sdk': sdk,
    react: { useEffect: () => {}, useState: value => [value, () => {}] },
    'react/jsx-runtime': { jsx, jsxs: jsx }
  }
  const module = new vm.SourceTextModule(source, { context })
  await module.link(name => {
    const exports = modules[name]
    return new vm.SyntheticModule(Object.keys(exports), function () {
      for (const key in exports) this.setExport(key, exports[key])
    }, { context })
  })
  await module.evaluate()

  const registered = {}
  let settings
  const storage = { ...saved }
  module.namespace.default.register({
    register: c => (registered[c.id] = c),
    registerSettingsPage: page => (settings = page),
    storage: { get: (k, fallback) => (k in storage ? storage[k] : fallback), set: (k, v) => (storage[k] = v) },
    rest: async () => ({})
  })
  return { ...module.namespace, state, registered, storage, settings: () => settings }
}

export const nodes = n =>
  n == null || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props.children)]
const raw = n =>
  n == null || typeof n === 'boolean'
    ? ''
    : Array.isArray(n)
      ? n.map(raw).join(' ')
      : typeof n === 'object'
        ? raw(n.props.children)
        : String(n)
export const text = n => raw(n).replace(/\s+/g, ' ').trim()
export const chips = tree => nodes(tree).filter(n => n.type === 'button').map(text)
export const panels = tree => nodes(tree).filter(n => n.type === 'PopoverContent').map(text)
/** Everything a user could see, tooltips included. */
export const visible = tree => [text(tree), ...nodes(tree).map(n => n.props.title || '')].join(' ')

const later = hours => new Date(Date.now() + hours * 36e5).toISOString()
export const session = (used, hours = 3) => ({ label: 'Current session', used_percent: used, resets_at: later(hours), scope: 'account' })
export const week = (used, hours = 90) => ({ label: 'Current week', used_percent: used, resets_at: later(hours), scope: 'account' })
export const modelWeek = (used, hours = 90) => ({ label: 'Example model week', used_percent: used, resets_at: later(hours), scope: 'model' })
export const CLAUDE = 'claude-subscription-directsdk-experimental'
export const provider = (slug, windows = [], extra = {}) => ({
  slug, authenticated: true, is_current: true, usage: { windows }, ...extra
})
export const agent = (name, ...providers) => ({ agent: name, profile: name.toLowerCase(), payload: { providers } })
