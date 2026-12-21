"""Runs the sample shop for real and saves what the agent saw to examples/shop.recording.json.

Needs PostgreSQL and Redis on this machine:

    POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 REDIS_URL=redis://127.0.0.1:6379/1 \
    CELERY_BROKER_URL=redis://127.0.0.1:6379/0 python examples/record.py
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PORT = 8123
BASE = f"http://127.0.0.1:{PORT}"
FIX = ('return Order.objects.order_by("-created_at")[:50]', 'return Order.objects.select_related("customer").prefetch_related("items").order_by("-created_at")[:50]')

SEED = """
import random
from django.contrib.contenttypes.models import ContentType
from catalog.models import *; from customers.models import *; from orders.models import *
random.seed(7)
cats = [Category.objects.create(name=n) for n in ("Books", "Kitchen", "Garden", "Toys", "Music")]
prods = Product.objects.bulk_create([Product(category=random.choice(cats), name=f"Product {i}", price=random.randint(5, 90), stock=500) for i in range(150)])
custs = Customer.objects.bulk_create([Customer(name=f"Customer {i}", email=f"c{i}@example.com") for i in range(80)])
orders = Order.objects.bulk_create([Order(customer=random.choice(custs), status=random.choice(["pending", "paid", "shipped"])) for _ in range(400)])
OrderItem.objects.bulk_create([OrderItem(order=o, product=p, quantity=random.randint(1, 3), unit_price=p.price) for o in orders for p in random.sample(prods, random.randint(1, 4))])
"""


def call(path, method="GET", body=None, control="", origin=None):
    headers = {"X-System-Lab": control} if control else {}
    data = json.dumps(body).encode() if body else None
    if data:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, r.headers.get("X-System-Lab-Trace"), r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers.get("X-System-Lab-Trace"), b""


def api(name):
    return json.loads(call(f"/__system_lab__/{name}")[2])


class Server:
    def __init__(self, folder):
        self.folder = folder

    def __enter__(self):
        env = {**os.environ, "SYSTEM_LAB": "1"}
        self.p = subprocess.Popen([sys.executable, "manage.py", "runserver", str(PORT), "--noreload"], cwd=self.folder, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(60):
            try:
                api("info")
                return self
            except OSError:
                time.sleep(0.25)
        raise SystemExit("The sample shop did not start")

    def __exit__(self, *_):
        self.p.terminate()
        self.p.wait()


def summary(t):
    db = [s for s in t["spans"] if s["kind"] == "db"]
    gets = [s for s in t["spans"] if s["kind"] == "cache" and s["name"].startswith("get")]
    return {"ms": t["ms"], "status": t["status"], "queries": len(db), "dbMs": round(sum(s["ms"] for s in db), 3),
            "hits": sum(1 for s in gets if s["hit"]), "misses": sum(1 for s in gets if s["hit"] is False)}


def capture(name, path, route, control="", n=60, concurrency=2):
    for _ in range(3):
        call(path, control=control or "run=1")
    with ThreadPoolExecutor(concurrency) as pool:
        ids = {r[1] for r in pool.map(lambda _: call(path, control=control or "run=1"), range(n))}
    traces = [t for t in api("traces")["traces"] if t["id"] in ids]
    traces.sort(key=lambda t: t["ms"])
    return {"id": f"rec-{name.lower().replace(' ', '-').replace(',', '')}", "name": name, "method": "GET", "path": path, "route": route, "control": control,
            "concurrency": concurrency, "at": time.time(), "results": [summary(t) for t in traces], "trace": traces[len(traces) // 2]}


def main():
    work = Path(tempfile.mkdtemp())
    first, fixed = work / "shop", work / "fixed" / "shop"
    shutil.copytree(ROOT / "shop", first)
    shutil.copy(ROOT.parent / "agent" / "system_lab_agent.py", first)
    manage = lambda *a, **k: subprocess.run([sys.executable, "manage.py", *a], cwd=first, check=True, stdout=subprocess.DEVNULL, **k)
    manage("migrate")
    manage("flush", "--no-input")
    manage("shell", "-c", SEED)
    shutil.copytree(first, fixed)
    views = fixed / "orders" / "views.py"
    source = views.read_text()
    assert FIX[0] in source
    views.write_text(source.replace(*FIX))

    captures = []
    with Server(first):
        info = api("info")
        product = json.loads(call("/api/products/")[2])[0]["id"]
        order = json.loads(call("/api/orders/")[2])[0]["id"]
        customer = 1
        for i in range(8):
            call("/api/products/")
            call(f"/api/products/{product + i}/")
            call("/api/orders/")
            call(f"/api/orders/{order - i}/")
            call(f"/api/orders/{order - i}/total/")
            call("/api/payments/status/")
            if i % 2 == 0:
                call("/api/orders/", "POST", {"customer": customer, "product": product, "quantity": 2})
        call("/api/orders/", "POST", {"customer": customer, "product": product, "quantity": 0})
        call("/api/orders/999999/")
        call("/api/payments/1/refund/", "POST", {"reason": "test"})
        call("/api/products/", control="cache=down")
        traces = api("traces")["traces"]
        orders, products = ("/api/orders/", "/api/orders/$"), ("/api/products/", "/api/products/")
        captures.append(capture("Order list, before the fix", *orders))
        captures.append(capture("Product list, normal", *products))
        captures.append(capture("Product list, cache skipped", *products, control="cache=off"))
        captures.append(capture("Product list, cache outage", *products, control="cache=down"))
        captures.append(capture("Order list, database 5 ms slower", *orders, control="db-delay=5"))
    with Server(fixed):
        captures.insert(1, capture("Order list, after select_related and prefetch_related", *orders))
    for t in traces:
        t.pop("experiment", None)
    out = {"format": "system-lab-recording", "version": 1, "recordedAt": time.time(), "info": info, "traces": traces, "captures": captures}
    (ROOT / "shop.recording.json").write_text(json.dumps(out, separators=(",", ":")))
    for t in traces[:9] + traces[-5:]:
        print(t["method"], t["route"], t["view"], t["status"], t["ms"], len(t["spans"]))
    for c in captures:
        r = c["results"]
        print(f'{c["name"]:55} p50 {r[len(r) // 2]["ms"]:7.1f} ms  p95 {r[int(len(r) * .95)]["ms"]:7.1f}  queries {r[0]["queries"]}  status {sorted({x["status"] for x in r})}')
    shutil.rmtree(work)


if __name__ == "__main__":
    main()
