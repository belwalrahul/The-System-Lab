import { useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { lab, useLab } from './lab'
import { useView, VIEWS } from './nav'
import './style.css'
import { Icon } from './ui/icons'
import { Seg } from './ui/parts'
import { Architecture, ChaosLab, TrafficArena } from './views/experiment'
import { Challenges, IncidentReplay, Reports } from './views/investigate'
import { LiveTopology, RequestExplorer } from './views/observe'

const PAGES = { topology: LiveTopology, requests: RequestExplorer, chaos: ChaosLab, traffic: TrafficArena, build: Architecture, replay: IncidentReplay, reports: Reports, challenges: Challenges }

function App() {
  const l = useLab()
  const view = useView()
  const Page = PAGES[view]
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
        <nav ref={nav} aria-label="Views">
          {VIEWS.map((v, i) => <div key={v.id}>{VIEWS[i - 1]?.group !== v.group && <span className="grp">{v.group}</span>}<a href={`#${v.id}`} aria-current={v.id === view ? 'page' : undefined}><Icon name={v.id} />{v.name}</a></div>)}
        </nav>
        <div className="sim">
          <button type="button" className="ghost" onClick={() => l.setPlaying(!l.playing)}><Icon name={l.playing ? 'pause' : 'play'} size={16} />{l.playing ? 'Pause live system' : 'Resume live system'}</button>
          <Seg label="Live speed" value={l.speed} options={[0.5, 1, 2, 5].map((v) => ({ v, l: `${v}×` }))} onChange={(s) => l.setSpeed(s)} />
          <p>Simulated in your browser. <a href="#build">See the assumptions</a></p>
        </div>
      </div>
      <main key={view}><Page /></main>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
