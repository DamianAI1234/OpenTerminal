"""Central Cloud Gateway Control: Hard Force-Update Policy, Revocable Invite Tokens & Key Revision Tracking."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_GATEWAY_LOCK = threading.RLock()
_VERSION_NUM_RE = re.compile(r"\d+")


def parse_semver(version: str | None) -> tuple[int, int, int]:
    """Parse semantic version string like '2.16.0' or 'v2.16.1-beta' into (major, minor, patch)."""
    if not version or not isinstance(version, str):
        return (0, 0, 0)
    nums = [int(n) for n in _VERSION_NUM_RE.findall(version.strip())[:3]]
    while len(nums) < 3:
        nums.append(0)
    return (nums[0], nums[1], nums[2])


def is_version_outdated(client_version: str | None, min_required_version: str | None) -> bool:
    """Return True if client_version is strictly older than min_required_version."""
    min_tuple = parse_semver(min_required_version)
    if min_tuple == (0, 0, 0):
        return False
    client_tuple = parse_semver(client_version)
    return client_tuple < min_tuple


def _hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def is_gateway_mode_enabled() -> bool:
    return os.getenv("OPEN_TERMINAL_GATEWAY_MODE", "").strip().lower() in ("1", "true", "yes", "on")


class GatewayController:
    """Manages server-enforced forced updates, revocable invite tokens, and key revisions."""

    def __init__(self, data_dir: Path, engine_version: str) -> None:
        self.data_dir = Path(data_dir)
        self.engine_version = engine_version
        self.policy_path = self.data_dir / "gateway_policy.json"
        self.tokens_path = self.data_dir / "gateway_tokens.json"
        self.bootstrap_note_path = self.data_dir / "gateway_admin_bootstrap.txt"
        self._last_seen_flush: dict[str, float] = {}
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self._ensure_initialized()

    def _atomic_write_json(self, path: Path, payload: dict[str, Any]) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f"{path.name}.{uuid.uuid4().hex}.tmp")
        tmp.write_text(json.dumps(payload, indent=2, sort_keys=True), encoding="utf-8")
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        os.replace(tmp, path)

    def _load_json(self, path: Path) -> dict[str, Any]:
        if not path.exists():
            return {}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def _ensure_initialized(self) -> None:
        with _GATEWAY_LOCK:
            if not self.policy_path.exists():
                now_iso = datetime.now(timezone.utc).isoformat()
                policy = {
                    "min_required_version": os.getenv("OPEN_TERMINAL_MIN_VERSION", "").strip() or self.engine_version,
                    "latest_version": os.getenv("OPEN_TERMINAL_LATEST_VERSION", "").strip() or self.engine_version,
                    "download_url": os.getenv("OPEN_TERMINAL_DOWNLOAD_URL", "").strip(),
                    "release_notes": os.getenv("OPEN_TERMINAL_RELEASE_NOTES", "").strip()
                    or "Latest OpenTerminal desktop release with synced server feeds and security updates.",
                    "key_revision": 1,
                    "keys_updated_at": now_iso,
                    "updated_at": now_iso,
                }
                self._atomic_write_json(self.policy_path, policy)

            if not self.tokens_path.exists():
                env_admin = os.getenv("OPEN_TERMINAL_ADMIN_TOKEN", "").strip()
                admin_hash = ""
                if not env_admin and is_gateway_mode_enabled():
                    # Generate a one-time bootstrap admin token if env var wasn't explicitly set
                    generated = f"ot_admin_{secrets.token_urlsafe(24)}"
                    admin_hash = _hash_token(generated)
                    try:
                        self.bootstrap_note_path.write_text(
                            f"# Auto-generated OpenTerminal Gateway Admin Token (keep secret!)\n"
                            f"OPEN_TERMINAL_ADMIN_TOKEN={generated}\n",
                            encoding="utf-8",
                        )
                        os.chmod(self.bootstrap_note_path, 0o600)
                    except OSError:
                        pass
                store = {
                    "bootstrap_admin_hash": admin_hash,
                    "tokens": [],
                }
                self._atomic_write_json(self.tokens_path, store)

    def get_policy(self) -> dict[str, Any]:
        with _GATEWAY_LOCK:
            policy = self._load_json(self.policy_path)
            # Allow explicit env override if operator sets OPEN_TERMINAL_MIN_VERSION on Railway/Render
            env_min = os.getenv("OPEN_TERMINAL_MIN_VERSION", "").strip()
            env_latest = os.getenv("OPEN_TERMINAL_LATEST_VERSION", "").strip()
            env_url = os.getenv("OPEN_TERMINAL_DOWNLOAD_URL", "").strip()
            return {
                "min_required_version": policy.get("min_required_version") or env_min or self.engine_version,
                "latest_version": policy.get("latest_version") or env_latest or self.engine_version,
                "download_url": policy.get("download_url") or env_url or "",
                "release_notes": policy.get("release_notes") or "",
                "key_revision": int(policy.get("key_revision") or 1),
                "keys_updated_at": policy.get("keys_updated_at") or "",
                "updated_at": policy.get("updated_at") or "",
            }

    def update_policy(
        self,
        min_required_version: str | None = None,
        latest_version: str | None = None,
        download_url: str | None = None,
        release_notes: str | None = None,
    ) -> dict[str, Any]:
        with _GATEWAY_LOCK:
            policy = self.get_policy()
            if min_required_version is not None and min_required_version.strip():
                policy["min_required_version"] = min_required_version.strip().lstrip("vV")
            if latest_version is not None and latest_version.strip():
                policy["latest_version"] = latest_version.strip().lstrip("vV")
            if download_url is not None:
                policy["download_url"] = download_url.strip()
            if release_notes is not None:
                policy["release_notes"] = release_notes.strip()
            policy["updated_at"] = datetime.now(timezone.utc).isoformat()
            self._atomic_write_json(self.policy_path, policy)
            return policy

    def bump_key_revision(self) -> dict[str, Any]:
        """Increment key_revision whenever Admin adds/changes/removes an API key on the server."""
        with _GATEWAY_LOCK:
            policy = self.get_policy()
            now_iso = datetime.now(timezone.utc).isoformat()
            policy["key_revision"] = int(policy.get("key_revision") or 1) + 1
            policy["keys_updated_at"] = now_iso
            policy["updated_at"] = now_iso
            self._atomic_write_json(self.policy_path, policy)
            return policy

    def verify_token(self, raw_token: str | None) -> dict[str, Any] | None:
        """
        Verify an X-OpenTerminal-Token header.
        Returns identity dict: {user_id, role ('admin'|'member'), label, revoked} or None if invalid.
        """
        if not raw_token or not raw_token.strip():
            return None
        candidate = raw_token.strip()
        env_admin = os.getenv("OPEN_TERMINAL_ADMIN_TOKEN", "").strip()
        if env_admin and hmac.compare_digest(candidate, env_admin):
            return {
                "user_id": "admin",
                "role": "admin",
                "label": "Admin (Owner)",
                "revoked": False,
            }

        cand_hash = _hash_token(candidate)
        with _GATEWAY_LOCK:
            store = self._load_json(self.tokens_path)
            boot_hash = str(store.get("bootstrap_admin_hash") or "")
            if boot_hash and hmac.compare_digest(cand_hash, boot_hash):
                return {
                    "user_id": "admin",
                    "role": "admin",
                    "label": "Admin (Bootstrap)",
                    "revoked": False,
                }
            for item in store.get("tokens", []):
                stored_hash = str(item.get("token_hash") or "")
                if stored_hash and hmac.compare_digest(cand_hash, stored_hash):
                    return {
                        "user_id": str(item.get("user_id") or "member"),
                        "role": str(item.get("role") or "member"),
                        "label": str(item.get("label") or "Member"),
                        "revoked": bool(item.get("revoked", False)),
                    }
        return None

    def record_activity(self, user_id: str, app_version: str | None) -> None:
        """Update last_seen_at & last_app_version for friend tokens (throttled to avoid hot disk writes)."""
        if not user_id or user_id in ("admin", "local"):
            return
        now = time.time()
        clean_ver = (app_version or "").strip()
        with _GATEWAY_LOCK:
            store = self._load_json(self.tokens_path)
            changed = False
            for item in store.get("tokens", []):
                if item.get("user_id") == user_id:
                    prev_ver = str(item.get("last_app_version") or "")
                    last_flush = self._last_seen_flush.get(user_id, 0.0)
                    if clean_ver != prev_ver or (now - last_flush) >= 30.0:
                        item["last_seen_at"] = datetime.now(timezone.utc).isoformat()
                        if clean_ver:
                            item["last_app_version"] = clean_ver
                        self._last_seen_flush[user_id] = now
                        changed = True
                    break
            if changed:
                self._atomic_write_json(self.tokens_path, store)

    def create_invite_token(self, label: str, role: str = "member") -> dict[str, Any]:
        """Mint a new revocable friend invite code. Plaintext token is returned ONCE to the Admin."""
        clean_label = (label or "").strip()[:48] or "Friend Terminal"
        clean_role = "admin" if role == "admin" else "member"
        user_id = f"usr_{secrets.token_hex(6)}"
        raw_token = f"ot_{'adm' if clean_role == 'admin' else 'usr'}_{secrets.token_urlsafe(24)}"
        now_iso = datetime.now(timezone.utc).isoformat()

        record = {
            "user_id": user_id,
            "label": clean_label,
            "role": clean_role,
            "token_hash": _hash_token(raw_token),
            "token_prefix": f"{raw_token[:12]}…",
            "created_at": now_iso,
            "last_seen_at": None,
            "last_app_version": None,
            "revoked": False,
        }
        with _GATEWAY_LOCK:
            store = self._load_json(self.tokens_path)
            tokens = list(store.get("tokens", []))
            tokens.append(record)
            store["tokens"] = tokens
            self._atomic_write_json(self.tokens_path, store)

        return {
            "user_id": user_id,
            "label": clean_label,
            "role": clean_role,
            "token": raw_token,
            "token_prefix": record["token_prefix"],
            "created_at": now_iso,
        }

    def list_invite_tokens(self) -> list[dict[str, Any]]:
        """List all issued friend invite tokens (hashes stripped)."""
        with _GATEWAY_LOCK:
            store = self._load_json(self.tokens_path)
            out: list[dict[str, Any]] = []
            for item in store.get("tokens", []):
                out.append(
                    {
                        "user_id": item.get("user_id"),
                        "label": item.get("label"),
                        "role": item.get("role", "member"),
                        "token_prefix": item.get("token_prefix", "ot_…"),
                        "created_at": item.get("created_at"),
                        "last_seen_at": item.get("last_seen_at"),
                        "last_app_version": item.get("last_app_version"),
                        "revoked": bool(item.get("revoked", False)),
                    }
                )
            return out

    def revoke_invite_token(self, user_id: str) -> dict[str, Any]:
        with _GATEWAY_LOCK:
            store = self._load_json(self.tokens_path)
            found = False
            for item in store.get("tokens", []):
                if item.get("user_id") == user_id:
                    item["revoked"] = True
                    item["revoked_at"] = datetime.now(timezone.utc).isoformat()
                    found = True
                    break
            if not found:
                raise KeyError(f"Invite token '{user_id}' not found")
            self._atomic_write_json(self.tokens_path, store)
            return {"user_id": user_id, "revoked": True}

    def get_public_status(self, client_version: str | None = None, raw_token: str | None = None) -> dict[str, Any]:
        """Public health/version manifest so desktop clients can check update status & auth role on boot."""
        gateway_on = is_gateway_mode_enabled()
        policy = self.get_policy()
        update_req = gateway_on and bool(client_version) and is_version_outdated(
            client_version, policy["min_required_version"]
        )

        role = "local"
        user_id = "local"
        user_label = "Local Workstation"
        authenticated = not gateway_on
        token_revoked = False

        if gateway_on:
            ident = self.verify_token(raw_token)
            if ident is not None:
                if ident["revoked"]:
                    token_revoked = True
                    authenticated = False
                else:
                    authenticated = True
                    role = ident["role"]
                    user_id = ident["user_id"]
                    user_label = ident["label"]

        return {
            "gateway_mode": gateway_on,
            "engine_version": self.engine_version,
            "min_required_version": policy["min_required_version"],
            "latest_version": policy["latest_version"],
            "download_url": policy["download_url"],
            "release_notes": policy["release_notes"],
            "key_revision": policy["key_revision"],
            "keys_updated_at": policy["keys_updated_at"],
            "update_required": update_req,
            "auth_required": gateway_on and not authenticated,
            "token_revoked": token_revoked,
            "authenticated": authenticated,
            "role": role,
            "user_id": user_id,
            "user_label": user_label,
        }
