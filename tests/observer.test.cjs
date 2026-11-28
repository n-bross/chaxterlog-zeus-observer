const vm = require('node:vm')
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadObserver } = require('./load.cjs')

// Minimal DOM: parent links, rendering (display/visibility), selector matching for the selectors the observer uses.
class Text {
  constructor(value) { this.value = value; this.parent = null }
  get textContent() { return this.value }
  contains(node) { return node === this }
}
class El {
  constructor(tag, { id = '', className = '', display = true, visibility = 'visible' } = {}, children = []) {
    Object.assign(this, { tagName: tag.toUpperCase(), id, className, display, visibility, parent: null, children: [] })
    children.forEach((c) => this.append(typeof c === 'string' ? new Text(c) : c))
  }
  append(child) { child.parent = this; this.children.push(child); return child }
  get textContent() { return this.children.map((c) => c.textContent).join('') }
  get rendered() { return this.display && (!this.parent || this.parent.rendered) }
  // Like the real innerText: rendered text only, but raw textContent for an unrendered element.
  get innerText() {
    if (!this.rendered) return this.textContent
    return this.children.map((c) => c instanceof Text ? c.value : (c.rendered && c.computedVisibility !== 'hidden' ? c.innerText : '')).join('')
  }
  get computedVisibility() { return this.visibility === 'inherit' && this.parent ? this.parent.computedVisibility : this.visibility }
  getClientRects() { return this.rendered ? [{}] : [] }
  contains(node) { for (let n = node; n; n = n.parent) if (n === this) return true; return false }
  *descendants() { for (const c of this.children) if (c instanceof El) { yield c; yield* c.descendants() } }
  matches(simple) {
    if (simple.startsWith('#')) return this.id === simple.slice(1)
    if (simple.startsWith('.')) return this.className.split(' ').includes(simple.slice(1))
    return this.tagName === simple.toUpperCase()
  }
  // Supports "a" and "ancestor descendant" selectors.
  matchesSelector(selector) {
    const parts = selector.trim().split(/\s+/)
    if (!this.matches(parts.pop())) return false
    let n = this.parent
    for (const part of parts.reverse()) { while (n && !n.matches(part)) n = n.parent; if (!n) return false; n = n.parent }
    return true
  }
  closest(selector) { for (let n = this; n; n = n.parent) if (n.matchesSelector(selector)) return n; return null }
  querySelectorAll(selectors) {
    const list = selectors.split(',')
    return [...this.descendants()].filter((e) => list.some((s) => e.matchesSelector(s)))
  }
}

function fixture() {
  const records = []
  const clicks = [], observers = []
  let now = Date.parse('2026-11-28T08:00:00.000Z')
  const button = new El('button', { id: 'TerminalButton0' }, ['Kommt/Geht'])
  button.click = () => { throw new Error('Observer must never click') }
  const other = new El('button', {}, ['Kommt/Geht'])
  const actions = new El('div', { id: 'uiBookingActions' }, [button])
  let result = new El('div', { id: 'TerminalResult' }, ['Online'])
  const body = new El('body', {}, [actions, result, other])
  const html = new El('html', {}, [body])
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])) }
    static now() { return now }
  }
  const exports = loadObserver()
  const context = vm.createContext({
    Date: FakeDate,
    window: { webkit: { messageHandlers: { zeusObservation: { postMessage: async (record) => records.push(record) } } } },
    location: { origin: exports.ZEUS_ORIGIN },
    getComputedStyle: (e) => ({ visibility: e.computedVisibility }),
    document: {
      documentElement: html,
      addEventListener: (name, listener, capture) => { assert.equal(name, 'click'); clicks.push({ listener, capture }) },
      getElementById: (id) => [...html.descendants()].find((e) => e.id === id) ?? null,
    },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; this.targets = []; observers.push(this) }
      observe(target, options) { this.targets.push({ target, options }) }
    },
    fetch() { throw new Error('Observer must not make requests') },
    XMLHttpRequest: class { constructor() { throw new Error('Observer must not make requests') } },
  })
  const install = () => vm.runInContext(exports.OBSERVER_SCRIPT, context)
  const status = install()
  // Delivers a mutation record only to observers whose target and options would really see it.
  const mutate = (record) => {
    const flag = { childList: 'childList', characterData: 'characterData', attributes: 'attributes' }[record.type]
    for (const o of observers) {
      if (o.targets.some(({ target, options }) => options[flag] && (target === record.target || (options.subtree && target.contains(record.target))))) {
        o.callback([{ addedNodes: [], ...record }])
      }
    }
  }
  const click = (target, isTrusted = true) => clicks.forEach(({ listener }) => listener({ isTrusted, target }))
  const setText = (text) => {
    result.children[0].value = text
    mutate({ type: 'characterData', target: result.children[0] })
  }
  return {
    records, clicks, observers, install, status, mutate, click, setText, body, button, other, html,
    get result() { return result },
    replaceResult(node) { body.children[body.children.indexOf(result)] = node; node.parent = body; result.parent = null; result = node; mutate({ type: 'childList', target: body, addedNodes: [node] }) },
    tap: () => click(button),
    advance: (ms) => { now += ms },
  }
}

