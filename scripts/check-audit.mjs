#!/usr/bin/env node
/** CI audit gate with explicit allowlist for known transitive-only advisories. */
import { execFileSync } from 'node:child_process'

const ALLOW = new Set([
  'piper-tts-web',
  '@huggingface/transformers',
  'sharp',
  'semver',
  'tar',
])

let report
try {
  report = JSON.parse(execFileSync('npm', ['audit', '--omit=dev', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
} catch (e) {
  const out = String(e.stdout || e.output || '')
  try { report = JSON.parse(out) } catch { console.error('npm audit failed:', e.message); process.exit(2) }
}

const vulns = report.vulnerabilities || {}
const blocked = []
const allowed = []
for (const [name, v] of Object.entries(vulns)) {
  if (!['high', 'critical'].includes(v.severity)) continue
  if (ALLOW.has(name)) allowed.push(`${name}:${v.severity}`)
  else blocked.push(`${name}:${v.severity}`)
}
if (allowed.length) console.log('audit allowlist:', allowed.join(', '))
if (blocked.length) {
  console.error('unexpected high/critical vulnerabilities:', blocked.join(', '))
  process.exit(1)
}
console.log('audit gate OK')
