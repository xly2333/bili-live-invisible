import { createRequire } from 'node:module'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const filename = 'bundle.js'

// TypeScript emits explicit semicolons before any layout is discarded. Flatten
// only the named relative imports and declaration exports of the fixed bundle.
export function javascript(input, bundle = false) {
  const ts = require('typescript')
  const result = ts.transpileModule(input, {
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
      removeComments: true, newLine: ts.NewLineKind.LineFeed,
    },
  })
  if (result.diagnostics.length) throw Error(result.diagnostics[0].messageText)
  const code = result.outputText
  if (!bundle) return code
  const file = parse(code)
  return file.statements.map(statement => {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause
      if (!clause || clause.name || !ts.isNamedImports(clause.namedBindings) ||
          clause.namedBindings.elements.some(e => e.propertyName) ||
          !/^\.\/\w+$/.test(statement.moduleSpecifier.text)) throw Error('Unsupported bundle import')
      return ''
    }
    if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier &&
        statement.exportClause?.elements?.length === 0) return ''
    if (ts.isExportAssignment(statement) || ts.isExportDeclaration(statement) ||
        statement.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) {
      throw Error('Unsupported bundle export')
    }
    const marker = statement.modifiers?.find(m => m.kind === ts.SyntaxKind.ExportKeyword)
    return marker ? code.slice(marker.end, statement.end) : statement.getText(file)
  }).join('\n')
}

function parse(code) {
  const ts = require('typescript')
  const file = ts.createSourceFile(filename, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  if (file.parseDiagnostics.length) throw Error(file.parseDiagnostics[0].messageText)
  return file
}

function shorthand(ts, id) {
  const p = id.parent
  // An explicit __proto__ key has special object-literal semantics.
  return id.text !== '__proto__' && p.name === id && (ts.isShorthandPropertyAssignment(p) ||
    (ts.isBindingElement(p) && !p.propertyName && !p.dotDotDotToken && ts.isObjectBindingPattern(p.parent)))
}

// Anonymous functions and classes inherit the name of their binding. Once a
// value escapes through an alias, object or callback, a later read of .name
// need not refer to the original binding at all.
function infersName(ts, expression) {
  if (!expression) return false
  const value = ts.skipParentheses(expression)
  return ts.isArrowFunction(value) ||
    ((ts.isFunctionExpression(value) || ts.isClassExpression(value)) && !value.name)
}

function anonymousClass(ts, expression) {
  const value = expression && ts.skipParentheses(expression)
  return !!value && ts.isClassExpression(value) && !value.name
}

// Resolve declarations and use sites separately. Each occurrence belongs to a
// symbol, never to a spelling. Keep public names, labels and globals verbatim.
function analyze(source) {
  const ts = require('typescript')
  const file = parse(source)
  const options = { allowJs: true, noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.Latest }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = name => name === filename ? file : undefined
  const checker = ts.createProgram([filename], options, host).getTypeChecker()
  const bindings = new Map(), occurrences = new Map(), reserved = new Set()
  const scopes = new Map()
  let dynamic = false
  function collect(node, scope) {
    if (ts.isWithStatement(node) || (ts.isIdentifier(node) && node.text === 'eval')) dynamic = true
    if (ts.isFunctionLike(node)) {
      scopes.set(node, scope)
      scope = node
    }
    if (ts.isIdentifier(node)) {
      const parent = node.parent
      const property = parent.name === node && (ts.isPropertyAccessExpression(parent) ||
        ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) ||
        ts.isGetAccessorDeclaration(parent) || ts.isSetAccessorDeclaration(parent))
      const symbol = property ? undefined : ts.isShorthandPropertyAssignment(parent) && parent.name === node
        ? checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(node)
      const local = symbol?.declarations?.length && symbol.declarations.every(decl =>
        ts.isVariableDeclaration(decl) || ts.isParameter(decl) || ts.isBindingElement(decl) ||
        ts.isFunctionDeclaration(decl) || ts.isFunctionExpression(decl))
      if (!local) reserved.add(node.text)
      else {
        const declared = parent.name === node && symbol.declarations.includes(parent)
        if (declared && ts.isFunctionDeclaration(parent)) scope = scopes.get(scope)
        if (!bindings.has(symbol)) bindings.set(symbol, { uses: [], blocked: new Set() })
        const binding = bindings.get(symbol)
        if (declared) {
          binding.scope = scope
          binding.named ||= ts.isFunctionLike(parent) || infersName(ts, parent.initializer)
          binding.className ||= anonymousClass(ts, parent.initializer)
        } else {
          if (!ts.isCallExpression(parent) || parent.expression !== node) binding.escapes = true
          if (ts.isBinaryExpression(parent) && parent.left === node) binding.named ||= infersName(ts, parent.right)
          if (ts.isBinaryExpression(parent) && parent.left === node) binding.className ||= anonymousClass(ts, parent.right)
          if (ts.isShorthandPropertyAssignment(parent)) {
            binding.named ||= infersName(ts, parent.objectAssignmentInitializer)
          }
        }
        if (node.text === '__proto__') binding.fixed = true
        binding.uses.push([node, scope])
        occurrences.set(node, binding)
      }
    }
    ts.forEachChild(node, child => collect(child, scope))
  }
  collect(file, file)
  const locals = [...bindings.values()]
  for (const [index, binding] of locals.entries()) {
    if (!binding.scope) throw Error('Unresolved local binding ' + binding.uses[0][0].getText())
    if (binding.className || binding.named && binding.escapes) binding.fixed = true
    if (binding.fixed) reserved.add(binding.uses[0][0].text)
    binding.id = index
    for (const [, use] of binding.uses) {
      for (let scope = use; ; scope = scopes.get(scope)) {
        if (!scope) throw Error('Invalid scope')
        if (!scope.bundleBindings) scope.bundleBindings = new Set()
        scope.bundleBindings.add(binding)
        if (scope === binding.scope) break
      }
    }
  }
  return { file, locals, occurrences, reserved, dynamic }
}