test('the observer is passive until a real user taps the terminal button', () => {
  const f = fixture()
  f.setText('Saldo -2.53')
  f.click(f.button, false)
  f.click(f.other) // same label, but outside #uiBookingActions
  f.click(f.body)
  assert.equal(f.records.length, 0)
})

test('records the user tap and the changing terminal result, without submitting anything', () => {
  const f = fixture()
  assert.deepEqual(JSON.parse(JSON.stringify(f.status)), { installed: true, failures: 0 })
  f.tap()
  f.setText('Kommt 15:30 Saldo -2.53')
  assert.equal(f.records.length, 2)
  assert.equal(f.records[0].kind, 'tap')
  assert.equal(f.records[0].result.text, 'Online')
  assert.equal(f.records[1].kind, 'result')
  assert.equal(f.records[1].result.text, 'Kommt 15:30 Saldo -2.53')
})

test('the observer watches the whole document for subtree text, node and attribute changes', () => {
  const f = fixture()
  assert.equal(f.observers.length, 1)
  assert.equal(f.observers[0].targets.length, 1)
  const { target, options } = f.observers[0].targets[0]
  assert.equal(target, f.html)
  assert.equal(options.subtree && options.childList && options.characterData && options.attributes, true)
})

test('repeated installation adds no listeners and unchanged mutations do not duplicate records', () => {
  const f = fixture()
  f.install()
  f.install()
  assert.equal(f.clicks.length, 1)
  assert.equal(f.observers.length, 1)
  f.tap()
  f.setText('Kommt 15:30 Saldo -2.53')
  f.setText('Kommt 15:30 Saldo -2.53')
  assert.equal(f.records.length, 2)
})

test('mutations outside the terminal result are ignored, a replaced result element is captured', () => {
  const f = fixture()
  f.tap()
  f.result.children[0].value = 'changed silently'
  f.mutate({ type: 'attributes', target: f.body }) // unrelated change elsewhere
  assert.equal(f.records.length, 1)
  f.replaceResult(new El('div', { id: 'TerminalResult' }, ['Kommt 15:30']))
  assert.equal(f.records.length, 2)
  assert.equal(f.records[1].result.text, 'Kommt 15:30')
})

test('the capture window closes after the timeout', () => {
  const f = fixture()
  f.tap()
  f.advance(31_000)
  f.setText('late refresh')
  assert.equal(f.records.length, 1)
})

