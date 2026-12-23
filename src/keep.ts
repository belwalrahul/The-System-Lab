import type { Imported } from './analyze/files'
import type { RuntimeData } from './analyze/runtime'

/** The open project, kept in this browser's own storage so a reload does not lose it. Nothing leaves the computer. */
export interface Kept {
  src: Omit<Imported, 'reload'>
  /** A folder picked with the folder picker can be read again after a reload, once the browser allows it. */
  handle?: unknown
  runtime: RuntimeData | null
  mode: 'recorded' | 'live' | null
  base: string | null
}

const DB = 'system-lab'
const open = () => new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open(DB, 1)
  r.onupgradeneeded = () => r.result.createObjectStore('kept')
  r.onsuccess = () => ok(r.result)
  r.onerror = () => no(r.error)
})
const run = async <T,>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>) => {
  const db = await open()
  try {
    return await new Promise<T>((ok, no) => { const q = f(db.transaction('kept', mode).objectStore('kept')); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error) })
  } finally { db.close() }
}

export async function keep(k: Kept) {
  try { await run('readwrite', (s) => s.put(k, 'current')) } catch {
    // A handle can refuse to be stored in some browsers; keep the rest.
    try { await run('readwrite', (s) => s.put({ ...k, handle: undefined }, 'current')) } catch { /* storage can be full or blocked */ }
  }
}
export async function kept(): Promise<Kept | null> { try { return (await run<Kept | undefined>('readonly', (s) => s.get('current'))) ?? null } catch { return null } }
export async function forget() { try { await run('readwrite', (s) => s.delete('current')) } catch { /* nothing kept */ } }