function aliases({ locals, reserved, dynamic }) {
  if (dynamic) return
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ$_'
  locals.sort((a, b) => b.uses.length - a.uses.length)
  for (const binding of locals) {
    if (binding.fixed) continue
    let i = 0, name
    do {
      name = alphabet[i % alphabet.length] + (Math.floor(i / alphabet.length) || '')
      i++
    } while (reserved.has(name) || binding.blocked.has(name))
    binding.name = name
    // A nested declaration must not capture any reference to an outer local.
    for (const other of binding.scope.bundleBindings) other.blocked.add(name)
    for (const [, use] of binding.uses) {
      for (let node = use; node !== binding.scope; node = node.parent) {
        if (node.bundleBindings instanceof Set) for (const other of node.bundleBindings) other.blocked.add(name)
      }
    }
  }
}

function walk(node, visit, enter, exit) {
  const children = node.getChildren()
  if (!children.length) {
    if (node.end > node.getStart()) visit(node)
    return
  }
  enter?.(node)
  for (const child of children) walk(child, visit, enter, exit)
  exit?.()
}

// Compare the entire script, including wrappers, token spelling and nesting.
// Expand public shorthand independently on each side before binding by order.
export function normalizedAst(code) {
  const ts = require('typescript')
  let expanded = '', pos = 0
  walk(parse(code), node => {
    if (ts.isIdentifier(node) && shorthand(ts, node)) {
      expanded += code.slice(pos, node.getStart()) + node.getText() + ':'
      pos = node.getStart()
    }
  })
  const { file, occurrences, dynamic } = analyze(expanded + code.slice(pos))
  const shape = []
  walk(file, node => {
    if (node.kind === ts.SyntaxKind.SemicolonToken) return
    const binding = occurrences.get(node)
    shape.push(node.kind, binding && !dynamic && !binding.fixed && !binding.className ? binding.id : node.getText())
  }, node => shape.push(node.kind, '('), () => shape.push(')'))
  return JSON.stringify(shape)
}

export function assertEquivalent(source, code, name = 'bundle') {
  const expected = normalizedAst(source), actual = normalizedAst(code)
  if (expected !== actual) {
    const left = JSON.parse(expected), right = JSON.parse(actual)
    const at = left.findIndex((item, i) => item !== right[i])
    throw Error('AST drift ' + name + ' at ' + (at < 0 ? left.length : at))
  }
}

// Token boundaries come from the parser. Keep separators where removing
// trivia could form a word, a numeric literal, a comment or a longer operator.
function separate(a, b) {
  const end = a.at(-1), start = b[0]
  if (!end) return false
  const word = /[\w$\u0080-\uffff]/
  if (word.test(end) && (word.test(start) || start === '\\')) return true
  if (end === '/' && (word.test(start) || start === '/' || start === '*')) return true
  if (/\d/.test(end) && start === '.') return true
  if (a === '<' && start === '!' || a === '--' && start === '>') return true
  return ['++', '--', '=>', '!=', '==', '>=', '<=', '<<', '>>', '**', '&&', '||', '??', '?.',
    '+=', '-=', '*=', '/=', '%=', '^=', '|=', '&='].includes(end + start)
}

export function compact(input, bundle = false) {
  const ts = require('typescript')
  const source = javascript(input, bundle)
  const info = analyze(source)
  if (bundle) aliases(info)
  let output = '', previous = ''
  walk(info.file, node => {
    const name = info.occurrences.get(node)?.name
    const raw = node.getText()
    const text = name && name !== raw ? (shorthand(ts, node) ? raw + ':' : '') + name : raw
    if (separate(previous, text)) output += ' '
    output += text
    previous = text
  })
  // A statement terminator immediately before a block close is supplied by
  // automatic semicolon insertion. Removing it saves room in the fixed-size
  // distribution bundles without touching `for` separators or expression
  // boundaries.
  output = output.replace(/;(?=})/g, '')
  new vm.Script('(()=>{' + output + '})()')
  assertEquivalent(source, output)
  return output
}
