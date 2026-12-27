import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { bundles } from './bundles.mjs'
import { assertEquivalent } from './compact.mjs'
import vm from 'node:vm'

export const ROOT = fileURLToPath(new URL('../', import.meta.url))
export const REG = 'bilibili-evolved-plugin/registry/lib/components/live/bili-live-invisible'
const requireTool = createRequire(import.meta.url)
const banned = [
  ['access', 'key'].join('_'),
  ['is', 'anchor'].join('_'),
  ['273', '022'].join(''),
  ['daxue', 'soutijiang'].join(''),
  ['not', 'mock', 'enter', 'effect'].join('_'),
]

export function checkFile(rel, buf) {
  if (buf.length >= 20480) throw Error('Size limit ' + rel)
  const code = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf)
  if (code.startsWith('\uFEFF') || code.includes('\r')) throw Error('BOM or CR in ' + rel)
  if (!code.endsWith('\n')) throw Error('Missing final LF in ' + rel)
  if (banned.some(word => code.includes(word))) throw Error('Banned term in ' + rel)
  if (/\.(?:c?js)$/.test(rel)) new vm.Script(code, { filename: rel })
  if (rel.endsWith('.mjs')) execFileSync(process.execPath, ['--check', rel], { cwd: ROOT })
}

export function preflight() {
  try {
    requireTool.resolve('typescript/bin/tsc')
    const ts = requireTool('typescript')
    if (ts.version !== '5.9.3') throw Error()
  } catch {
    throw Error('Missing or incompatible typescript 5.9.3. Run npm ci first.')
  }
  try {
    execFileSync('git', ['--version'], { cwd: ROOT })
  } catch {
    throw Error('Git must be available on PATH.')
  }
}

function typecheck(outputs, dir) {
  const ts = requireTool('typescript')
  const virtual = new Map(Array.from(outputs, ([rel, code]) => [path.resolve(ROOT, rel), code]))
  const options = {
    strict: true, noEmit: true, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  }
  const host = ts.createCompilerHost(options)
  const read = host.readFile, exists = host.fileExists
  host.readFile = file => virtual.get(path.resolve(file)) ?? read(file)
  host.fileExists = file => virtual.has(path.resolve(file)) || exists(file)
  const paths = dir === REG ? [...outputs.keys()].filter(file => file.endsWith('.ts'))
    : fs.readdirSync(path.join(ROOT, dir)).filter(f => f.endsWith('.ts')).map(f => dir + '/' + f)
  if (dir === REG) paths.push('scripts/be-host.d.ts')
  const program = ts.createProgram(paths.map(file => path.join(ROOT, file)), options, host)
  const errors = ts.getPreEmitDiagnostics(program)
  if (errors.length) throw Error(ts.formatDiagnostics(errors, host))
  console.log('tsc --noEmit --strict', dir, 'OK')
}

function publish(outputs) {
  const backups = new Map()
  try {
    for (const [rel, code] of outputs) {
      const full = path.join(ROOT, rel)
      const previous = fs.existsSync(full) ? fs.readFileSync(full) : null
      if (previous?.equals(Buffer.from(code))) continue
      backups.set(full, previous)
      fs.writeFileSync(full, code)
      if (!fs.readFileSync(full).equals(Buffer.from(code))) throw Error('Write failed ' + rel)
    }
  } catch (error) {
    const failures = [error]
    for (const [file, bytes] of backups) {
      try {
        if (bytes) fs.writeFileSync(file, bytes)
        else fs.rmSync(file, { force: true })
      } catch (restore) { failures.push(restore) }
    }
    throw new AggregateError(failures, 'Output update failed')
  }
}

export function verify(outputs, write) {
  preflight()
  const list = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: ROOT, encoding: 'utf8' })
  const files = new Set([...list.split('\0').filter(Boolean), ...outputs.keys()])
  for (const rel of files) {
    if (rel.startsWith(REG + '/') && rel.endsWith('.ts') && !outputs.has(rel)) {
      throw Error('Stale module ' + rel)
    }
    const code = outputs.get(rel)
    const file = path.join(ROOT, rel)
    const buf = code === undefined ? fs.readFileSync(file) : Buffer.from(code)
    checkFile(rel, buf)
    if (code !== undefined && !write && !fs.readFileSync(file).equals(buf)) throw Error('Build drift ' + rel)
  }
  const sources = bundles(rel => fs.readFileSync(path.join(ROOT, rel), 'utf8'))
  for (const [rel, source] of sources) assertEquivalent(source, outputs.get(rel), rel)
  console.log('AST equivalent', sources.size, '/', sources.size)
  typecheck(outputs, 'src')
  typecheck(outputs, REG)
  if (write) publish(outputs)
  for (const [rel, code] of outputs) {
    const size = Buffer.byteLength(code)
    console.log(rel, size, 'B, remaining', 20479 - size)
  }
  console.log(files.size, 'files OK,', outputs.size, 'outputs byte-identical')
}
