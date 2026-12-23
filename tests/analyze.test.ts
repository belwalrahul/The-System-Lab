import { describe, expect, it } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import { exclusion, fromFileList, fromZip, HIDDEN, parseGithub, redact, type Imported } from '../src/analyze/files'
import { analyze } from '../src/analyze/project'
import { Agent, groups, readRecording, verdict } from '../src/analyze/runtime'
import { diffSnapshots, projectReport, takeSnapshot } from '../src/analyze/snapshot'
import { sampleProject, sampleRecording } from '../src/sample'

const src = (files: Record<string, string>): Imported => ({ name: 't', origin: 'folder', skipped: [], files: Object.entries(files).map(([path, text]) => ({ path, text })) })
const routes = async (files: Record<string, string>) => (await analyze(src(files))).routes.map((r) => `${r.method} ${r.path} ${r.auth.text}`)
const rules = async (files: Record<string, string>) => (await analyze(src(files))).findings.map((f) => f.rule)
const none = new AbortController().signal

describe('import', () => {
  it('leaves out dependencies, caches, Git internals and secrets', () => {
    for (const p of ['venv/lib/x.py', 'a/node_modules/b.py', '.git/hooks/x.py', 'app/__pycache__/x.py', '.env', 'conf/.env.production', 'keys/id_rsa', 'a.pem', 'logo.png']) expect(exclusion(p, 10), p).not.toBeNull()
    for (const p of ['app/views.py', 'requirements.txt', 'docker-compose.yml', 'pyproject.toml']) expect(exclusion(p, 10), p).toBeNull()
    expect(exclusion('big.py', 5e6)).not.toBeNull()
  })

  it('hides credentials and keeps ordinary code intact', () => {
    const t = redact(['SECRET_KEY = "abcd1234efgh"', "'PASSWORD': 'hunter22'", 'DB = "postgres://bob:s3cret@db/x"', 'KEY = os.environ.get("API_KEY", "fallback-key")', 'POSTGRES_PASSWORD: local-only', 'AWS = "AKIAABCDEFGHIJKLMNOP"'].join('\n'))
    for (const s of ['abcd1234efgh', 'hunter22', 's3cret', 'fallback-key', 'local-only', 'AKIAABCDEFGHIJKLMNOP']) expect(t).not.toContain(s)
    expect(t.split('\n')).toHaveLength(6)
    const plain = 'token = get_token(request)\npassword_field = forms.CharField()\nname = "secretary"'
    expect(redact(plain)).toBe(plain)
  })

  it('reads a zip, drops the wrapping folder and never keeps an excluded file', async () => {
    const z = zipSync({ 'shop-main/app/a.py': strToU8('x = 1'), 'shop-main/.env': strToU8('A=1'), 'shop-main/venv/b.py': strToU8('y = 1') })
    const r = await fromZip(new Blob([z as Uint8Array<ArrayBuffer>]), 'shop.zip', () => {}, none)
    expect(r.files.map((f) => f.path)).toEqual(['app/a.py'])
    expect(r.skipped.map((f) => f.path).sort()).toEqual(['.env', 'venv/b.py'])
  })

  it('explains a project without Python and can be cancelled', async () => {
    const f = [{ webkitRelativePath: 'x/readme.md', name: 'readme.md', size: 1, text: async () => 'a' }] as unknown as File[]
    await expect(fromFileList(f, () => {}, none)).rejects.toThrow('No Python files')
    const c = new AbortController()
    c.abort()
    await expect(fromFileList(f, () => {}, c.signal)).rejects.toThrow()
  })

  it('understands GitHub addresses only', () => {
    expect(parseGithub('https://github.com/a/b.git')).toEqual({ owner: 'a', repo: 'b', ref: undefined })
    expect(parseGithub('github.com/a/b/tree/feature/x')?.ref).toBe('feature/x')
    expect(parseGithub('https://example.com/a/b')).toBeNull()
  })
})

