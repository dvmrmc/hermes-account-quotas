"""The backend with invented files only. Run with: python3 -m unittest discover -s tests

FastAPI is stubbed, so the tests need nothing installed.
"""
import importlib.util
import json
import sys
import tempfile
import types
import unittest
from pathlib import Path


class _Router:
    def get(self, path):
        return lambda function: function


sys.modules.setdefault("fastapi", types.SimpleNamespace(APIRouter=_Router))
spec = importlib.util.spec_from_file_location("plugin_api", Path(__file__).parents[1] / "dashboard" / "plugin_api.py")
api = importlib.util.module_from_spec(spec)
spec.loader.exec_module(api)

SECRET = "SECRET-DO-NOT-RETURN"


class Backend(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.user = Path(self.tmp.name)
        self.root = self.user / ".hermes"

    def write(self, path, data):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data if isinstance(data, str) else json.dumps(data), encoding="utf-8")

    def login(self, name, email, **extra):
        folder = self.user / name
        account = {"emailAddress": email, "accountUuid": SECRET, "displayName": SECRET, **extra}
        self.write(folder / ".claude.json", {"oauthAccount": account, "primaryApiKey": SECRET})
        return str(folder)

    def pool(self, home, *folders):
        rows = [{"login_dir": f, "access_token": SECRET, "refresh_token": SECRET, "label": SECRET} for f in folders]
        self.write(home / "auth.json", {"credential_pool": {api.PROVIDER: rows}, "token": SECRET})

    def read(self):
        found = api.claude_logins(self.root, self.user)
        self.assertNotIn(SECRET, json.dumps(found))
        for login in found.values():
            self.assertLessEqual(set(login), {"email", "organisation", "plan"})
        return found

    def test_only_whitelisted_fields(self):
        folder = self.login("a", "sam@example.com", organizationName=" Example Org ", organizationType="claude_team")
        self.pool(self.root, folder)
        self.assertEqual(self.read(), {"default": {"email": "sam@example.com", "organisation": "Example Org", "plan": "Team"}})

    def test_unknown_values_are_left_out(self):
        folder = self.login("a", "sam@example.com", organizationName="  ", organizationType=SECRET)
        self.pool(self.root, folder)
        self.assertEqual(self.read(), {"default": {"email": "sam@example.com"}})

    def test_default_claude_folder_uses_the_file_beside_it(self):
        self.write(self.user / ".claude.json", {"oauthAccount": {"emailAddress": "sam@example.com"}})
        self.pool(self.root, str(self.user / ".claude"))
        self.assertEqual(self.read()["default"], {"email": "sam@example.com"})

    def test_profiles_use_their_own_logins_or_the_root_ones(self):
        self.pool(self.root, self.login("a", "sam@example.com"))
        self.pool(self.root / "profiles" / "alpha", self.login("b", "robin@example.com"))
        (self.root / "profiles" / "beta").mkdir()
        found = self.read()
        self.assertEqual(found["alpha"]["email"], "robin@example.com")
        self.assertEqual(found["beta"]["email"], "sam@example.com")

    def test_several_logins(self):
        same = [self.login(n, "sam@example.com", organizationType=t) for n, t in (("a", "claude_pro"), ("b", "claude_max"))]
        self.pool(self.root, *same)
        self.assertEqual(self.read(), {"default": {"email": "sam@example.com"}})
        self.pool(self.root, same[0], self.login("c", "robin@example.com"))
        self.assertEqual(self.read(), {})

    def test_missing_or_broken_files_name_nobody(self):
        self.assertEqual(self.read(), {})
        for broken in ("not json", [], {"credential_pool": []}):
            self.write(self.root / "auth.json", broken)
            self.assertEqual(self.read(), {})
        for row in (None, {}, {"login_dir": 7}, {"login_dir": str(self.user / "nowhere")}):
            self.write(self.root / "auth.json", {"credential_pool": {api.PROVIDER: [row]}})
            self.assertEqual(self.read(), {})


if __name__ == "__main__":
    unittest.main()
