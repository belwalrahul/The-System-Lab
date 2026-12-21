type Downloads = { save(f: { filename: string; data: Blob }): Promise<unknown> }
/** claude.ai pages need its download capability. Everywhere else a normal link works. */
export async function saveFile(filename: string, text: string) {
  const data = new Blob([text], { type: filename.endsWith('.json') ? 'application/json' : 'text/plain' })
  const host = (window as { claude?: { use?(n: string): Promise<Downloads | null> } }).claude
  if (host?.use) {
    const d = await host.use('downloads')
    if (!d) throw new Error('unavailable')
    return void (await d.save({ filename, data }))
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(data)
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
