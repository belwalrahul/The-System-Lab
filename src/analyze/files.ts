import { unzip } from 'fflate'

export interface SourceFile { path: string; text: string }
export interface Skipped { path: string; why: string }
export interface Imported {
  name: string
  origin: 'folder' | 'archive' | 'github' | 'sample'
  files: SourceFile[]
  skipped: Skipped[]
  /** Set when the same source can be read again without asking. */
  reload?: () => Promise<Imported>
  /** The folder it came from, when the browser gave one. */
  handle?: unknown
  url?: string
}
export interface Progress { stage: string; done: number; total: number }
export type OnProgress = (p: Progress) => void

const DIRS: Record<string, string> = {
  node_modules: 'dependency folder', 'site-packages': 'dependency folder', venv: 'virtual environment', '.venv': 'virtual environment', env: 'virtual environment', virtualenv: 'virtual environment',
  __pycache__: 'cache', '.mypy_cache': 'cache', '.pytest_cache': 'cache', '.ruff_cache': 'cache', '.tox': 'cache', '.nox': 'cache', '.git': 'Git internals', '.hg': 'version control',
  dist: 'generated output', build: 'generated output', htmlcov: 'generated output', staticfiles: 'generated output', '.next': 'generated output', '.idea': 'editor files', '.vscode': 'editor files',
}
const CONFIG = /(^|\/)(requirements[^/]*\.(txt|in)|requirements\/[^/]+\.txt|pyproject\.toml|Pipfile|setup\.cfg|(docker-)?compose[^/]*\.ya?ml|Dockerfile[^/]*|Procfile|nginx[^/]*\.conf|README\.md)$/i
const SECRET = /(^|\/)(\.env[^/]*|[^/]*\.(pem|key|p12|pfx|crt)|id_(rsa|ed25519|ecdsa)[^/]*|credentials[^/]*|secrets?\.(json|ya?ml|toml|ini)|\.netrc|\.pgpass)$/i
const MAX_FILE = 600_000
const MAX_FILES = 6000

/** Why a file is left out, or null when it should be read. */
export function exclusion(path: string, size: number): string | null {
  for (const p of path.split('/').slice(0, -1)) if (DIRS[p] || p.endsWith('.egg-info')) return DIRS[p] ?? 'generated output'
    else if (p.startsWith('.') && p !== '.') return 'tool settings'
  if (SECRET.test(path)) return 'may hold secrets'
  if (!path.endsWith('.py') && !CONFIG.test(path)) return 'not a file type this reads'
  if (size > MAX_FILE) return 'larger than 600 KB'
  return null
}

