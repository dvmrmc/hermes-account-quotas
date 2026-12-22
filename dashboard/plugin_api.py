"""Account Quotas backend: which Claude account each agent on this computer is signed in to.

``GET /api/plugins/account-quotas/logins`` ->
``{"claude": {"<profile>": {"email": ..., "organisation": ..., "plan": ...}}}``

Read-only. From each agent's credential pool it takes only the Claude config FOLDER of the login, and
from that folder's ``.claude.json`` only three fields of ``oauthAccount``: ``emailAddress``,
``organizationName`` and ``organizationType``. Tokens are never read out, returned or logged, and the
pool's saved labels are ignored (they can be out of date). An agent whose account cannot be
determined for certain is left out; an unknown organisation or plan is omitted.
"""
import json
import os
from pathlib import Path

from fastapi import APIRouter

PROVIDER = "claude-subscription-directsdk-experimental"
# Only the organisation types that name a plan; anything else shows no plan.
PLANS = {"claude_pro": "Pro", "claude_max": "Max", "claude_team": "Team", "claude_enterprise": "Enterprise"}
router = APIRouter()


def _json(path):
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _login(login_dir, user_home):
    """The whitelisted account fields of the login in ``login_dir``, or None without an address."""
    folder = Path(login_dir)
    # Claude Code's default folder keeps its account beside it, in ~/.claude.json.
    default = os.path.realpath(folder) == os.path.realpath(user_home / ".claude")
    state = user_home / ".claude.json" if default else folder / ".claude.json"
    account = _json(state).get("oauthAccount")
    if not isinstance(account, dict):
        return None
    email = account.get("emailAddress")
    if not isinstance(email, str) or "@" not in email:
        return None
    login = {"email": email}
    organisation = account.get("organizationName")
    if isinstance(organisation, str) and organisation.strip():
        login["organisation"] = organisation.strip()
    kind = account.get("organizationType")
    if isinstance(kind, str) and kind in PLANS:
        login["plan"] = PLANS[kind]
    return login


def _pool(home):
    pool = _json(home / "auth.json").get("credential_pool")
    rows = pool.get(PROVIDER) if isinstance(pool, dict) else None
    return rows if isinstance(rows, list) else []


def claude_logins(root, user_home):
    """``{profile: login}``; a profile is named only when every login in its pool has the same address."""
    root = Path(root)
    homes = {"default": root}
    profiles = root / "profiles"
    if profiles.is_dir():
        homes.update({p.name: p for p in sorted(profiles.iterdir()) if p.is_dir() and not p.name.startswith(".")})
    found = {}
    for name, home in homes.items():
        # A profile with no logins of its own uses the root's, as Hermes does.
        rows = _pool(home) or _pool(root)
        logins = [
            _login(row["login_dir"], user_home)
            if isinstance(row, dict) and isinstance(row.get("login_dir"), str) and row["login_dir"]
            else None
            for row in rows
        ]
        if not logins or None in logins or len({login["email"] for login in logins}) != 1:
            continue
        # Keep only what every one of the logins says.
        found[name] = {k: v for k, v in logins[0].items() if all(other.get(k) == v for other in logins)}
    return found


@router.get("/logins")
def logins():
    from hermes_constants import get_default_hermes_root

    return {"claude": claude_logins(get_default_hermes_root(), Path(os.path.expanduser("~")))}
