// Shared TypeScript loader for the tests: one set of compiler options, transpiled once per file.
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const cache = new Map()
function compile(file) {
  if (!cache.has(file)) {
    cache.set(file, ts.transpileModule(readFileSync(join(__dirname, '..', file), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText)
  }
  return cache.get(file)
}

// Fresh exports of observer.ts on every call.
function loadObserver() {
  const context = { exports: {} }
  vm.runInNewContext(compile('observer.ts'), context)
  return context.exports
}

module.exports = { compile, loadObserver }
