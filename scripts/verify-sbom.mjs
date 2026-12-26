#!/usr/bin/env node
/** P001: validate that the workspace produces a reproducible CycloneDX SBOM. */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

function fail(message) {
  console.error(`sbom verify failed: ${message}`)
  process.exit(1)
}

let raw = ''
try {
  raw = execFileSync('npm', ['sbom', '--sbom-format', 'cyclonedx', '--sbom-type', 'application', '--json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
} catch (e) {
  fail(String(e.stderr || e.message || 'npm sbom failed'))
}

let sbom
try {
  sbom = JSON.parse(raw)
} catch {
  fail('npm sbom output is not valid JSON')
}

if (sbom.bomFormat !== 'CycloneDX') fail(`unexpected bomFormat: ${String(sbom.bomFormat)}`)
if (!String(sbom.specVersion || '').match(/^1\.[0-9]+$/)) fail('missing CycloneDX specVersion')
const root = sbom.metadata?.component || {}
if (root.name !== 'sixth-cup') fail(`unexpected root component name: ${String(root.name)}`)
if (root.version !== '0.1.0') fail(`unexpected root component version: ${String(root.version)}`)
if (!String(root.purl || '').includes('sixth-cup@0.1.0')) fail(`invalid/root PURL: ${String(root.purl)}`)
if (!Array.isArray(sbom.components) || sbom.components.length === 0) fail('SBOM has no components')
if (typeof sbom.metadata?.timestamp !== 'string' || !sbom.metadata.timestamp) fail('missing metadata.timestamp')
if (!sbom.metadata?.tools) fail('missing metadata.tools')

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
if (pkg.version !== '0.1.0') fail('root package.json version changed')

console.log(JSON.stringify({
  ok: true,
  bomFormat: sbom.bomFormat,
  specVersion: sbom.specVersion,
  root: { name: root.name, version: root.version, purl: root.purl, bomRef: root['bom-ref'] },
  components: sbom.components.length,
}, null, 2))
