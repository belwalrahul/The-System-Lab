"""System Lab agent: records what a local Django project does for each request.

Setup
-----
1. Copy this file next to manage.py.
2. In your local settings, add it as the FIRST middleware:

       MIDDLEWARE.insert(0, "system_lab_agent.SystemLabMiddleware")

3. Start the project with DEBUG = True and connect from The System Lab.

What it records: the route, the timing, SQL statements WITHOUT their parameters, cache operations
WITHOUT values, outgoing HTTP hosts, and the line of your code that caused each one. It keeps the
last 300 requests in memory and writes nothing to disk.

Safety: it does nothing unless DEBUG is on, answers only to this machine, and only lets the web
addresses in SYSTEM_LAB_ORIGINS read it. To use the hosted app, add its address:

       SYSTEM_LAB_ORIGINS = ["https://you.github.io"]

Experiments are off by default. SYSTEM_LAB_CONTROLS = True lets a request that carries the
X-System-Lab header skip the cache, or slow the database down, for that one request only.
"""

import itertools
import json
import platform
import re
import sys
import threading
import time
from collections import deque
from contextvars import ContextVar
from pathlib import Path

import django
from django.conf import settings
from django.core.exceptions import MiddlewareNotUsed
from django.db import connections
from django.http import HttpResponse, JsonResponse

VERSION = 1
PREFIX = "/__system_lab__/"
DEFAULT_ORIGINS = [f"http://{h}:{p}" for h in ("localhost", "127.0.0.1") for p in (5173, 4173)]
MAX_DELAY_MS = 500

_current = ContextVar("system_lab_trace", default=None)
_traces = deque(maxlen=300)
_ids = itertools.count(1)
_boot = f"{int(time.time()):x}"  # keeps trace ids unique when the server restarts
_lock = threading.Lock()
_patched = False


class CacheUnavailable(ConnectionError):
    """Raised for one request when an experiment asks for a cache outage."""


def _caller():
    """The nearest line of the project's own code, as (path, line)."""
    base = str(Path(settings.BASE_DIR).resolve()) + "/"
    frame = sys._getframe(2)
    while frame:
        name = frame.f_code.co_filename
        if name.startswith(base) and "site-packages" not in name and not name.endswith("system_lab_agent.py"):
            relative = name[len(base):]
            if not relative.startswith((".venv/", "venv/", "env/")):
                return {"file": relative, "line": frame.f_lineno, "function": frame.f_code.co_name}
        frame = frame.f_back
    return None


def _shape(sql):
    """SQL text with literal values removed, so repeated queries look identical and no data leaks."""
    sql = re.sub(r"'(?:[^']|'')*'", "?", sql)
    sql = re.sub(r"%s|%\(\w+\)s|\b\d+(?:\.\d+)?\b", "?", sql)
    return re.sub(r"\(\s*\?(?:\s*,\s*\?)+\s*\)", "(?)", re.sub(r"\s+", " ", sql)).strip()[:600]


def _span(trace, kind, name, started, **extra):
    now = time.perf_counter()
    trace["spans"].append({
        "kind": kind, "name": name, "caller": _caller(),
        "start": round((started - trace["_t0"]) * 1000, 3), "ms": round((now - started) * 1000, 3), **extra,
    })


def _database(execute, sql, params, many, context):
    trace = _current.get()
    if trace is None:
        return execute(sql, params, many, context)
    started = time.perf_counter()
    error = None
    try:
        if trace["_db_delay"]:
            time.sleep(trace["_db_delay"] / 1000)
        return execute(sql, params, many, context)
    except Exception as exc:
        error = type(exc).__name__
        raise
    finally:
        _span(trace, "db", _shape(sql), started, system=context["connection"].vendor, error=error)


def _patch_cache():
    from django.core.cache import caches

    for alias in settings.CACHES:
        cls = type(caches[alias])
        system = cls.__name__.replace("Cache", "") or "Cache"
        for op in ("get", "set", "delete", "get_many", "set_many", "add", "incr"):
            original = getattr(cls, op, None)
            if original is None or getattr(original, "_system_lab", False):
                continue

            def wrapped(self, *args, _original=original, _op=op, _system=system, **kwargs):
                trace = _current.get()
                if trace is None or trace["_in_cache"]:
                    return _original(self, *args, **kwargs)
                started = time.perf_counter()
                trace["_in_cache"] = True
                hit = error = None
                try:
                    if trace["_cache"] == "down":
                        raise CacheUnavailable("Cache outage requested by a System Lab experiment")
                    if trace["_cache"] == "off":
                        if _op == "get":
                            hit = False
                            return args[1] if len(args) > 1 else kwargs.get("default")
                        if _op == "get_many":
                            return {}
                        if _op != "incr":
                            return None
                    result = _original(self, *args, **kwargs)
                    if _op == "get":
                        hit = result is not None
                    return result
                except Exception as exc:
                    error = type(exc).__name__
                    raise
                finally:
                    trace["_in_cache"] = False
                    key = str(args[0])[:80] if args and isinstance(args[0], str) else ""
                    # Numbers in keys are usually ids, so they are masked like SQL values.
                    _span(trace, "cache", f"{_op} {re.sub(r'[0-9]+', '?', key)}".strip(), started, system=_system, hit=hit, error=error)

            wrapped._system_lab = True
            setattr(cls, op, wrapped)


