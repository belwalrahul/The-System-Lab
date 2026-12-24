import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { lab, useLab } from './lab'
import { isProject, useView, VIEWS } from './nav'
import { store, useProject } from './projectStore'
import { currentTheme, setTheme, type Theme } from './theme'
import './style.css'
import { Icon } from './ui/icons'
import { Seg } from './ui/parts'
import { Architecture, ChaosLab, TrafficArena } from './views/experiment'
import { Challenges, IncidentReplay, Reports } from './views/investigate'
import { LiveTopology, RequestExplorer } from './views/observe'

// Project analysis brings a Python parser with it, so it loads only when it is opened.
const part = <K extends keyof typeof import('./views/project')>(k: K) => lazy(() => import('./views/project').then((m) => ({ default: m[k] })))
const PAGES = { topology: LiveTopology, requests: RequestExplorer, chaos: ChaosLab, traffic: TrafficArena, build: Architecture, replay: IncidentReplay, reports: Reports, challenges: Challenges,
  project: part('ProjectHome'), map: part('ArchitectureMap'), code: part('CodeExplorer'), api: part('ApiMap'), deps: part('Dependencies'), findings: part('Findings'), runtime: part('Runtime'), trials: part('Trials'), share: part('Share'),
}

// The project open before a reload comes back by itself.
void store.restore()

function ThemePick() {
  const [t, set] = useState<Theme>(currentTheme)
  return <div className="theme"><Seg label="Colour theme" value={t} options={[{ v: 'midnight' as Theme, l: 'Dark' }, { v: 'sage' as Theme, l: 'Light' }]} onChange={(v) => { setTheme(v); set(v) }} /></div>
}

function App() {
  const l = useLab()
  const view = useView()
  const Page = PAGES[view]
  const mode = isProject(view)
  const pr = useProject()
  const views = VIEWS.filter((v) => isProject(v.id) === mode)
  const nav = useRef<HTMLElement>(null)
  useEffect(() => {
    let raf = 0
    let last = performance.now()
    const tick = (t: number) => {
      // A hidden tab stops drawing, so cap the step instead of racing to catch up.
      lab.frame(Math.min(100, t - last), t)
      last = t
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])
  useEffect(() => {
    const el = nav.current?.querySelector<HTMLElement>('[aria-current]')
    if (el && nav.current) nav.current.scrollLeft = el.offsetLeft - 60
  }, [view])
  return (
    <div className="app">
      <div className="rail">
        <a className="brand" href="#topology"><svg viewBox="0 0 32 32" width="30" aria-hidden="true"><path d="M8 16h6l8-7M14 16l8 7" fill="none" stroke="var(--cyan)" strokeWidth="2.4" strokeLinecap="round" /><circle cx="8" cy="16" r="3.4" fill="var(--cyan)" /><circle cx="23" cy="9" r="3.4" fill="var(--green)" /><circle cx="23" cy="23" r="3.4" fill="var(--red)" /></svg>The System Lab</a>
        <div className="modes" role="group" aria-label="Mode"><a href="#topology" aria-current={!mode ? 'true' : undefined}>Sandbox</a><a href="#project" aria-current={mode ? 'true' : undefined}>Your project</a></div>
        <nav ref={nav} aria-label="Views">
          {views.map((v, i) => <div key={v.id}>{views[i - 1]?.group !== v.group && <span className="grp">{v.group}</span>}<a href={`#${v.id}`} aria-current={v.id === view ? 'page' : undefined}><Icon name={v.id === 'api' ? 'apimap' : v.id} />{v.name}</a></div>)}
        </nav>
        {mode ? <div className="sim what"><p><b>{pr.project ? pr.project.name : 'No project open'}</b>{pr.project ? <>Static analysis{pr.mode ? ` and ${pr.mode === 'live' ? 'live' : 'recorded'} runtime data` : ''}</> : 'Your code stays in this browser.'}</p></div> : <div className="sim">
          <button type="button" className="ghost" onClick={() => l.setPlaying(!l.playing)}><Icon name={l.playing ? 'pause' : 'play'} size={16} />{l.playing ? 'Pause live system' : 'Resume live system'}</button>
          <Seg label="Live speed" value={l.speed} options={[0.5, 1, 2, 5].map((v) => ({ v, l: `${v}×` }))} onChange={(s) => l.setSpeed(s)} />
          <p>Simulated in your browser. <a href="#build">See the assumptions</a></p>
        </div>}
        <ThemePick />
      </div>
      <main key={view}><Suspense fallback={<p className="quiet">Loading the project tools…</p>}><Page /></Suspense></main>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
