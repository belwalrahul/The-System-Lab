"""Safety and accuracy checks for the Django agent. Run with: python -m unittest discover tests"""

import sys
import unittest
from pathlib import Path

import django
from django.conf import settings

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "agent"))
sys.path.insert(0, str(ROOT / "tests"))

settings.configure(
    DEBUG=True, SECRET_KEY="test", ALLOWED_HOSTS=["testserver", "localhost"], ROOT_URLCONF="test_agent", BASE_DIR=ROOT,
    DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": ":memory:"}},
    MIDDLEWARE=["system_lab_agent.SystemLabMiddleware"], SYSTEM_LAB_ORIGINS=["https://lab.example"], SYSTEM_LAB_CONTROLS=True,
)
django.setup()

from django.core.cache import cache  # noqa: E402
from django.core.exceptions import MiddlewareNotUsed  # noqa: E402
from django.db import connection  # noqa: E402
from django.http import JsonResponse  # noqa: E402
from django.test import Client, SimpleTestCase, override_settings  # noqa: E402
from django.urls import path  # noqa: E402

import system_lab_agent as agent  # noqa: E402


def page(request):
    hit = cache.get("user:42")
    cache.set("user:42", "private")
    with connection.cursor() as c:
        for n in range(3):
            c.execute("SELECT %s, 'secret-text', 12345", [n])
    return JsonResponse({"hit": hit is not None})


urlpatterns = [path("page/", page)]
LAB = {"HTTP_ORIGIN": "https://lab.example"}


class AgentTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.client = Client()
        cache.clear()
        agent._traces.clear()

    def traces(self):
        return self.client.get("/__system_lab__/traces").json()["traces"]

    def test_records_shapes_without_values(self):
        self.client.get("/page/")
        text = str(self.traces())
        for secret in ("secret-text", "12345", "private", "user:42"):
            self.assertNotIn(secret, text)
        spans = self.traces()[0]["spans"]
        self.assertEqual(len({s["name"] for s in spans if s["kind"] == "db"}), 1)
        self.assertEqual(spans[-1]["caller"]["file"], "tests/test_agent.py")

    def test_is_off_without_debug(self):
        with override_settings(DEBUG=False), self.assertRaises(MiddlewareNotUsed):
            agent.SystemLabMiddleware(lambda r: None)

    def test_other_computers_get_nothing(self):
        self.assertEqual(self.client.get("/__system_lab__/info", REMOTE_ADDR="192.168.1.9").status_code, 404)

    def test_unknown_websites_are_refused(self):
        r = self.client.get("/__system_lab__/traces", HTTP_ORIGIN="https://evil.example")
        self.assertEqual(r.status_code, 403)
        self.assertNotIn("Access-Control-Allow-Origin", r)
        self.assertEqual(self.client.get("/__system_lab__/info", **LAB)["Access-Control-Allow-Origin"], "https://lab.example")

    def test_unknown_websites_cannot_interfere(self):
        self.client.get("/page/")
        self.assertTrue(self.client.get("/page/", HTTP_X_SYSTEM_LAB="cache=off", HTTP_ORIGIN="https://evil.example").json()["hit"])

    def test_interference_lasts_one_request(self):
        self.client.get("/page/")
        self.assertFalse(self.client.get("/page/", HTTP_X_SYSTEM_LAB="cache=off", **LAB).json()["hit"])
        self.assertTrue(self.client.get("/page/").json()["hit"])

    def test_delay_is_bounded_and_needs_permission(self):
        with override_settings(SYSTEM_LAB_CONTROLS=False):
            Client().get("/page/", HTTP_X_SYSTEM_LAB="cache=off,db-delay=400", **LAB)
        self.assertLess(self.traces()[-1]["ms"], 300)
        self.client.get("/page/", HTTP_X_SYSTEM_LAB="db-delay=5", **LAB)
        self.assertGreater(self.traces()[-1]["ms"], 15)

    def test_only_reads_are_offered(self):
        self.assertEqual(self.client.post("/__system_lab__/traces").status_code, 405)


if __name__ == "__main__":
    unittest.main()
