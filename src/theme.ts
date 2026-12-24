/** Dark is the original look; light is Sage. Each only sets the colour variables at the top of style.css. */
export type Theme = 'midnight' | 'sage'
const KEY = 'system-lab.theme'

/** The theme the person picked, or else the one their computer asks for. */
export function currentTheme(): Theme {
  try { const t = localStorage.getItem(KEY); if (t === 'midnight' || t === 'sage') return t } catch { /* storage can be blocked */ }
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches ? 'sage' : 'midnight'
}
export function setTheme(t: Theme) {
  document.documentElement.dataset.theme = t
  try { localStorage.setItem(KEY, t) } catch { /* storage can be blocked */ }
}
