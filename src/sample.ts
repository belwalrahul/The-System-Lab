import { exclusion, redact, type Imported } from './analyze/files'

const raw = import.meta.glob(['../examples/shop/**/*.{py,txt,yml,md}'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
export function sampleProject(): Imported {
  const files = Object.entries(raw).map(([k, v]) => ({ path: k.replace('../examples/shop/', ''), text: redact(v) })).filter((f) => !exclusion(f.path, f.text.length)).sort((a, b) => a.path.localeCompare(b.path))
  return { name: 'shop', origin: 'sample', files, skipped: [], reload: async () => sampleProject() }
}
/** A real run of the sample against PostgreSQL and Redis. See examples/record.py. */
export const sampleRecording = async () => JSON.stringify((await import('../examples/shop.recording.json')).default)
