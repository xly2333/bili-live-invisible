'use strict'

// The historical upstream distribution is read in memory, never installed.
// Only allow the reviewed webpack factories to enter the isolated contract.
const { createHash } = require('node:crypto')
const ts = require('typescript')
const { main } = require('./rewrite.test.cjs')

const commit = '7743e28298460ec037ccb3094125fcfbdf5e0d9b'
const digest = '1369cb340236af47ab3f4325bfbec495fcea4aed1b7d8754cc6f97f82b6d8013'
const ids = [320, 2238, 3525, 4290, 4573, 5678, 6163, 6826, 7104, 7464, 8265, 8920]

async function extract() {
  const url = 'https://raw.githubusercontent.com/the1812/Bilibili-Evolved/' + commit + '/dist/bilibili-evolved.user.js'
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw Error('BE download returned HTTP ' + response.status)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw Error('Unexpected BE distribution')
  const source = ts.createSourceFile('be.js', bytes.toString(), ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  const modules = {}
  function visit(node) {
    if (ts.isObjectLiteralExpression(node) && node.properties.some(p => p.name?.text === '2238')) {
      for (const p of node.properties) {
        if (ts.isPropertyAssignment(p) && ids.includes(Number(p.name.text)) &&
            (ts.isArrowFunction(p.initializer) || ts.isFunctionExpression(p.initializer))) {
          modules[p.name.text] = p.initializer.getText(source)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (!ids.every(id => modules[id])) throw Error('Incomplete BE modules')
  console.log('BE 2.12.0 verified, 12 factories', ids.join(' '))
  await main(modules)
}

extract().catch(error => {
  console.error('BE 2.12.0 contract failed', error.message.slice(0, 150))
  process.exitCode = 1
})