test('hidden terminal text and hidden fields are never recorded', () => {
  const f = fixture()
  const visible = new El('span', { className: 'term-result-status' }, ['Gebucht'])
  const hidden = new El('span', { className: 'term-result-value', display: false }, ['secret-hidden'])
  const invisible = new El('span', { className: 'term-result-type', visibility: 'hidden' }, ['secret-invisible'])
  f.replaceResult(new El('div', { id: 'TerminalResult' }, ['Saldo ', visible, hidden, invisible]))
  f.tap()
  const snapshot = f.records[0].result
  assert.equal(snapshot.text, 'Saldo Gebucht')
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.fields)), [{ tag: 'SPAN', className: 'term-result-status', text: 'Gebucht' }])
  assert.equal(JSON.stringify(f.records).includes('secret'), false)
  // An entirely hidden result is not a response.
  const f2 = fixture()
  f2.replaceResult(new El('div', { id: 'TerminalResult', display: false }, ['secret-hidden']))
  f2.tap()
  assert.equal(f2.records[0].result, null)
})

test('delivery failures are counted instead of looking like an empty capture', () => {
  const exports = loadObserver()
  const context = vm.createContext({
    Date,
    window: { webkit: { messageHandlers: { zeusObservation: { postMessage: () => { throw new Error('bridge down') } } } } },
    location: { origin: exports.ZEUS_ORIGIN },
    getComputedStyle: () => ({ visibility: 'visible' }),
    document: { documentElement: {}, addEventListener: (_n, l) => { context.click = l }, getElementById: () => null },
    MutationObserver: class { observe() {} },
  })
  vm.runInContext(exports.OBSERVER_SCRIPT, context)
  const button = new El('button', {}, ['Kommt/Geht'])
  new El('div', { id: 'uiBookingActions' }, [button])
  context.click({ isTrusted: true, target: button })
  assert.equal(vm.runInContext(exports.OBSERVER_SCRIPT, context).failures, 1)
})

test('the native recorder keeps only the allowed shape, also inside result fields', () => {
  const { normalizeObservation } = loadObserver()
  const at = '2026-11-28T08:00:01.000Z', tapAt = '2026-11-28T08:00:00.000Z'
  const normalized = normalizeObservation({
    kind: 'result', at, tapAt, button: 'Kommt/Geht',
    password: 'do-not-store', cookies: 'do-not-store', requestBody: 'do-not-store',
    result: {
      text: 'Saldo -2.53', unexpected: 'do-not-store',
      fields: [{ tag: 'SPAN', className: 'term-result-value', text: '-2.53', html: 'do-not-store' }, 'do-not-store', null],
    },
  })
  assert.deepEqual(JSON.parse(JSON.stringify(normalized)), {
    kind: 'result', at, tapAt, button: 'Kommt/Geht',
    result: { text: 'Saldo -2.53', fields: [{ tag: 'SPAN', className: 'term-result-value', text: '-2.53' }] },
  })
  assert.equal(normalizeObservation({ kind: 'login', password: 'do-not-store' }), null)
})

test('the native recorder rejects malformed timestamps and results', () => {
  const { normalizeObservation } = loadObserver()
  const base = { kind: 'result', at: '2026-11-28T08:00:01.000Z', tapAt: '2026-11-28T08:00:00.000Z', button: 'Kommt/Geht', result: { text: 'x', fields: [] } }
  assert.ok(normalizeObservation(base))
  assert.equal(normalizeObservation({ ...base, at: `  ${' '.repeat(10_000)}2026-11-28T08:00:01.000Z` }), null)
  assert.equal(normalizeObservation({ ...base, tapAt: 'Sat Nov 28 2026' }), null)
  assert.equal(normalizeObservation({ ...base, result: undefined }), null)
  assert.equal(normalizeObservation({ ...base, result: 'text' }), null)
  assert.equal(normalizeObservation({ ...base, result: [] }), null)
  assert.equal(normalizeObservation({ ...base, result: null }), null)
  assert.equal(normalizeObservation({ ...base, kind: 'tap', result: null }).result, null)
})
