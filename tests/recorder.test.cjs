// Tests the native receipt handling and export of index.tsx with a mocked Scripting runtime.
// The observer script itself is covered in observer.test.cjs; a real WebView (login navigation,
// reinstallation) still has to be checked on the iPhone.
const vm = require('node:vm')
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { compile, loadObserver } = require('./load.cjs')

const tapAt = '2026-11-28T08:00:00.000Z'
const tap = { kind: 'tap', button: 'Kommt/Geht', at: tapAt, tapAt, result: { text: 'Online', fields: [] } }
const receipt = {
  kind: 'result', button: 'Kommt/Geht', at: '2026-11-28T08:00:01.000Z', tapAt,
  result: { text: 'Kommt 15:30 Saldo -2.53', fields: [{ tag: 'SPAN', className: 'term-result-value', text: '-2.53', html: 'do-not-store' }] },
}
const allowedReceipt = { ...receipt, result: { ...receipt.result, fields: [{ tag: 'SPAN', className: 'term-result-value', text: '-2.53' }] } }

// Runs the real entry point and resolves when it calls Script.exit().
function run({ messages, storage = new Map(), setFails = false, sheets = [] }) {
  const observer = loadObserver()
  const clipboard = [], alerts = [], sheetCalls = []
  let disposed = false, requests = 0
  return new Promise((resolve, reject) => {
    const context = vm.createContext({
      exports: {},
      require: (id) => id === './observer' ? observer : { Script: { exit: () => resolve({ storage, clipboard, alerts, sheetCalls, disposed, requests }) } },
      Storage: {
        get: (key) => storage.get(key),
        set: (key, value) => { if (setFails) throw new Error('disk full'); storage.set(key, value) },
        remove: (key) => storage.delete(key),
      },
      Pasteboard: { setString: async (value) => clipboard.push(value) },
      Dialog: {
        actionSheet: async (options) => { sheetCalls.push(options); return sheets.length ? sheets.shift() : 0 },
        alert: async (options) => { alerts.push(options) },
      },
      WebViewController: class {
        async addScriptMessageHandler(_name, callback) { this.handler = callback }
        async loadURL(url) { assert.equal(url, observer.ZEUS_WORKSPACE_URL); requests++; return true }
        async evaluateJavaScript(source) { assert.equal(source, observer.OBSERVER_SCRIPT); return { installed: true, failures: 0 } }
        async present() { messages.forEach((m) => this.handler(m)) }
        dispose() { disposed = true }
      },
      setTimeout: () => 1, clearTimeout() {},
    })
    try { vm.runInContext(compile('index.tsx'), context) } catch (error) { reject(error) }
  })
}

test('receipt handling stores and exports exactly the allowed shape', async () => {
  const r = await run({ messages: [tap, { ...receipt, password: 'do-not-store' }] })
  assert.equal(r.requests, 1)
  assert.equal(r.disposed, true)
  const expected = [tap, allowedReceipt]
  assert.deepEqual(JSON.parse(JSON.stringify(r.storage.get('zeus-observer.records.v1'))), expected)
  assert.equal(r.clipboard.length, 1)
  assert.deepEqual(JSON.parse(r.clipboard[0]), { schema: 'zeus-observation/v1', records: expected })
  // The privacy warning comes before the copy.
  assert.match(r.sheetCalls.at(-1).message, /Terminal-Text/)
})

test('declining the privacy warning copies nothing', async () => {
  const r = await run({ messages: [tap, receipt], sheets: [0, -1] })
  assert.equal(r.clipboard.length, 0)
})

test('results without a recorded tap are discarded', async () => {
  const r = await run({ messages: [receipt] })
  assert.equal(r.storage.has('zeus-observer.records.v1'), false)
  assert.equal(r.alerts[0].title, 'Keine Stempelung beobachtet')
})

test('a failing Storage.set is reported instead of claiming the capture was saved', async () => {
  const r = await run({ messages: [tap, receipt], setFails: true, sheets: [1] })
  assert.equal(r.sheetCalls[0].title, 'Beobachtung nicht vollständig gespeichert')
  assert.match(r.sheetCalls[0].message, /nur 0 von 2/)
})

test('the entry limit never keeps a tap without room for its result and reports truncation', async () => {
  const messages = []
  for (let i = 0; i < 60; i++) {
    const t = new Date(Date.parse(tapAt) + i * 1000).toISOString()
    messages.push({ ...tap, at: t, tapAt: t }, { ...receipt, tapAt: t })
  }
  const r = await run({ messages, sheets: [1] })
  const stored = r.storage.get('zeus-observer.records.v1')
  assert.equal(stored.length, 100)
  assert.equal(stored.at(-1).kind, 'result')
  assert.match(r.sheetCalls[0].message, /Limit von 100/)
})
