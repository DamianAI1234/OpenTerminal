"""Two-Tier In-Memory + DuckDB Stale-While-Revalidate (SWR) Snapshot Cache."""

from __future__ import annotations

import threading
import time
from typing import Any, Callable

from app.db.warehouse import WarehouseManager


class SwrSnapshotCache:
    """
    Provides instant (<5ms) responses via RAM + DuckDB snapshot cache.
    - Fresh hit (age <= ttl_sec): returns immediately.
    - Stale hit (age > ttl_sec): returns cached payload immediately AND refreshes once in background.
    - Cold miss: executes producer synchronously, caches in RAM + DuckDB, and returns.
    """

    def __init__(self, warehouse: WarehouseManager) -> None:
        self.warehouse = warehouse
        self._mem: dict[str, tuple[float, dict[str, Any]]] = {}
        self._in_flight: set[str] = set()
        self._gen: dict[str, int] = {}
        self._lock = threading.Lock()
        self._key_locks: dict[str, threading.Lock] = {}

    def _get_key_lock(self, key: str) -> threading.Lock:
        with self._lock:
            kl = self._key_locks.get(key)
            if kl is None:
                kl = threading.Lock()
                self._key_locks[key] = kl
            return kl

    def _refresh_background(self, key: str, producer: Callable[[], dict[str, Any]]) -> None:
        with self._lock:
            if key in self._in_flight:
                return
            self._in_flight.add(key)
            gen_at_start = self._gen.get(key, 0)

        def _worker() -> None:
            try:
                data = producer()
                if data is not None:
                    now = time.monotonic()
                    should_persist = False
                    with self._lock:
                        if self._gen.get(key, 0) == gen_at_start:
                            self._mem[key] = (now, data)
                            should_persist = True
                    if should_persist:
                        self.warehouse.put_snapshot(key, data)
            except Exception:
                pass
            finally:
                with self._lock:
                    self._in_flight.discard(key)

        t = threading.Thread(target=_worker, name=f"swr-{key[:24]}", daemon=True)
        t.start()

    def get_or_compute(
        self,
        key: str,
        ttl_sec: int,
        producer: Callable[[], dict[str, Any]],
        force: bool = False,
        max_stale_sec: int = 86400 * 7,
    ) -> dict[str, Any]:
        if not force:
            # 1. Instant RAM lookup
            with self._lock:
                mem_entry = self._mem.get(key)
            if mem_entry is not None:
                ts, payload = mem_entry
                age = time.monotonic() - ts
                if age <= ttl_sec:
                    return payload
                if age <= max_stale_sec:
                    self._refresh_background(key, producer)
                    return payload

            # 2. Persistent DuckDB lookup (instant across app restarts!)
            disk = self.warehouse.get_snapshot(key)
            if disk is not None:
                payload, age_sec = disk
                with self._lock:
                    self._mem[key] = (time.monotonic() - age_sec, payload)
                if age_sec <= ttl_sec:
                    return payload
                if age_sec <= max_stale_sec:
                    self._refresh_background(key, producer)
                    return payload

        # 3. Cold miss or forced refresh — single-flight per key to prevent duplicate upstream storms
        key_lock = self._get_key_lock(key)
        with key_lock:
            if not force:
                with self._lock:
                    mem_entry = self._mem.get(key)
                if mem_entry is not None and (time.monotonic() - mem_entry[0]) <= max_stale_sec:
                    return mem_entry[1]
            try:
                data = producer()
            except Exception:
                # Stale-on-error fallback from RAM or DuckDB if upstream temporarily fails
                with self._lock:
                    fallback_mem = self._mem.get(key)
                if fallback_mem is not None:
                    return fallback_mem[1]
                disk_fb = self.warehouse.get_snapshot(key)
                if disk_fb is not None:
                    return disk_fb[0]
                raise
            with self._lock:
                self._mem[key] = (time.monotonic(), data)
            try:
                self.warehouse.put_snapshot(key, data)
            except Exception:
                pass
            return data

    def put(self, key: str, data: dict[str, Any]) -> None:
        """Atomically store fresh payload in RAM + DuckDB and bump generation so stale refreshes cannot overwrite it."""
        with self._lock:
            self._gen[key] = self._gen.get(key, 0) + 1
            self._mem[key] = (time.monotonic(), data)
        try:
            self.warehouse.put_snapshot(key, data)
        except Exception:
            pass

    def invalidate(self, key: str) -> None:
        with self._lock:
            self._gen[key] = self._gen.get(key, 0) + 1
            self._mem.pop(key, None)
        try:
            with self.warehouse.connection() as con:
                con.execute("DELETE FROM api_snapshot_cache WHERE cache_key = ?", [key])
        except Exception:
            pass

    def invalidate_prefix(self, prefix: str) -> None:
        with self._lock:
            matching = [k for k in list(self._mem.keys()) if k.startswith(prefix)]
            for k in matching:
                self._gen[k] = self._gen.get(k, 0) + 1
                self._mem.pop(k, None)
            for k in list(self._in_flight):
                if k.startswith(prefix):
                    self._gen[k] = self._gen.get(k, 0) + 1
        try:
            with self.warehouse.connection() as con:
                con.execute("DELETE FROM api_snapshot_cache WHERE cache_key LIKE ?", [f"{prefix}%"])
        except Exception:
            pass