def _patch_http():
    try:
        from requests.sessions import Session
    except ImportError:
        return
    original = Session.request

    def request(self, method, url, *args, **kwargs):
        trace = _current.get()
        if trace is None:
            return original(self, method, url, *args, **kwargs)
        started = time.perf_counter()
        error = None
        try:
            return original(self, method, url, *args, **kwargs)
        except Exception as exc:
            error = type(exc).__name__
            raise
        finally:
            host = re.sub(r"^\w+://(?:[^/@]*@)?([^/:?]+).*", r"\1", str(url))
            _span(trace, "http", f"{method.upper()} {host}", started, system=host, error=error, timeout=kwargs.get("timeout") is not None)

    Session.request = request


class SystemLabMiddleware:
    def __init__(self, get_response):
        if not settings.DEBUG:
            raise MiddlewareNotUsed("The System Lab agent only runs with DEBUG = True")
        self.get_response = get_response
        self.origins = set(DEFAULT_ORIGINS) | {o.rstrip("/") for o in getattr(settings, "SYSTEM_LAB_ORIGINS", [])}
        self.controls = bool(getattr(settings, "SYSTEM_LAB_CONTROLS", False))
        global _patched
        with _lock:
            if not _patched:
                _patch_cache()
                _patch_http()
                _patched = True

    def __call__(self, request):
        request.get_host()  # rejects unknown host names before anything else happens
        local = request.META.get("REMOTE_ADDR") in ("127.0.0.1", "::1")
        origin = request.headers.get("Origin")
        allowed = local and origin in self.origins
        if local and request.path.startswith(PREFIX):
            if origin and not allowed:
                return JsonResponse({"error": f"Add {origin} to SYSTEM_LAB_ORIGINS"}, status=403)
            return self._share(self._api(request), origin, allowed)
        if allowed and request.method == "OPTIONS" and "x-system-lab" in request.headers.get("Access-Control-Request-Headers", "").lower():
            return self._share(HttpResponse(status=204), origin, True)
        response = self._record(request, request.headers.get("X-System-Lab", "") if allowed or (local and not origin) else "")
        if allowed and "X-System-Lab" in request.headers:
            self._share(response, origin, True)
        return response

    def _share(self, response, origin, allowed):
        if allowed:
            response["Access-Control-Allow-Origin"] = origin
            response["Access-Control-Allow-Headers"] = "X-System-Lab"
            response["Access-Control-Allow-Methods"] = "GET, OPTIONS"
            response["Access-Control-Allow-Private-Network"] = "true"
            response["Access-Control-Expose-Headers"] = "X-System-Lab-Trace"
        response["Vary"] = "Origin"
        return response

    def _api(self, request):
        if request.method == "OPTIONS":
            return HttpResponse(status=204)
        if request.method != "GET":
            return JsonResponse({"error": "Read only"}, status=405)
        name = request.path[len(PREFIX):].strip("/")
        if name == "info":
            return JsonResponse({
                "agent": VERSION, "framework": f"Django {django.get_version()}", "python": platform.python_version(),
                "project": Path(settings.BASE_DIR).name, "controls": self.controls,
                "databases": {k: connections[k].vendor for k in settings.DATABASES},
                "caches": {k: v["BACKEND"].rsplit(".", 1)[-1] for k, v in settings.CACHES.items()},
            })
        if name == "traces":
            after = request.GET.get("after", "0")
            after = int(after) if after.isdigit() else 0
            return JsonResponse({"traces": [t for t in list(_traces) if t["n"] > after]})
        return JsonResponse({"error": "Not found"}, status=404)

    def _record(self, request, header):
        control = {}
        if self.controls:
            control = dict(p.split("=", 1) for p in header.replace(" ", "").split(",") if "=" in p)
        delay = control.get("db-delay", "0")
        n = next(_ids)
        trace = {
            "n": n, "id": f"{_boot}-{n}", "method": request.method, "path": request.path, "at": time.time(), "spans": [],
            "experiment": bool(header), "_t0": time.perf_counter(), "_in_cache": False,
            "_cache": control.get("cache") if control.get("cache") in ("off", "down") else None,
            "_db_delay": min(int(delay), MAX_DELAY_MS) if delay.isdigit() else 0,
        }
        token = _current.set(trace)
        status = 500
        error = None
        try:
            stack = [c.execute_wrapper(_database) for c in (connections[a] for a in settings.DATABASES)]
            for wrapper in stack:
                wrapper.__enter__()
            try:
                response = self.get_response(request)
            finally:
                for wrapper in reversed(stack):
                    wrapper.__exit__(None, None, None)
            status = response.status_code
            response["X-System-Lab-Trace"] = trace["id"]
            return response
        except Exception as exc:
            error = type(exc).__name__
            raise
        finally:
            _current.reset(token)
            match = getattr(request, "resolver_match", None)
            view = ""
            if match:
                func = match.func
                target = getattr(func, "cls", None) or getattr(func, "view_class", None) or func
                # @api_view hides the function behind a generated class and only keeps its __name__.
                name = target.__name__ if target.__qualname__ == "WrappedAPIView" else target.__qualname__
                view = f"{target.__module__}.{name}"
                action = (getattr(func, "actions", None) or {}).get(request.method.lower())
                view += f".{action}" if action else ""
            trace.update(
                ms=round((time.perf_counter() - trace["_t0"]) * 1000, 3), status=status, error=error,
                route="/" + match.route if match else None, view=view,
            )
            _traces.append(json.loads(json.dumps({k: v for k, v in trace.items() if not k.startswith("_")})))