export const HIDDEN = '[hidden]'
/** Blanks values that look like credentials. Runs before anything is stored, shown or analysed. */
export function redact(text: string): string {
  return text
    .replace(/((?:\w*(?:SECRET|PASSWORD|PASSWD|TOKEN|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CREDENTIAL)\w*)["']?\]?\s*(?::\s*str\s*)?[:=]\s*)(["'])([^"'\n]{3,})\2/gi, (_, a: string, q: string) => `${a}${q}${HIDDEN}${q}`)
    .replace(/((?:\w*(?:SECRET|PASSWORD|PASSWD|TOKEN|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY)\w*)["']\s*,\s*(?:default\s*=\s*)?)(["'])([^"'\n]{3,})\2/gi, (_, a: string, q: string) => `${a}${q}${HIDDEN}${q}`)
    .replace(/^(\s*-?\s*\w*(?:SECRET|PASSWORD|TOKEN|API_?KEY)\w*\s*[:=]\s*)(?!["'\s])([^\s#(),]{3,})\s*$/gim, `$1${HIDDEN}`)
    .replace(/(\b[a-z][a-z0-9+]*:\/\/[^\s:/@"']*:)([^\s@"'{}$]+)(@)/gi, `$1${HIDDEN}$3`)
    .replace(/\b(AKIA[0-9A-Z]{16}|gh[pousr]_\w{20,}|sk-[\w-]{20,}|xox[abp]-[\w-]{10,})\b/g, HIDDEN)
}

const pause = () => new Promise((r) => setTimeout(r))

class Collector {
  files: SourceFile[] = []
  skipped: Skipped[] = []
  constructor(private signal: AbortSignal) {}
  accept(path: string, size: number) {
    this.signal.throwIfAborted()
    const why = this.files.length >= MAX_FILES ? `over the ${MAX_FILES}-file limit` : exclusion(path, size)
    if (why) { if (this.skipped.length < 20000) this.skipped.push({ path, why }); return false }
    return true
  }
  add(path: string, text: string) { this.files.push({ path, text: redact(text.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '')) }) }
}

/** A single wrapping folder is common in archives and folder pickers. It says nothing, so drop it. */
function unwrap(c: Collector): string | undefined {
  const all = [...c.files, ...c.skipped]
  const first = all[0]?.path.split('/')[0]
  if (!first || !all.every((f) => f.path.startsWith(first + '/'))) return
  for (const f of all) f.path = f.path.slice(first.length + 1)
  return first
}
function done(c: Collector, name: string, origin: Imported['origin']): Imported {
  const root = unwrap(c)
  c.files.sort((a, b) => a.path.localeCompare(b.path))
  if (!c.files.some((f) => f.path.endsWith('.py'))) throw new Error('No Python files were found. This works with Django, DRF, Flask and FastAPI projects.')
  return { name: root || name, origin, files: c.files, skipped: c.skipped }
}

export async function fromFileList(list: File[], on: OnProgress, signal: AbortSignal): Promise<Imported> {
  const c = new Collector(signal)
  for (let i = 0; i < list.length; i++) {
    const f = list[i]
    const path = f.webkitRelativePath || f.name
    if (c.accept(path, f.size)) {
      try { c.add(path, await f.text()) } catch { c.skipped.push({ path, why: 'could not be read' }) }
    }
    if (i % 50 === 0) { on({ stage: 'Reading files', done: i, total: list.length }); await pause() }
  }
  return done(c, 'project', 'folder')
}

type DirHandle = { name: string; entries(): AsyncIterable<[string, { kind: string; name: string; getFile(): Promise<File> } & DirHandle]> }
export const canPickFolder = () => 'showDirectoryPicker' in window && window.self === window.top
/** Read-only access. Excluded folders are never opened, so a large node_modules costs nothing. */
export async function fromHandle(dir: DirHandle, on: OnProgress, signal: AbortSignal): Promise<Imported> {
  const c = new Collector(signal)
  let n = 0
  const walk = async (d: DirHandle, prefix: string): Promise<void> => {
    for await (const [name, h] of d.entries()) {
      const path = prefix + name
      if (h.kind === 'directory') {
        const why = exclusion(`${path}/x.py`, 0)
        if (why) c.skipped.push({ path: `${path}/`, why })
        else await walk(h, `${path}/`)
      } else {
        try { const f = await h.getFile(); if (c.accept(path, f.size)) c.add(path, await f.text()) } catch (e) { signal.throwIfAborted(); c.skipped.push({ path, why: e instanceof Error ? 'could not be read' : 'unknown' }) }
        if (++n % 40 === 0) { on({ stage: 'Reading files', done: n, total: 0 }); await pause() }
      }
    }
  }
  await walk(dir, '')
  return { ...done(c, dir.name, 'folder'), name: dir.name, handle: dir, reload: () => fromHandle(dir, () => {}, new AbortController().signal) }
}

export async function fromZip(file: Blob, name: string, on: OnProgress, signal: AbortSignal, origin: Imported['origin'] = 'archive'): Promise<Imported> {
  if (file.size > 150_000_000) throw new Error('This archive is larger than 150 MB. Remove dependencies and media, then try again.')
  on({ stage: 'Opening the archive', done: 0, total: 0 })
  const c = new Collector(signal)
  const data = new Uint8Array(await file.arrayBuffer())
  const out = await new Promise<Record<string, Uint8Array>>((ok, bad) => unzip(data, {
    // Checked against the declared size before anything is unpacked, which also defuses zip bombs.
    filter: (f) => !f.name.endsWith('/') && c.accept(f.name, f.originalSize),
  }, (e, r) => (e ? bad(new Error('This file could not be opened as a .zip archive.')) : ok(r))))
  signal.throwIfAborted()
  const dec = new TextDecoder()
  for (const [path, bytes] of Object.entries(out)) c.add(path, dec.decode(bytes))
  return done(c, name.replace(/\.zip$/i, ''), origin)
}

export function parseGithub(url: string): { owner: string; repo: string; ref?: string } | null {
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([^?#]+?))?\/?(?:[?#].*)?$/.exec(url.trim()) ?? /^([\w.-]+)\/([\w.-]+)$/.exec(url.trim())
  return m ? { owner: m[1], repo: m[2], ref: m[3] } : null
}
export async function fromGithub(url: string, on: OnProgress, signal: AbortSignal): Promise<Imported> {
  const g = parseGithub(url)
  if (!g) throw new Error('Enter a GitHub address such as github.com/owner/repository.')
  const get = async (u: string) => {
    let r: Response
    try { r = await fetch(u, { signal }) } catch (e) { signal.throwIfAborted(); throw new Error('GitHub could not be reached from this page. Download the repository as a .zip and open that instead.', { cause: e }) }
    if (r.status === 404) throw new Error('GitHub has no public repository or branch at this address. For a private one, open a local folder or a .zip.')
    if (r.status === 403 || r.status === 429) throw new Error('GitHub is limiting requests from your network. Wait an hour, or open the project as a .zip.')
    if (!r.ok) throw new Error(`GitHub answered with an error (${r.status}).`)
    return r
  }
  on({ stage: 'Asking GitHub for the file list', done: 0, total: 0 })
  const api = `https://api.github.com/repos/${g.owner}/${g.repo}`
  const ref = g.ref ?? ((await (await get(api)).json()) as { default_branch: string }).default_branch
  const tree = (await (await get(`${api}/git/trees/${encodeURIComponent(ref)}?recursive=1`)).json()) as { sha: string; truncated: boolean; tree: { path: string; type: string; size?: number }[] }
  const c = new Collector(signal)
  const want = tree.tree.filter((f) => f.type === 'blob' && c.accept(f.path, f.size ?? 0))
  if (want.length > 1500) throw new Error(`This repository has ${want.length} files to read, which is too many to fetch one by one. Download it as a .zip and open that.`)
  let n = 0
  const work = async () => {
    for (let f = want.shift(); f; f = want.shift()) {
      const total = n + want.length + 1
      const r = await get(`https://raw.githubusercontent.com/${g.owner}/${g.repo}/${tree.sha}/${f.path.split('/').map(encodeURIComponent).join('/')}`)
      c.add(f.path, await r.text())
      on({ stage: 'Reading files', done: ++n, total })
    }
  }
  await Promise.all(Array.from({ length: 8 }, work))
  if (tree.truncated) c.skipped.push({ path: '(more files)', why: 'GitHub shortened the file list' })
  return { ...done(c, g.repo, 'github'), name: g.repo, url: `https://github.com/${g.owner}/${g.repo}`, reload: () => fromGithub(url, () => {}, new AbortController().signal) }
}