describe('sample shop', async () => {
  const p = await analyze(sampleProject())
  const d = readRecording(await sampleRecording())

  it('finds the endpoints with their real paths', () => {
    expect(p.routes.map((r) => r.id)).toEqual(['GET /api/orders/', 'POST /api/orders/', 'GET /api/orders/<pk>/', 'GET /api/orders/<pk>/total/', 'POST /api/payments/<int:pk>/refund/', 'ANY /api/payments/status/', 'GET /api/products/', 'GET /api/products/<int:pk>/'])
  })

  it('follows an order from the view to the queue', () => {
    const labels = p.routes.find((r) => r.id === 'POST /api/orders/')!.steps.map((s) => s.label)
    for (const x of ['PlaceOrderSerializer', 'place_order', 'reserve_stock', 'request_payment', 'Payment', 'PostgreSQL', 'Redis', 'send_confirmation']) expect(labels).toContain(x)
  })

  it('calls infrastructure configured, never confirmed', () => {
    const db = p.edges.filter((e) => e.to === 'database:PostgreSQL').flatMap((e) => e.relations)
    expect(db.length).toBeGreaterThan(0)
    expect(db.every((r) => r.certainty === 'configured')).toBe(true)
  })

  it('does not flag the product list, which loads its category up front', () => {
    expect(p.findings.filter((f) => f.rule === 'N+1 query').map((f) => f.title)).toEqual(['Possible N+1 queries in GET /api/orders/', 'Possible N+1 query in sales_report()'])
  })

  it('flags a foreign key read in a loop and verifies it from the lines that ran', async () => {
    const q = await analyze(src({
      'core/models.py': 'from django.db import models\nclass Person(models.Model):\n    name = models.CharField(max_length=9)\nclass Expense(models.Model):\n    paid_by = models.ForeignKey(Person, on_delete=models.CASCADE)\n    amount = models.IntegerField()\n',
      'core/views.py': 'from .models import Expense\n\ndef home(request):\n    rows = []\n    for e in Expense.objects.all():\n        rows.append(e.paid_by.name)\n    return rows\n\ndef fine(request):\n    return [e.paid_by.name for e in Expense.objects.select_related("paid_by")]\n',
    }))
    const f = q.findings.filter((x) => x.rule === 'N+1 query')
    expect(f.map((x) => x.title)).toEqual(['Possible N+1 query in home()'])
    expect(f[0].next).toContain('select_related("paid_by")')
    const span = (line: number) => ({ kind: 'db' as const, name: 'SELECT … FROM core_person WHERE id = ?', caller: { file: 'core/views.py', line, function: 'home' }, start: 1, ms: 1, system: 'SQLite', error: null })
    const t = { ...d.traces[0], view: 'core.views.home', status: 200, spans: [...Array.from({ length: 12 }, () => span(6)), ...Array.from({ length: 9 }, () => span(40))] }
    const v = verdict(f[0], { ...d, traces: [t] })!
    expect(v.state).toBe('verified')
    expect(v.state === 'verified' && v.repeats).toEqual([{ sql: span(6).name, count: 12, line: 6, file: 'core/views.py' }])
  })

  it('flags a view that sends all settings back, near copies, and test tools as used', async () => {
    const body = (n: string) => `def ${n}(board, player):\n    rows = []\n    for r in range(6):\n        for c in range(7):\n            if board[r][c] == player:\n                rows.append((r, c))\n    total = len(rows)\n    best = max(rows) if rows else None\n    print('score', total, best)\n    return total, best\n`
    const q = await analyze(src({
      'app/__init__.py': '',
      'proj/__init__.py': '',
      'proj/settings.py': 'ROOT_URLCONF = "app.urls"\nINSTALLED_APPS = ["app"]\n',
      'app/urls.py': 'from django.urls import path\nfrom . import views\nurlpatterns = [path("info/", views.info)]\n',
      'app/views.py': 'from django.conf import settings\nfrom django.http import HttpResponse\n\ndef info(request):\n    dump = settings.__dict__\n    return HttpResponse(str(dump))\n\ndef fine(request):\n    return HttpResponse(settings.DEBUG)\n',
      'game/a.py': body('score'),
      'game/b.py': body('score_board').replace("print('score', total, best)", "print('points', total)"),
      'tests/test_game.py': 'def test_x():\n    assert 1\n',
      'requirements.txt': 'django\npytest\nblack\n',
    }))
    const s = q.findings.find((f) => f.rule === 'Settings exposed')!
    expect(s.title).toBe('info() can send every setting to the caller')
    expect(s.why).toContain('/info/ returns it to anyone, without signing in')
    expect(q.findings.filter((f) => f.rule === 'Settings exposed')).toHaveLength(1)
    expect(q.findings.find((f) => f.rule === 'Repeated code')?.title).toMatch(/^score\(\) and score_board\(\) are 89% the same$/)
    expect(Object.fromEntries(q.deps.map((d) => [d.name, d.status]))).toEqual({ django: 'used', pytest: 'used', black: 'not seen' })
  })

  it('needs a recorded request to call a suspicion verified', () => {
    const f = p.findings.find((x) => x.title.endsWith('GET /api/orders/'))!
    expect(verdict(f, null)).toEqual({ state: 'untested' })
    const v = verdict(f, d)!
    expect(v.state === 'verified' && v.total).toBe(101)
    const fixed = { ...d, traces: [d.captures[1].trace] }
    expect(verdict(f, fixed)).toEqual({ state: 'not repeated', seen: 1 })
  })

  it('matches every recorded request to a route and a real line', () => {
    for (const t of d.traces) {
      expect(p.routes.some((r) => r.runtime === t.view), t.view).toBe(true)
      for (const s of t.spans) if (s.caller) expect(p.files.find((f) => f.path === s.caller!.file)!.lines).toBeGreaterThanOrEqual(s.caller.line)
    }
    expect(groups(d.captures[0].trace).map((g) => g.count).sort((a, b) => a - b)).toEqual([1, 50, 50])
  })

  it('reports without source code and sees a fix in the next snapshot', async () => {
    const md = projectReport(p, d, false, {})
    expect(md).toContain('verified at run time: 101 queries')
    expect(md).not.toContain('Order.objects')
    const s = sampleProject()
    const v = s.files.find((f) => f.path === 'orders/views.py')!
    v.text = v.text.replace('Order.objects.order_by("-created_at")', 'Order.objects.select_related("customer").prefetch_related("items")').replace('else Order.objects.all()', 'else Order.objects.select_related("customer").prefetch_related("items")')
    const diff = diffSnapshots(takeSnapshot(p), takeSnapshot(await analyze(s)))
    expect(diff.find((x) => x.what === 'Findings')).toEqual({ what: 'Findings', added: [], removed: ['Possible N+1 queries in GET /api/orders/'] })
  })
})

