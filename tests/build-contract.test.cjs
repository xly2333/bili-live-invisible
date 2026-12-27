'use strict'

const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const { ROOT, REG, read, files, plugin, createSandbox } = require('./fixtures.cjs')

async function run(test) {
  const { compile } = await import('../scripts/build.mjs')
  await test('R10 LF attributes under autocrlf=true', () => {
    const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=true', ...args], { cwd: ROOT })
    for (const file of ['.gitattributes', 'package-lock.json', 'src/runtime.ts', 'README.md', files.user]) {
      assert.match(git('check-attr', 'eol', '--', file).toString(), /eol: lf/)
    }
    for (const file of ['src/runtime.ts', 'README.md', 'scripts/build.mjs', files.user]) {
      assert.equal(git('cat-file', '--filters', 'HEAD:' + file).includes(13), false)
    }
  })
  await test('R11 missing typescript exits before writes', () => {
    const child = spawnSync(process.execPath, ['-e', `
      const fs = require('node:fs'), Module = require('node:module')
      let writes = 0
      for (const name of ['writeFileSync', 'mkdirSync', 'renameSync', 'rmSync']) fs[name] = () => { writes++ }
      const resolve = Module._resolveFilename
      Module._resolveFilename = function(id, ...args) {
        if (/^typescript($|\\/)/.test(id)) throw Error('unavailable')
        return resolve.call(this, id, ...args)
      }
      process.on('exit', () => console.log('virtual writes', writes))
      process.argv[1] = require('node:path').resolve('scripts/build.mjs')
      import('./scripts/build.mjs')
    `], { encoding: 'utf8', cwd: ROOT })
    assert.equal(child.status, 1)
    assert.match(child.stderr, /typescript 5\.9\.3.*npm ci/)
    assert.match(child.stdout, /^virtual writes 0\s*$/)
    console.log('missing typescript: exit', child.status, child.stdout.trim())
  })
  await test('R11 invalid virtual component rejected before writes', async () => {
    const { buildTargets } = await import('../scripts/build.mjs')
    const { verify } = await import('../scripts/gates.mjs')
    const outputs = buildTargets()
    const name = REG + '/index.ts'
    outputs.set(name, outputs.get(name) + 'const invalid: number = "x"\n')
    let writes = 0
    const write = fs.writeFileSync
    try {
      fs.writeFileSync = () => { writes++ }
      assert.throws(() => verify(outputs, true), /TS2322/)
    } finally { fs.writeFileSync = write }
    assert.equal(writes, 0)
  })
  await test('R11 missing Git stops before output generation', () => {
    const child = spawnSync(process.execPath, ['-e', `
      const fs = require('node:fs'), cp = require('node:child_process')
      let writes = 0
      fs.writeFileSync = () => { writes++ }
      const exec = cp.execFileSync
      cp.execFileSync = (file, ...args) => {
        if (file === 'git') throw Error('no git')
        return exec(file, ...args)
      }
      require('node:module').syncBuiltinESMExports()
      process.on('exit', () => console.log('virtual writes', writes))
      process.argv[1] = require('node:path').resolve('scripts/build.mjs')
      import('./scripts/build.mjs')
    `], { encoding: 'utf8', cwd: ROOT })
    assert.equal(child.status, 1)
    assert.match(child.stderr, /Git must be available/)
    assert.match(child.stdout, /^virtual writes 0\s*$/)
  })
  await test('R11 partial second write restores both previous outputs', async () => {
    const { buildTargets } = await import('../scripts/build.mjs')
    const { verify } = await import('../scripts/gates.mjs')
    const outputs = buildTargets(), disk = new Map()
    for (const file of [files.user, files.umd]) {
      outputs.set(file, outputs.get(file) + '\n')
      disk.set(path.resolve(ROOT, file), Buffer.from(read(file)))
    }
    const before = new Map(disk)
    let writes = 0
    const load = fs.readFileSync, save = fs.writeFileSync
    try {
      fs.readFileSync = (file, ...args) => disk.get(file) ?? load(file, ...args)
      fs.writeFileSync = (file, code) => {
        assert.ok(disk.has(file))
        if (++writes === 2) {
          disk.set(file, Buffer.from(code.slice(0, 10)))
          throw Error('partial write')
        }
        disk.set(file, Buffer.from(code))
      }
      assert.throws(() => verify(outputs, true), e =>
        e instanceof AggregateError && e.errors[0].message === 'partial write')
    } finally {
      fs.readFileSync = load
      fs.writeFileSync = save
    }
    assert.equal(writes, 4)
    assert.deepEqual(disk, before)
  })
  await test('R11 comments, nested literals, division and regex classes', () => {
    const code = [
      "const word = 'a  /*  */  b'; // ignore",
      'const n = 12 / 3 /* skip */ / 2;',
      'result = `x  ${`y ${n + (/[/ ]/.test("/") ? 1 : 0)}`}  ${word}`',
    ].join('\n')
    const context = {}
    vm.runInNewContext(compile(code), context)
    assert.equal(context.result, 'x  y 3  a  /*  */  b')
  })
  const counterexamples = [
    'class A {}\n/a  b/.test("a  b") ? result=1 : result=2',
    'const of=8; result=of / 2',
    'result=typeof (function(){} / 2)',
    'let n=2; result=1 < ! --n',
    'const o={body(){return 12}}; result=o.body()',
    'let n=0; const o={set body(x){n=x},get body(){return n}}; o.body=9; result=o.body',
    'const {body=1}={body:3}; result=body',
    'const o={export:4}; result=o.export',
    'let body=6; ({body=1}={body:4}); result={body}.body',
    'const body=7; function local(body){return () => ({body}).body}; result=local(3)()+body',
    'function f(){return\n42}; result=String(f())',
    'let a=2,b=3; result=a + +b - -a',
    'const __proto__=1; result=Object.hasOwn({__proto__}, "__proto__")',
    'function body(){}; result=body.name',
    'function body(){}; result={body}.body.name',
    'const body=()=>1; const alias=body; result=alias.name',
    'const body=class {}; const {name}=body; result=name',
    'let body; body=()=>1; result=body.name',
    'function f({body=()=>1}){return {body}}; result=f({}).body.name',
    'const Widget=class {static {globalThis.result=this.name}}; globalThis.result=Widget.name',
    'const Widget=class {static x=this.name}; globalThis.result=Widget.x',
    'const {Fallback=class {static {globalThis.result=this.name}}}={}; globalThis.result=Fallback.name',
    'let C; C=class {static {globalThis.result=this.name}}; globalThis.result=C.name',
    'const Widget=class Explicit {static {globalThis.result=this.name}}; globalThis.result=Widget.name',
    'const body=7; result=eval("body")',
  ]
  for (const [i, source] of counterexamples.entries()) {
    await test('P1-01 ordinary and production AST / ' + (i + 1), async () => {
      const { compact } = await import('../scripts/compact.mjs')
      const original = {}
      vm.runInNewContext(source, original)
      const packed = compact(source, true)
      for (const code of [compile(source), '(()=>{"use strict";' + packed + '})()']) {
        const context = { result: null }
        vm.runInNewContext(code, context)
        assert.equal(context.result, original.result)
      }
      if (i === 0) assert.ok(packed.includes('/a  b/'))
      if (i === 6) assert.match(packed, /body:\w=1/)
    })
  }

  await test('P1-01 virtual TypeScript through all buildTargets wrappers', async () => {
    const { buildTargets } = await import('../scripts/build.mjs')
    const ts = require('typescript')
    const injected = `
;(() => {
  const out: unknown[] = []
  class A {}
  /a  b/.test("a  b") ? out.push(1) : out.push(2)
  const of = 8
  // @ts-expect-error JS numeric coercion after a function expression
  out.push(of / 2, typeof (function(){} / 2))
  let n = 2
  // @ts-expect-error intentional mixed comparison exercises the HTML comment boundary
  out.push(1 < ! --n)
  const o = {body(){return 12},export:4}
  const obj = {set body(x: number){n=x}}
  obj.body = 9
  const {body=1}={body:3}
  out.push(o.body(), n, body, o.export)
  Reflect.set(globalThis, 'checks', out)
})()
`
    const expected = {}
    vm.runInNewContext(ts.transpileModule(injected, { compilerOptions: { target: ts.ScriptTarget.ESNext } }).outputText, expected)
    assert.deepEqual([...expected.checks], [1, 4, 'number', false, 12, 9, 3, 4])
    const load = fs.readFileSync
    const virtual = new Map([[path.resolve(ROOT, 'src/config.ts'), read('src/config.ts') + injected]])
    try {
      fs.readFileSync = (file, ...args) => {
        const contents = virtual.get(path.resolve(file))
        return contents === undefined ? load(file, ...args) : args[0] ? contents : Buffer.from(contents)
      }
      const outputs = buildTargets()
      for (const [name, source] of outputs) virtual.set(path.resolve(ROOT, name), source)
      for (const file of Object.values(files)) {
        const sb = createSandbox()
        sb.runScript(outputs.get(file))
        assert.deepEqual([...sb.globals.checks], [...expected.checks])
      }
    } finally { fs.readFileSync = load }
  })

  await test('P1-01 valid JS with changed public property fails before first write', async () => {
    const { buildTargets } = await import('../scripts/build.mjs')
    const { verify } = await import('../scripts/gates.mjs')
    const outputs = buildTargets(), save = fs.writeFileSync
    outputs.set(files.panel, outputs.get(files.panel).replace('setup()', 'setop()'))
    let writes = 0
    try {
      fs.writeFileSync = () => { writes++ }
      assert.throws(() => verify(outputs, true), /AST drift/)
      assert.equal(writes, 0)
    } finally { fs.writeFileSync = save }
  })
  await test('P1-01 anonymous class name drift is rejected by AST normalization', async () => {
    const { compact, assertEquivalent } = await import('../scripts/compact.mjs')
    const source = 'const Widget=class {static {result=this.name}}; result=Widget.name'
    const packed = compact(source, true)
    assert.throws(() => assertEquivalent(source, packed.replaceAll('Widget', 'a')), /AST drift/)
  })
  await test('R17 six distinct explicit skips with reason', async () => {
    const lines = []
    await require('./rewrite.test.cjs').runContracts(null, line => lines.push(line))
    assert.equal(new Set(lines).size, 6)
    for (const line of lines) assert.match(line, /^SKIP real BE .*modules not supplied/)
  })
  await test('R18 distribution and documentation parity', () => {
    const version = JSON.parse(read('package.json')).version
    assert.equal(version, '3.0.2')
    assert.equal(JSON.parse(read('package-lock.json')).version, version)
    assert.equal(JSON.parse(read('package-lock.json')).packages[''].version, version)
    assert.ok(read('CHANGELOG.md').includes('## [' + version + ']'))
    for (const kind of ['panel', 'umd']) assert.equal(plugin(createSandbox(), kind).version, version)
    for (const file of ['README.md', 'README_EN.md', REG + '/index.md', 'docs/CODE-REVIEW.md']) {
      const text = read(file)
      for (const part of [version, 'AST', 'multipart', 'SPA', '307', '308', 'Request', 'npm ci', 'npm run test:be',
        'roomEntryAction', 'chat.bilibili.com', 'queue_uuid', 'scene', 'support_ack', 'Unicode']) {
        assert.ok(text.includes(part), file + ' missing ' + part)
      }
      if (file.startsWith('README')) assert.ok(text.includes('Instant'))
    }
  })
  await test('read-only gate rejects in-memory output drift', async () => {
    const { buildTargets } = await import('../scripts/build.mjs')
    const { verify } = await import('../scripts/gates.mjs')
    const outputs = buildTargets()
    const entry = 'bili-live-invisible.user.js'
    outputs.set(entry, outputs.get(entry) + '\n')
    assert.throws(() => verify(outputs, false), /Build drift/)
  })
  for (const expr of [
    'result = [.../a  b/.exec("a  b")][0]',
    'result = ({return: 6}).return / 2',
    'result = ({if: () => 10}).if() / 5',
    'result = 1.25 + 1e-2 + (2).toString()',
    'if (true) {} /a  b/.test("a  b") ? result=1 : result=2',
    '"a  b"',
    'const rewriteStore = 3; result = `v=${rewriteStore}`',
    'const rewriteStore = 7; result = `a  ${`b  ${rewriteStore}`}  c`',
    'const rewriteStore = "x"; result = /rewriteStore  [a-z]/.test("rewriteStore  x")',
    'const rewriteStore = " //  /* "; result = { rewriteStore }.rewriteStore',
  ]) {
    await test('lexical minification / ' + expr.slice(0, 34), () => {
      const code = expr.includes('result') ? expr : 'result = ' + expr
      const before = {}, after = {}
      vm.runInNewContext(code, before)
      vm.runInNewContext(compile(code), after)
      assert.equal(after.result, before.result)
    })
  }
  await test('gates reject size equality, BOM, CR, malformed UTF-8, forbidden term', async () => {
    const { checkFile } = await import('../scripts/gates.mjs')
    for (const data of [Buffer.alloc(20480), Buffer.from([239, 187, 191]),
      Buffer.from('a\r\n'), Buffer.from([255]), Buffer.from(['is', 'anchor'].join('_'))]) {
      assert.throws(() => checkFile('tests/sample.md', data))
    }
    assert.throws(() => checkFile('docs/sample.md', Buffer.from('missing LF')), /final LF/)
    checkFile('docs/sample.md', Buffer.from('a'.repeat(20478) + '\n'))
  })
}

module.exports = { run }
