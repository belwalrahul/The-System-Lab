const P: Record<string, string> = {
  client: 'M3 5h18v11H3zM8 20h8M12 16v4',
  lb: 'M5 12h5M10 12l8-6M10 12l8 6M10 12h8',
  api: 'M4 5h16v5H4zM4 14h16v5H4zM8 7.5h.01M8 16.5h.01',
  cache: 'M12 3l9 4.5-9 4.5-9-4.5zM3 12l9 4.5 9-4.5M3 16.500l9 4.500 9-4.500',
  db: 'M4 6c0-4 16-4 16 0v12c0 4-16 4-16 0zM4 6c0 4 16 4 16 0M4 12c0 4 16 4 16 0',
  broker: 'M3 7h18v10H3zM8 7v10M13 7v10',
  worker: 'M12 8.500a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7M12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2.200 2.200M16.200 16.200l2.200 2.200M18.400 5.600l-2.200 2.200M7.800 16.200l-2.200 2.200',
  topology: 'M5 12h4M9 12l6-6M9 12l6 6M3 10h2v4H3zM15 4h5v4h-5zM15 16h5v4h-5z',
  requests: 'M4 6h9M7 12h11M12 18h8',
  chaos: 'M13 2L5 14h6l-1 8 9-13h-6z',
  traffic: 'M3 18l5-7 4 4 8-10M15 5h5v5',
  replay: 'M4 12a8 8 0 1 0 2.500-5.800M4 4v4.500h4.500M12 8v4.500l3 2',
  build: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM17 14v6M14 17h6',
  reports: 'M6 3h9l4 4v14H6zM9 12h7M9 16h7M9 8h3',
  challenges: 'M7 4h10v5a5 5 0 0 1-10 0zM7 5H4c0 4 1 5 3 5M17 5h3c0 4-1 5-3 5M12 14v4M8 21h8M10 18h4',
  project: 'M3 6h6l2 2.500h10V19H3z',
  map: 'M4 4h6v5H4zM14 4h6v5h-6zM9 15h6v5H9zM7 9v3h10V9M12 12v3',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.500 5l-3 14',
  apimap: 'M4 7h9M4 12h16M4 17h11M17 4l3 3-3 3',
  deps: 'M12 3v5M12 8L5 14M12 8l7 6M3 14h4v5H3zM17 14h4v5h-4zM10 3h4',
  findings: 'M12 4l9 16H3zM12 10v5M12 17.500v.01',
  runtime: 'M3 12h4l3-8 4 16 3-8h4',
  trials: 'M9 3h6M10 3v6l-6 10a1.500 1.500 0 0 0 1.500 2h13a1.500 1.500 0 0 0 1.500-2L14 9V3M7.500 15h9',
  share: 'M6 3h9l4 4v14H6zM9 12h7M9 16h7M9 8h3',
  play: 'M7 4l13 8-13 8z',
  pause: 'M8 5v14M16 5v14',
  reset: 'M4 12a8 8 0 1 0 2.500-5.800M4 4v4.500h4.500',
  check: 'M4 12.500l5 5L20 6.500',
  x: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
}
export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={P[name]} />
    </svg>
  )
}
export const iconPath = (id: string) => P[id.startsWith('api') ? 'api' : id.startsWith('db') ? 'db' : id.startsWith('worker') ? 'worker' : id]