describe('frameworks', () => {
  it('resolves FastAPI prefixes, settings and Annotated dependencies', async () => {
    expect(await routes({
      'app/main.py': 'from fastapi import FastAPI\nfrom app.api import router\nfrom app.config import settings\napp = FastAPI()\napp.include_router(router, prefix=settings.PREFIX)\n',
      'app/config.py': 'class Settings:\n    PREFIX: str = "/v1"\nsettings = Settings()\n',
      'app/deps.py': 'from typing import Annotated\nfrom fastapi import Depends\ndef get_current_user(): ...\nUser = Annotated[str, Depends(get_current_user)]\n',
      'app/api.py': 'from fastapi import APIRouter\nfrom app.deps import User\nrouter = APIRouter(prefix="/items")\n@router.get("/{id}")\nasync def read(id: int, user: User): ...\n@router.post("/")\ndef add(): ...\n',
    })).toEqual(['POST /v1/items/ None found', 'GET /v1/items/{id} get_current_user'])
  })

  it('resolves Flask blueprints and a shared before_request check', async () => {
    expect(await routes({
      'app/__init__.py': 'from flask import Flask\ndef create_app():\n    app = Flask(__name__)\n    from .api import api as bp\n    app.register_blueprint(bp, url_prefix="/api")\n    return app\n',
      'app/api.py': 'from flask import Blueprint\napi = Blueprint("api", __name__)\n@api.before_request\ndef check(): ...\n@api.route("/x", methods=["GET", "POST"])\ndef x(): ...\n',
    })).toEqual(['GET /api/x Checked by check() before each request', 'POST /api/x Checked by check() before each request'])
  })

  it('keeps what is only known at run time visible', async () => {
    const p = await analyze(src({ 'urls.py': 'from django.urls import path, include\nimport views\nurlpatterns = [path(settings.BASE, views.home), path("x/", include("other_package.urls")), path("y/", make_view())]\n', 'views.py': 'def home(request): ...\n' }))
    expect(p.routes.map((r) => r.path)).toEqual(['/{BASE}/'])
    expect(p.unresolved.map((u) => u.why)).toEqual(['These routes belong to an installed package', 'The view is created at run time'])
  })

  it('survives broken files', async () => {
    const p = await analyze(src({ 'a.py': 'def ok(): pass\ndef broken(:\n  x = = 1\n', 'b.py': 'class' }))
    expect(p.unresolved.length).toBeGreaterThan(0)
  })
})

describe('findings', () => {
  it('ignores typing-only and deferred imports when looking for cycles', async () => {
    const b = 'import a\n'
    expect(await rules({ 'a.py': 'import b\nx = 1\n', 'b.py': b })).toContain('Circular import')
    expect(await rules({ 'a.py': 'def f():\n    import b\n', 'b.py': b })).not.toContain('Circular import')
    expect(await rules({ 'a.py': 'from typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    import b\n', 'b.py': b })).not.toContain('Circular import')
  })

  it('accepts timeouts, awaited calls and on_commit', async () => {
    expect(await rules({ 'a.py': 'import requests\ndef f():\n    requests.get("https://x.io")\n' })).toEqual(['Missing timeout'])
    expect(await rules({ 'a.py': 'import requests\ndef f(**k):\n    requests.get("https://x.io", timeout=3)\n    requests.get("https://x.io", **k)\n' })).toEqual([])
    expect(await rules({ 'a.py': 'import asyncio\nasync def f():\n    await asyncio.sleep(1)\n' })).toEqual([])
    const t = 'from celery import shared_task\nfrom django.db import transaction\n@shared_task\ndef job(): ...\ndef f():\n    with transaction.atomic():\n        '
    expect(await rules({ 'a.py': `${t}job.delay()\n` })).toEqual(['Task queued in a transaction'])
    expect(await rules({ 'a.py': `${t}transaction.on_commit(lambda: job.delay())\n` })).toEqual([])
  })
})

describe('agent client', () => {
  it('connects to this computer only', () => {
    expect(Agent.address('localhost:8000')).toBe('http://localhost:8000')
    for (const a of ['http://example.com', 'http://127.0.0.1.evil.com', 'http://192.168.1.5:8000', 'http://localhost@evil.com']) expect(() => Agent.address(a), a).toThrow('Only a project running on this computer')
  })
  it('rejects files that are not recordings', () => {
    expect(() => readRecording('nope')).toThrow('not valid JSON')
    expect(() => readRecording('{"a":1}')).toThrow('not a System Lab recording')
  })
  it('exposes the marker used for hidden values', () => expect(HIDDEN).toBe('[hidden]'))
})
