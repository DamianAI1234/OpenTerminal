"""Single-Pass SEC Footnote Intelligence Synthesizer, Line-Item Dollar Bridge & Local Cache.

Distills an extracted 10-K / 10-Q Footnote bundle + 3-Statement XBRL snapshot into:
  1. Executive Brief & Capital Allocation Stance
  2. Money-Flow Pillars (Revenue Sources, Spending/CapEx, Debt & Commitments)
  3. Accounting Quality & Forensic Hidden-Move Scanner
  4. Prior-Filing Diff Synthesis ("What Changed vs. Last Year")
  5. Per-Note Digestible 3-Layer Summaries
  6. Pre-built Line-Item Explanations with +/- Dollar Bridges & 3-Statement Ripples

Uses a SINGLE structured JSON LLM call routed to the fastest/lowest-cost configured
provider (~$0.00–$0.01 per filing) and caches permanently in DuckDB by SEC accession.
"""

from __future__ import annotations

import json
import os
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any

import requests

from app.db.warehouse import WarehouseManager

INTEL_SCHEMA_VERSION = 2

_CORE_LINE_ITEM_KEYS: tuple[str, ...] = (
    "total_revenue",
    "cost_of_revenue",
    "gross_profit",
    "rd_expense",
    "sga_expense",
    "restructuring_charges",
    "operating_expense",
    "operating_income",
    "da_expense",
    "interest_expense",
    "tax_provision",
    "net_income",
    "total_cash",
    "receivables",
    "inventory",
    "net_ppe",
    "goodwill",
    "intangible_assets",
    "deferred_rev_curr",
    "long_term_debt",
    "total_debt",
    "lease_liab_noncurr",
    "stockholders_equity",
    "operating_cf",
    "sbc",
    "capex",
    "acquisitions",
    "debt_issued",
    "debt_repaid",
    "buybacks",
    "dividends_paid",
    "free_cf",
)

_KEY_METRICS_FOR_PROMPT: set[str] = set(_CORE_LINE_ITEM_KEYS) | {
    "gross_margin_pct",
    "operating_margin_pct",
    "effective_tax_rate_pct",
    "diluted_eps",
    "diluted_shares_m",
    "short_term_debt",
    "net_debt",
    "deferred_rev_noncurr",
    "operating_lease_assets",
    "accrued_liabilities",
    "fcf_conversion_pct",
}


def _intel_cache_key(cik: str, accession: str) -> str:
    return f"sec:footnotes:intel:v{INTEL_SCHEMA_VERSION}:{cik}:{accession}"


def get_cached_intelligence(warehouse: WarehouseManager, cik: str, accession: str) -> dict[str, Any] | None:
    if not cik or not accession:
        return None
    cached = warehouse.get_snapshot(_intel_cache_key(cik, accession))
    if cached is not None and isinstance(cached[0], dict) and cached[0].get("executive_brief"):
        return cached[0]
    return None


def save_cached_intelligence(warehouse: WarehouseManager, cik: str, accession: str, payload: dict[str, Any]) -> None:
    if not cik or not accession or not isinstance(payload, dict):
        return
    warehouse.put_snapshot(_intel_cache_key(cik, accession), payload)


def _fmt_m(val: float | None, unit_kind: str = "USD_M") -> str:
    if val is None:
        return "N/A"
    if unit_kind == "PCT":
        return f"{val:.1f}%"
    if unit_kind == "PER_SHARE":
        return f"${val:.2f}"
    if unit_kind == "SHARES_M":
        return f"{val:,.1f}M"
    if unit_kind == "RATIO_X":
        return f"{val:.2f}x"
    av = abs(val)
    sign = "-" if val < 0 else ""
    if av >= 1000.0:
        return f"{sign}${av / 1000.0:.2f}B"
    return f"{sign}${av:,.1f}M"


def _fmt_delta_m(delta: float | None, unit_kind: str = "USD_M") -> str:
    if delta is None:
        return "N/A"
    sign = "+" if delta >= 0 else "-"
    av = abs(delta)
    if unit_kind == "PCT":
        return f"{sign}{av:.1f}pp"
    if unit_kind == "PER_SHARE":
        return f"{sign}${av:.2f}"
    if unit_kind == "SHARES_M":
        return f"{sign}{av:,.1f}M"
    if av >= 1000.0:
        return f"{sign}${av / 1000.0:.2f}B"
    return f"{sign}${av:,.1f}M"


def build_statement_snapshot(
    sec_3stmt_bundle: dict[str, Any] | None,
    prefer_quarterly: bool = False,
) -> dict[str, dict[str, Any]]:
    """
    Build a compact dict of {row_key: {statement, label, unit_kind, latest_period, prior_period,
    latest_val, prior_val, delta_val, yoy_pct}} directly from OpenTerminal's SEC 3-Statement bundle.
    """
    if not isinstance(sec_3stmt_bundle, dict):
        return {}
    stmts = sec_3stmt_bundle.get("statements") or {}
    freq_key = "quarterly" if prefer_quarterly else "annual"
    freq_block = stmts.get(freq_key) or stmts.get("annual") or {}
    out: dict[str, dict[str, Any]] = {}

    for stmt_kind in ("income", "balance", "cashflow"):
        mat = freq_block.get(stmt_kind) or {}
        periods: list[str] = list(mat.get("periods") or [])
        if not periods:
            continue
        p0 = periods[0]
        p1 = periods[1] if len(periods) > 1 else None
        for row in mat.get("rows") or []:
            rk = str(row.get("key") or "")
            if not rk:
                continue
            vals = row.get("values") or {}
            yoy = row.get("yoy") or {}
            v0 = vals.get(p0)
            v1 = vals.get(p1) if p1 else None
            if v0 is None and v1 is None:
                continue
            delta = round(float(v0) - float(v1), 2) if (v0 is not None and v1 is not None) else None
            y0 = yoy.get(p0)
            out[rk] = {
                "statement": stmt_kind.upper(),
                "label": str(row.get("label") or rk),
                "unit_kind": str(row.get("unit_kind") or "USD_M"),
                "latest_period": p0,
                "prior_period": p1,
                "latest_val": float(v0) if v0 is not None else None,
                "prior_val": float(v1) if v1 is not None else None,
                "delta_val": delta,
                "yoy_pct": float(y0) if y0 is not None else None,
            }
    return out


def _render_compact_table_md(table: dict[str, Any], max_rows: int = 12) -> str:
    headers = table.get("headers") or []
    rows = (table.get("rows") or [])[:max_rows]
    if not headers or not rows:
        return ""
    unit = f" ({table['unit_hint']})" if table.get("unit_hint") else ""
    lines = [f"| {' | '.join(headers)} |{unit}"]
    for r in rows:
        padded = r + [""] * max(0, len(headers) - len(r))
        lines.append("| " + " | ".join(padded[: len(headers)]) + " |")
    return "\n".join(lines)


def _build_compact_filing_prompt_context(
    extracted: dict[str, Any],
    stmt_snapshot: dict[str, dict[str, Any]],
    char_budget: int = 44_000,
) -> str:
    """Distill a 150-page SEC filing into ~12k–16k high-signal tokens for 1-pass JSON synthesis."""
    sym = extracted.get("symbol", "")
    entity = extracted.get("entity_name", sym)
    af = extracted.get("active_filing") or {}
    diff = extracted.get("filing_diff") or {}
    notes: list[dict[str, Any]] = list(extracted.get("notes") or [])

    parts: list[str] = [
        f"COMPANY: {entity} ({sym}) | CIK: {extracted.get('cik')}",
        f"ACTIVE FILING: {af.get('label', af.get('form', '10-K'))} | Filed: {af.get('filing_date')} | Period End: {af.get('report_date')}",
        "",
    ]

    # 1. Verified 3-Statement Figures & YoY Deltas (so every dollar bridge reconciles cleanly)
    if stmt_snapshot:
        parts.append("=== VERIFIED 3-STATEMENT SNAPSHOT (Latest vs Prior Period, $ Millions unless noted) ===")
        for rk in _CORE_LINE_ITEM_KEYS:
            item = stmt_snapshot.get(rk)
            if not item or item.get("latest_val") is None:
                continue
            uk = item["unit_kind"]
            parts.append(
                f"- [{item['statement']}] {rk} ({item['label']}): "
                f"{item['latest_period']}={_fmt_m(item['latest_val'], uk)} | "
                f"{item['prior_period'] or 'Prior'}={_fmt_m(item['prior_val'], uk)} | "
                f"Delta={_fmt_delta_m(item['delta_val'], uk)}"
                + (f" ({item['yoy_pct']:+.1f}%)" if item.get("yoy_pct") is not None else "")
            )
        # Add margin / tax / EPS extras
        for rk in ("gross_margin_pct", "operating_margin_pct", "effective_tax_rate_pct", "diluted_eps", "diluted_shares_m", "net_debt"):
            item = stmt_snapshot.get(rk)
            if not item or item.get("latest_val") is None:
                continue
            uk = item["unit_kind"]
            parts.append(
                f"- [{item['statement']}] {rk} ({item['label']}): "
                f"{_fmt_m(item['latest_val'], uk)} (Prior {_fmt_m(item['prior_val'], uk)}, Δ {_fmt_delta_m(item['delta_val'], uk)})"
            )
        parts.append("")

    # 2. Prior-Filing Note Diff
    if diff.get("available"):
        prior_lbl = (diff.get("prior_filing") or {}).get("label", "Prior 10-K")
        added = [f"{n['note_id']} {n['title']}" for n in (diff.get("added_notes") or [])]
        removed = [f"{n['note_id']} {n['title']}" for n in (diff.get("removed_notes") or [])]
        parts.append(f"=== FOOTNOTE STRUCTURE DIFF vs {prior_lbl} ===")
        parts.append(f"New/Added Notes: {', '.join(added) if added else 'None'}")
        parts.append(f"Removed Notes: {', '.join(removed) if removed else 'None'}")
        parts.append("")

    # 3. High-Signal Distilled Notes (prioritized by financial materiality)
    ranked_notes = sorted(notes, key=lambda n: (-int(n.get("priority", 50)), int(n.get("position", 999))))
    selected_notes = ranked_notes[:16]
    selected_notes.sort(key=lambda n: int(n.get("position", 999)))

    parts.append("=== DISTILLED FINANCIAL STATEMENT FOOTNOTES ===")
    used_chars = sum(len(p) + 1 for p in parts)
    remaining_notes = len(selected_notes)

    for note in selected_notes:
        per_note_budget = max(1400, (char_budget - used_chars) // max(1, remaining_notes))
        remaining_notes -= 1
        nid = note["note_id"]
        mapped = ", ".join((note.get("mapped_rows") or [])[:8])
        unit_s = f" | Units: {note['unit_hint']}" if note.get("unit_hint") else ""
        header = f"\n### [{nid}] {note['title']} ({note.get('category_label', 'Note')}{unit_s})"
        if mapped:
            header += f"\nLinked Statement Rows: {mapped}"

        body_chunks = [header]
        highlights: list[str] = list(note.get("highlights") or [])
        if highlights:
            body_chunks.append("Key Disclosures:")
            for h in highlights[:7]:
                body_chunks.append(f"  * {h}")
        elif note.get("excerpt"):
            body_chunks.append(note["excerpt"][:1100])

        tables: list[dict[str, Any]] = list(note.get("tables") or [])
        for t_idx, tbl in enumerate(tables[:2]):
            md = _render_compact_table_md(tbl, max_rows=10)
            if md:
                body_chunks.append(f"Table {t_idx + 1}:\n{md}")

        block = "\n".join(body_chunks)
        if len(block) > per_note_budget:
            block = block[: per_note_budget - 16] + "\n...[truncated]"

        if used_chars + len(block) > char_budget:
            break
        parts.append(block)
        used_chars += len(block) + 1

    return "\n".join(parts)


def _extract_json_object(raw_text: str) -> dict[str, Any] | None:
    if not raw_text:
        return None
    s = raw_text.strip()
    # Strip markdown code fences if present
    if s.startswith("```"):
        s = re.sub(r"^```(?:json)?\s*", "", s, flags=re.IGNORECASE)
        s = re.sub(r"\s*```$", "", s)
    try:
        parsed = json.loads(s)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    # Fallback: locate outermost {...}
    start = s.find("{")
    end = s.rfind("}")
    if start >= 0 and end > start:
        try:
            parsed = json.loads(s[start : end + 1])
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass
    return None


def _pick_fast_ai_providers(preferred: str = "AUTO") -> list[tuple[str, str]]:
    """
    Order configured AI providers from lowest-cost / fastest structured JSON synthesis upward
    so automatic filing synthesis runs for ~$0.00–$0.01 per company.
    """
    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    groq_key = os.getenv("GROQ_API_KEY", "").strip()
    openai_key = os.getenv("OPENAI_API_KEY", "").strip()
    anthropic_key = os.getenv("ANTHROPIC_API_KEY", "").strip()
    ollama_model = os.getenv("OLLAMA_MODEL", "").strip()

    candidates: list[tuple[str, str]] = []
    pref = preferred.strip().upper()

    all_ordered = [
        ("GEMINI", gemini_key),
        ("GROQ", groq_key),
        ("OPENAI", openai_key),
        ("ANTHROPIC", anthropic_key),
        ("OLLAMA", ollama_model),
    ]
    if pref != "AUTO":
        for name, val in all_ordered:
            if name == pref and val:
                candidates.append((name, val))
    for name, val in all_ordered:
        if val and all(c[0] != name for c in candidates):
            candidates.append((name, val))
    return candidates


def _invoke_json_llm(
    system_prompt: str,
    user_prompt: str,
    preferred_provider: str = "AUTO",
    max_tokens: int = 8000,
    timeout_sec: int = 75,
) -> tuple[dict[str, Any] | None, str, str]:
    """Call the best available fast LLM and return (parsed_json_dict, provider_name, model_name)."""
    candidates = _pick_fast_ai_providers(preferred_provider)
    ollama_url = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").strip()

    for provider, credential in candidates:
        try:
            if provider == "GEMINI":
                for model_name in ("gemini-2.5-flash", "gemini-2.0-flash"):
                    gen_cfg: dict[str, Any] = {
                        "responseMimeType": "application/json",
                        "temperature": 0.15,
                        "maxOutputTokens": max_tokens,
                    }
                    if "2.5" in model_name:
                        gen_cfg["thinkingConfig"] = {"thinkingBudget": 0}
                    resp = requests.post(
                        f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={credential}",
                        json={
                            "system_instruction": {"parts": [{"text": system_prompt}]},
                            "contents": [{"parts": [{"text": user_prompt}]}],
                            "generationConfig": gen_cfg,
                        },
                        timeout=timeout_sec,
                    )
                    if resp.status_code == 404:
                        continue
                    resp.raise_for_status()
                    text = resp.json()["candidates"][0]["content"]["parts"][0]["text"]
                    parsed = _extract_json_object(text)
                    if parsed:
                        return parsed, "GEMINI", model_name

            elif provider == "GROQ":
                # Keep Groq prompts well under free-tier request token cap
                trimmed_user = user_prompt[:24_000]
                model_name = "llama-3.3-70b-versatile"
                resp = requests.post(
                    "https://api.groq.com/openai/v1/chat/completions",
                    headers={"Authorization": f"Bearer {credential}", "Content-Type": "application/json"},
                    json={
                        "model": model_name,
                        "temperature": 0.15,
                        "max_tokens": min(max_tokens, 6000),
                        "response_format": {"type": "json_object"},
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": trimmed_user},
                        ],
                    },
                    timeout=timeout_sec,
                )
                resp.raise_for_status()
                text = resp.json()["choices"][0]["message"]["content"]
                parsed = _extract_json_object(text)
                if parsed:
                    return parsed, "GROQ", model_name

            elif provider == "OPENAI":
                model_name = "gpt-4o-mini"
                resp = requests.post(
                    "https://api.openai.com/v1/chat/completions",
                    headers={"Authorization": f"Bearer {credential}", "Content-Type": "application/json"},
                    json={
                        "model": model_name,
                        "temperature": 0.15,
                        "max_tokens": max_tokens,
                        "response_format": {"type": "json_object"},
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                        ],
                    },
                    timeout=timeout_sec,
                )
                resp.raise_for_status()
                text = resp.json()["choices"][0]["message"]["content"]
                parsed = _extract_json_object(text)
                if parsed:
                    return parsed, "OPENAI", model_name

            elif provider == "ANTHROPIC":
                for model_name in ("claude-haiku-4-5-20251001", "claude-sonnet-4-6", "claude-sonnet-4-5-20250929"):
                    resp = requests.post(
                        "https://api.anthropic.com/v1/messages",
                        headers={
                            "x-api-key": credential,
                            "anthropic-version": "2023-06-01",
                            "content-type": "application/json",
                        },
                        json={
                            "model": model_name,
                            "max_tokens": min(max_tokens, 8192),
                            "temperature": 0.15,
                            "system": system_prompt,
                            "messages": [
                                {"role": "user", "content": user_prompt},
                                {"role": "assistant", "content": "{"},
                            ],
                        },
                        timeout=timeout_sec,
                    )
                    if resp.status_code == 404:
                        continue
                    resp.raise_for_status()
                    text = "{" + resp.json()["content"][0]["text"]
                    parsed = _extract_json_object(text)
                    if parsed:
                        return parsed, "ANTHROPIC", model_name

            elif provider == "OLLAMA":
                resp = requests.post(
                    f"{ollama_url.rstrip('/')}/api/chat",
                    json={
                        "model": credential,
                        "stream": False,
                        "format": "json",
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt[:24_000]},
                        ],
                    },
                    timeout=75,
                )
                resp.raise_for_status()
                text = resp.json()["message"]["content"]
                parsed = _extract_json_object(text)
                if parsed:
                    return parsed, "OLLAMA", credential
        except Exception:
            continue

    return None, "QUANT_LOCAL", "deterministic-sec-footnotes-v1"


def _build_deterministic_fallback_intelligence(
    extracted: dict[str, Any],
    stmt_snapshot: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    """
    Zero-AI deterministic Footnote Intelligence brief built straight from verified SEC tables,
    high-signal sentences, XBRL 2-year deltas, and forensic pattern scanners.
    Guarantees the UI is always rich and reconciled even offline or without an AI quota.
    """
    sym = extracted.get("symbol", "")
    entity = extracted.get("entity_name", sym)
    af = extracted.get("active_filing") or {}
    notes: list[dict[str, Any]] = list(extracted.get("notes") or [])
    row_note_map: dict[str, list[dict[str, Any]]] = extracted.get("row_note_map") or {}
    diff = extracted.get("filing_diff") or {}

    rev = stmt_snapshot.get("total_revenue")
    opinc = stmt_snapshot.get("operating_income")
    capex = stmt_snapshot.get("capex")
    sbc = stmt_snapshot.get("sbc")
    ocf = stmt_snapshot.get("operating_cf")
    debt = stmt_snapshot.get("total_debt") or stmt_snapshot.get("long_term_debt")
    buybacks = stmt_snapshot.get("buybacks")

    # Infer capital allocation stance deterministically
    stance = "BALANCED_COMPOUNDER"
    if capex and rev and capex.get("latest_val") and rev.get("latest_val"):
        if abs(capex["latest_val"]) / max(1.0, abs(rev["latest_val"])) >= 0.14:
            stance = "AGGRESSIVE_GROWTH"
    if stance == "BALANCED_COMPOUNDER" and buybacks and ocf and buybacks.get("latest_val") and ocf.get("latest_val"):
        if abs(buybacks["latest_val"]) / max(1.0, abs(ocf["latest_val"])) >= 0.45:
            stance = "CASH_RETURN"

    summary_bits: list[str] = [
        f"Extracted {len(notes)} official SEC footnotes from {entity}'s {af.get('label', 'filing')} (filed {af.get('filing_date', 'N/A')})."
    ]
    if rev and rev.get("latest_val") is not None:
        summary_bits.append(
            f"Revenue reached {_fmt_m(rev['latest_val'])} ({_fmt_delta_m(rev.get('delta_val'))} vs prior period)"
            + (f" with operating income of {_fmt_m(opinc['latest_val'])}." if opinc and opinc.get("latest_val") is not None else ".")
        )
    if capex and capex.get("latest_val") is not None:
        summary_bits.append(f"Capital expenditures totaled {_fmt_m(abs(capex['latest_val']))} ({_fmt_delta_m(capex.get('delta_val'))} YoY).")

    # Forensic regex scanner across extracted note highlights
    flags: list[dict[str, Any]] = []
    for n in notes:
        blob = " ".join(n.get("highlights") or [])
        low = blob.lower()
        nid = n["note_id"]
        if any(p in low for p in ("useful life", "useful lives", "change in estimate")) and len(flags) < 6:
            flags.append(
                {
                    "severity": "HIGH",
                    "category": "POLICY_SHIFT",
                    "title": f"Depreciation / Useful-Life Disclosure ({n['title']})",
                    "dollar_impact": "Check EBIT & D&A",
                    "explanation": next((h for h in (n.get("highlights") or []) if "useful li" in h.lower() or "estimate" in h.lower()), blob[:240]),
                    "affected_rows": ["da_expense", "operating_income", "net_ppe"],
                    "note_ref": nid,
                }
            )
        if any(p in low for p in ("purchase commitment", "purchase obligation", "unconditional purchase")) and len(flags) < 6:
            flags.append(
                {
                    "severity": "MEDIUM",
                    "category": "OFF_BALANCE_SHEET",
                    "title": f"Off-Balance-Sheet Purchase Commitments ({n['title']})",
                    "dollar_impact": "Future Cash Obligation",
                    "explanation": next((h for h in (n.get("highlights") or []) if "purchase" in h.lower() or "commitment" in h.lower()), blob[:240]),
                    "affected_rows": ["capex", "inventory", "free_cf"],
                    "note_ref": nid,
                }
            )
        if any(p in low for p in ("concentration", "single customer", "accounted for")) and "%" in blob and len(flags) < 6:
            flags.append(
                {
                    "severity": "WATCH",
                    "category": "CONCENTRATION",
                    "title": f"Customer / Revenue Concentration ({n['title']})",
                    "dollar_impact": "Concentration Risk",
                    "explanation": next((h for h in (n.get("highlights") or []) if "%" in h and any(w in h.lower() for w in ("customer", "concentration", "accounted"))), blob[:240]),
                    "affected_rows": ["total_revenue", "receivables"],
                    "note_ref": nid,
                }
            )
        if n.get("category") == "RESTRUCTURING_LEGAL" and len(flags) < 6:
            flags.append(
                {
                    "severity": "MEDIUM",
                    "category": "ONE_TIME",
                    "title": f"Restructuring / Special Charge Disclosure ({n['title']})",
                    "dollar_impact": "Operating Margin Noise",
                    "explanation": (n.get("highlights") or [n.get("excerpt", "")])[0][:260],
                    "affected_rows": ["restructuring_charges", "operating_expense", "operating_income"],
                    "note_ref": nid,
                }
            )

    if sbc and ocf and sbc.get("latest_val") and ocf.get("latest_val") and ocf["latest_val"] > 0:
        sbc_pct = abs(sbc["latest_val"]) / ocf["latest_val"] * 100.0
        if sbc_pct >= 12.0:
            flags.append(
                {
                    "severity": "WATCH" if sbc_pct < 25 else "MEDIUM",
                    "category": "DILUTION",
                    "title": "Stock-Based Compensation Share of Operating Cash Flow",
                    "dollar_impact": f"{_fmt_m(sbc['latest_val'])} ({sbc_pct:.1f}% of OCF)",
                    "explanation": f"Non-cash stock-based compensation accounts for {sbc_pct:.1f}% of operating cash flow; compare against share repurchases to gauge true economic FCF.",
                    "affected_rows": ["sbc", "operating_cf", "diluted_shares_m"],
                    "note_ref": (row_note_map.get("sbc") or [{}])[0].get("note_id", ""),
                }
            )

    # What changed from prior 10-K diff
    what_changed: list[dict[str, Any]] = []
    for a in (diff.get("added_notes") or [])[:5]:
        what_changed.append(
            {
                "change_type": "NEW_NOTE",
                "title": f"New Footnote Added: {a['title']}",
                "summary": f"{a['note_id']} ({a['title']}) did not appear in the prior-year 10-K index.",
                "dollar_impact": "New Disclosure",
                "note_ref": a["note_id"],
            }
        )
    for r in (diff.get("removed_notes") or [])[:4]:
        what_changed.append(
            {
                "change_type": "REMOVED_NOTE",
                "title": f"Prior Note Removed/Merged: {r['title']}",
                "summary": f"Previously reported as {r['note_id']} in prior filing.",
                "dollar_impact": "Removed",
                "note_ref": "",
            }
        )

    # Per-note deterministic summaries
    note_summaries: dict[str, dict[str, Any]] = {}
    for n in notes:
        hl = n.get("highlights") or []
        note_summaries[n["note_id"]] = {
            "tldr": hl[0][:280] if hl else (n.get("excerpt") or f"Official SEC disclosure for {n['title']}.")[:280],
            "why_it_matters": hl[1][:240] if len(hl) > 1 else f"Directly backs {', '.join((n.get('mapped_rows') or ['key financial statement lines'])[:4])}.",
            "money_moves": [],
            "red_flags": [],
        }

    # Per-line-item deterministic explanations for core populated lines
    line_item_explanations: dict[str, dict[str, Any]] = {}
    for rk, snap in stmt_snapshot.items():
        if rk not in _KEY_METRICS_FOR_PROMPT:
            continue
        paired = row_note_map.get(rk) or []
        note_refs = [p["note_id"] for p in paired]
        uk = snap["unit_kind"]
        delta_txt = _fmt_delta_m(snap.get("delta_val"), uk)
        yoy_txt = f" ({snap['yoy_pct']:+.1f}%)" if snap.get("yoy_pct") is not None else ""
        primary_hl = ""
        if paired:
            first_note = next((n for n in notes if n["note_id"] == paired[0]["note_id"]), None)
            if first_note and first_note.get("highlights"):
                primary_hl = " " + first_note["highlights"][0][:220]

        paired_lbl = ", ".join(f"{p['note_id']} ({p['title']})" for p in paired[:2])
        line_item_explanations[rk] = {
            "what_and_why": (
                f"{snap['label']} stood at {_fmt_m(snap['latest_val'], uk)} in {snap['latest_period']} "
                f"(vs {_fmt_m(snap['prior_val'], uk)} in {snap['prior_period'] or 'prior period'}, change {delta_txt}{yoy_txt})."
                f"{primary_hl}"
            ).strip(),
            "inference": (
                f"Backed by {paired_lbl}. "
                "Inspect the extracted SEC schedules below or click AI Deep-Dive for narrative synthesis."
                if paired
                else "Derived from official SEC EDGAR US-GAAP XBRL companyfacts."
            ),
            "dollar_bridge": [
                {
                    "label": f"Prior Period ({snap['prior_period'] or 'Prior'})",
                    "amount": _fmt_m(snap.get("prior_val"), uk),
                    "direction": "NEUTRAL",
                    "detail": "Prior reported SEC baseline",
                    "note_ref": note_refs[0] if note_refs else "",
                },
                {
                    "label": "Period-over-Period Net Change",
                    "amount": delta_txt,
                    "direction": "ADD" if (snap.get("delta_val") or 0) >= 0 else "SUBTRACT",
                    "detail": f"Reported YoY shift{yoy_txt}",
                    "note_ref": note_refs[0] if note_refs else "",
                },
            ]
            if snap.get("prior_val") is not None
            else [],
            "three_statement_ripple": [],
            "note_refs": note_refs,
        }

    def _pillar_drivers(keys: tuple[str, ...]) -> list[dict[str, Any]]:
        out_d: list[dict[str, Any]] = []
        for k in keys:
            s = stmt_snapshot.get(k)
            if not s or s.get("latest_val") is None:
                continue
            refs = row_note_map.get(k) or []
            out_d.append(
                {
                    "label": s["label"],
                    "amount": _fmt_m(s["latest_val"], s["unit_kind"]),
                    "direction": "ADD" if (s.get("delta_val") or 0) >= 0 else "SUBTRACT",
                    "why": f"{_fmt_delta_m(s.get('delta_val'), s['unit_kind'])} vs prior period",
                    "note_ref": refs[0]["note_id"] if refs else "",
                }
            )
        return out_d

    return {
        "schema_version": INTEL_SCHEMA_VERSION,
        "is_ai_generated": False,
        "provider": "QUANT_LOCAL",
        "model": "deterministic-sec-footnotes-v1",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "executive_brief": {
            "headline": f"{entity} ({sym}) — Verified SEC {af.get('label', '10-K')} Footnote Breakdown",
            "story_summary": " ".join(summary_bits),
            "capital_allocation_stance": stance,
            "key_takeaways": [
                {
                    "theme": "REVENUE",
                    "title": "Top-Line & Margin Pulse",
                    "summary": f"Revenue {_fmt_m(rev['latest_val']) if rev else 'N/A'} ({_fmt_delta_m(rev.get('delta_val')) if rev else 'N/A'}); Operating Income {_fmt_m(opinc['latest_val']) if opinc else 'N/A'}.",
                    "dollar_impact": _fmt_delta_m(rev.get("delta_val")) if rev else "",
                    "note_refs": [p["note_id"] for p in (row_note_map.get("total_revenue") or [])[:2]],
                },
                {
                    "theme": "SPENDING",
                    "title": "Capital & R&D Investment",
                    "summary": f"CapEx {_fmt_m(abs(capex['latest_val'])) if capex and capex.get('latest_val') is not None else 'N/A'}; SBC {_fmt_m(sbc['latest_val']) if sbc and sbc.get('latest_val') is not None else 'N/A'}.",
                    "dollar_impact": _fmt_m(abs(capex["latest_val"])) if capex and capex.get("latest_val") is not None else "",
                    "note_refs": [p["note_id"] for p in (row_note_map.get("capex") or [])[:2]],
                },
                {
                    "theme": "DEBT",
                    "title": "Balance Sheet & Leverage",
                    "summary": f"Total Debt {_fmt_m(debt['latest_val']) if debt and debt.get('latest_val') is not None else 'N/A'} backed by SEC Debt & Commitment schedules.",
                    "dollar_impact": _fmt_m(debt["latest_val"]) if debt and debt.get("latest_val") is not None else "",
                    "note_refs": [p["note_id"] for p in (row_note_map.get("long_term_debt") or [])[:2]],
                },
            ],
        },
        "money_flow_pillars": {
            "where_revenue_comes_from": {
                "summary": "Verified SEC revenue, gross profit, and deferred revenue movements paired to Revenue & Segment footnotes.",
                "drivers": _pillar_drivers(("total_revenue", "gross_profit", "deferred_rev_curr")),
            },
            "where_money_is_spent": {
                "summary": "Operating investment across R&D, SG&A, CapEx, acquisitions, and stock-based compensation.",
                "drivers": _pillar_drivers(("rd_expense", "capex", "sbc", "acquisitions")),
            },
            "debt_and_commitments": {
                "summary": "Debt balances, capital return outflows, and lease/purchase commitments disclosed in the notes.",
                "drivers": _pillar_drivers(("long_term_debt", "buybacks", "dividends_paid", "lease_liab_noncurr")),
            },
        },
        "accounting_quality_flags": flags,
        "what_changed": what_changed,
        "note_summaries": note_summaries,
        "line_item_explanations": line_item_explanations,
    }


def _normalize_intelligence_payload(
    raw: dict[str, Any],
    fallback: dict[str, Any],
    provider: str,
    model: str,
    is_ai: bool,
) -> dict[str, Any]:
    """Ensure every expected field exists with safe types so frontend rendering never crashes."""
    eb_raw = raw.get("executive_brief") if isinstance(raw.get("executive_brief"), dict) else {}
    eb_fb = fallback["executive_brief"]

    pillars_raw = raw.get("money_flow_pillars") if isinstance(raw.get("money_flow_pillars"), dict) else {}
    pillars_fb = fallback["money_flow_pillars"]
    pillars: dict[str, Any] = {}
    for pk in ("where_revenue_comes_from", "where_money_is_spent", "debt_and_commitments"):
        pr = pillars_raw.get(pk) if isinstance(pillars_raw.get(pk), dict) else {}
        pf = pillars_fb[pk]
        pillars[pk] = {
            "summary": str(pr.get("summary") or pf["summary"]),
            "drivers": pr.get("drivers") if isinstance(pr.get("drivers"), list) and pr.get("drivers") else pf["drivers"],
        }

    # Merge AI note summaries over deterministic fallback so every note has a summary
    merged_note_summaries = dict(fallback.get("note_summaries") or {})
    if isinstance(raw.get("note_summaries"), dict):
        for nid, ns in raw["note_summaries"].items():
            if isinstance(ns, dict):
                merged_note_summaries[str(nid)] = {
                    "tldr": str(ns.get("tldr") or merged_note_summaries.get(str(nid), {}).get("tldr", "")),
                    "why_it_matters": str(ns.get("why_it_matters") or ""),
                    "money_moves": ns.get("money_moves") if isinstance(ns.get("money_moves"), list) else [],
                    "red_flags": ns.get("red_flags") if isinstance(ns.get("red_flags"), list) else [],
                }

    # Merge AI line-item explanations over fallback so every row stays populated
    merged_line_exps = dict(fallback.get("line_item_explanations") or {})
    if isinstance(raw.get("line_item_explanations"), dict):
        for rk, le in raw["line_item_explanations"].items():
            if isinstance(le, dict):
                fb_row = merged_line_exps.get(str(rk), {})
                merged_line_exps[str(rk)] = {
                    "what_and_why": str(le.get("what_and_why") or fb_row.get("what_and_why", "")),
                    "inference": str(le.get("inference") or fb_row.get("inference", "")),
                    "dollar_bridge": le.get("dollar_bridge") if isinstance(le.get("dollar_bridge"), list) else fb_row.get("dollar_bridge", []),
                    "three_statement_ripple": le.get("three_statement_ripple") if isinstance(le.get("three_statement_ripple"), list) else [],
                    "note_refs": le.get("note_refs") if isinstance(le.get("note_refs"), list) else fb_row.get("note_refs", []),
                    "is_ai_synthesized": True,
                }

    return {
        "schema_version": INTEL_SCHEMA_VERSION,
        "is_ai_generated": is_ai,
        "provider": provider,
        "model": model,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "executive_brief": {
            "headline": str(eb_raw.get("headline") or eb_fb["headline"]),
            "story_summary": str(eb_raw.get("story_summary") or eb_fb["story_summary"]),
            "capital_allocation_stance": str(eb_raw.get("capital_allocation_stance") or eb_fb["capital_allocation_stance"]).upper(),
            "key_takeaways": eb_raw.get("key_takeaways") if isinstance(eb_raw.get("key_takeaways"), list) and eb_raw.get("key_takeaways") else eb_fb["key_takeaways"],
        },
        "money_flow_pillars": pillars,
        "accounting_quality_flags": raw.get("accounting_quality_flags") if isinstance(raw.get("accounting_quality_flags"), list) else fallback["accounting_quality_flags"],
        "what_changed": raw.get("what_changed") if isinstance(raw.get("what_changed"), list) and raw.get("what_changed") else fallback["what_changed"],
        "note_summaries": merged_note_summaries,
        "line_item_explanations": merged_line_exps,
    }


_DOSSIER_SYSTEM_PROMPT = """You are an institutional forensic accounting & equity research analyst inside OpenTerminal.
Distill a company's SEC 10-K / 10-Q footnotes into a crisp, plain-English Executive Dossier.

STRICT RULES:
1. Cite ONLY verified numbers from the provided SEC disclosures and 3-statement snapshot. Never invent figures.
2. Focus on WHAT management is doing, WHERE money is flowing, WHY, and hidden accounting moves (useful-life shifts, one-time charges, off-balance-sheet purchase/lease obligations, customer concentration %, SBC drag, M&A/goodwill bets, debt walls).
3. Output COMPACT JSON (minimal whitespace, no markdown fences). Keep every summary sentence crisp (<= 22 words) so total output stays ~1,200–1,600 tokens.
Schema:
{
  "executive_brief": {
    "headline": "Sharp 10-14 word headline",
    "story_summary": "3 plain-English sentences on what the business is doing, where money goes, and why",
    "capital_allocation_stance": "AGGRESSIVE_GROWTH | BALANCED_COMPOUNDER | CASH_RETURN | DEFENSIVE_DELEVERAGING | TURNAROUND",
    "key_takeaways": [
      {"theme": "REVENUE | SPENDING | CAPITAL | DEBT | QUALITY", "title": "...", "summary": "1 crisp sentence", "dollar_impact": "+$X.XB", "note_refs": ["N4"]}
    ]
  },
  "money_flow_pillars": {
    "where_revenue_comes_from": {
      "summary": "1-2 short sentences",
      "drivers": [{"label": "...", "amount": "$X.XB", "direction": "ADD | SUBTRACT | NEUTRAL", "why": "<=12 words", "note_ref": "N4"}]
    },
    "where_money_is_spent": {
      "summary": "1-2 short sentences",
      "drivers": [{"label": "...", "amount": "$X.XB", "direction": "ADD | SUBTRACT | NEUTRAL", "why": "<=12 words", "note_ref": "N7"}]
    },
    "debt_and_commitments": {
      "summary": "1-2 short sentences",
      "drivers": [{"label": "...", "amount": "$X.XB", "direction": "ADD | SUBTRACT | NEUTRAL", "why": "<=12 words", "note_ref": "N10"}]
    }
  },
  "accounting_quality_flags": [
    {
      "severity": "HIGH | MEDIUM | WATCH | POSITIVE",
      "category": "POLICY_SHIFT | ONE_TIME | OFF_BALANCE_SHEET | CONCENTRATION | DILUTION | WORKING_CAPITAL | DEBT_WALL",
      "title": "...",
      "dollar_impact": "$X.XB or X%",
      "explanation": "1-2 crisp sentences on what is buried in the note and what it signals",
      "affected_rows": ["operating_income", "da_expense"],
      "note_ref": "N1"
    }
  ],
  "what_changed": [
    {"change_type": "NEW_NOTE | MAJOR_SHIFT | POLICY_CHANGE | REMOVED_NOTE", "title": "...", "summary": "1 crisp sentence", "dollar_impact": "...", "note_ref": "N2"}
  ]
}
Include 4 key_takeaways, 3 drivers per pillar, 4-5 accounting_quality_flags, and 3-4 what_changed items."""


_NOTE_SUMMARIES_SYSTEM_PROMPT = """You are an institutional accounting analyst summarizing each SEC 10-K / 10-Q Footnote into a scannable 30-second brief.
Cite ONLY verified figures from the filing. Output COMPACT JSON (minimal whitespace, no fences, ~1,000–1,500 tokens total):
{
  "note_summaries": {
    "<note_id>": {
      "tldr": "1-2 crisp plain-English sentences (<=32 words) explaining what this note reveals",
      "why_it_matters": "1 crisp sentence (<=22 words) investor inference",
      "money_moves": [{"item": "short label", "amount": "+$X.XB or -$X.XM", "direction": "ADD | SUBTRACT | NEUTRAL", "statement_row": "valid_row_key"}]
    }
  }
}
Summarize ALL extracted notes (up to 20 notes, prioritizing any newly added notes plus Policies, Revenue, Segments, PP&E/CapEx, Debt, Commitments/Leases, SBC, M&A/Goodwill, Intangibles, Taxes, Inventory). Keep each `tldr` <= 28 words, `why_it_matters` <= 20 words, and 1–2 `money_moves` per note."""


_LINE_ITEMS_SYSTEM_PROMPT = """You are a forensic accounting analyst pairing SEC 10-K / 10-Q Footnotes directly to Financial Statement line items with exact +/- Dollar Bridges and 3-Statement Ripples.
Cite ONLY verified numbers from the provided SEC snapshot & footnotes. Output COMPACT JSON (minimal whitespace, no fences, ~1,500–2,200 tokens total):
{
  "line_item_explanations": {
    "<row_key>": {
      "what_and_why": "2 crisp plain-English sentences (<=38 words total) explaining what drove this line item and why",
      "inference": "1 sharp sentence (<=22 words) investor takeaway",
      "dollar_bridge": [
        {"label": "Specific component", "amount": "+$X.XB or -$X.XM", "direction": "ADD | SUBTRACT | NEUTRAL", "detail": "<=12 words", "note_ref": "N4"}
      ],
      "three_statement_ripple": [
        {"statement": "INCOME | BALANCE | CASHFLOW", "row_key": "valid_row_key", "impact": "+$X.XB", "explanation": "<=12 words"}
      ],
      "note_refs": ["N4"]
    }
  }
}
Populate `line_item_explanations` for the top 12–14 most impactful populated row keys from the snapshot (prioritize total_revenue, cost_of_revenue, gross_profit, rd_expense, operating_income, da_expense, tax_provision, net_income, total_cash, inventory, net_ppe, goodwill, long_term_debt, operating_cf, sbc, capex, acquisitions, buybacks, free_cf). Keep 2–3 dollar_bridge items and 1–2 three_statement_ripple items per row."""


def synthesize_filing_intelligence(
    warehouse: WarehouseManager,
    extracted: dict[str, Any],
    stmt_snapshot: dict[str, dict[str, Any]],
    force: bool = False,
    preferred_provider: str = "AUTO",
) -> dict[str, Any]:
    """
    Generate (or return cached) Footnote Intelligence JSON for an extracted SEC filing using
    3 fast parallel compact JSON calls (Executive Dossier, Per-Note Briefs, Line-Item Bridges)
    so full-filing synthesis completes in ~15–22s with zero max_tokens truncation.
    """
    cik = str(extracted.get("cik") or "")
    af = extracted.get("active_filing") or {}
    acc = str(af.get("accession_number") or "")

    if not force and cik and acc:
        cached = get_cached_intelligence(warehouse, cik, acc)
        if cached is not None:
            return {**cached, "cache_hit": "LOCAL_DUCKDB"}

    fallback = _build_deterministic_fallback_intelligence(extracted, stmt_snapshot)
    if not extracted.get("notes"):
        return {**fallback, "cache_hit": "NONE"}

    prompt_ctx = _build_compact_filing_prompt_context(extracted, stmt_snapshot, char_budget=28_000)

    def _run_call(sys_prompt: str) -> tuple[dict[str, Any] | None, str, str]:
        return _invoke_json_llm(
            system_prompt=sys_prompt,
            user_prompt=prompt_ctx,
            preferred_provider=preferred_provider,
            max_tokens=6000,
            timeout_sec=55,
        )

    with ThreadPoolExecutor(max_workers=3) as pool:
        fut_dossier = pool.submit(_run_call, _DOSSIER_SYSTEM_PROMPT)
        fut_notes = pool.submit(_run_call, _NOTE_SUMMARIES_SYSTEM_PROMPT)
        fut_lines = pool.submit(_run_call, _LINE_ITEMS_SYSTEM_PROMPT)
        raw_dossier, prov_a, mod_a = fut_dossier.result()
        raw_notes, prov_b, mod_b = fut_notes.result()
        raw_lines, prov_c, mod_c = fut_lines.result()

    if raw_dossier or raw_notes or raw_lines:
        merged_raw: dict[str, Any] = {}
        if isinstance(raw_dossier, dict):
            merged_raw.update(raw_dossier)
        if isinstance(raw_notes, dict) and isinstance(raw_notes.get("note_summaries"), dict):
            merged_raw["note_summaries"] = raw_notes["note_summaries"]
        if isinstance(raw_lines, dict) and isinstance(raw_lines.get("line_item_explanations"), dict):
            merged_raw["line_item_explanations"] = raw_lines["line_item_explanations"]
        provider = prov_a if raw_dossier else (prov_c if raw_lines else prov_b)
        model = mod_a if raw_dossier else (mod_c if raw_lines else mod_b)
        final = _normalize_intelligence_payload(merged_raw, fallback, provider=provider, model=model, is_ai=True)
        if cik and acc:
            save_cached_intelligence(warehouse, cik, acc, final)
        return {**final, "cache_hit": "FRESH_AI"}

    return {**fallback, "cache_hit": "FALLBACK_LOCAL"}


_SINGLE_ROW_SYSTEM_PROMPT = """You are an institutional forensic accounting analyst explaining a single financial statement line item using its paired SEC 10-K / 10-Q footnotes.
Cite ONLY real numbers from the provided SEC data. Return ONLY a valid JSON object:
{
  "what_and_why": "2-3 plain-English sentences explaining what makes up this number, why it moved, and what management is doing",
  "inference": "1-2 sentence investor takeaway / watch-item",
  "dollar_bridge": [
    {"label": "Specific component", "amount": "+$X.XM or -$X.XB", "direction": "ADD | SUBTRACT | NEUTRAL", "detail": "Brief explanation", "note_ref": "N4"}
  ],
  "three_statement_ripple": [
    {"statement": "INCOME | BALANCE | CASHFLOW", "row_key": "related_row_key", "impact": "+$X.XM", "explanation": "How this flows across statements"}
  ],
  "note_refs": ["N4"]
}"""


def explain_single_statement_row(
    warehouse: WarehouseManager,
    extracted: dict[str, Any],
    stmt_snapshot: dict[str, dict[str, Any]],
    row_key: str,
    row_label: str = "",
    force: bool = False,
    preferred_provider: str = "AUTO",
) -> dict[str, Any]:
    """
    On-demand ultra-cheap (~1,500 token) synthesis for ANY clicked financial statement row,
    merging the result right back into the local DuckDB filing cache.
    """
    cik = str(extracted.get("cik") or "")
    af = extracted.get("active_filing") or {}
    acc = str(af.get("accession_number") or "")
    cached_intel = get_cached_intelligence(warehouse, cik, acc) if (cik and acc) else None

    if not force and cached_intel:
        existing = (cached_intel.get("line_item_explanations") or {}).get(row_key)
        if isinstance(existing, dict) and existing.get("is_ai_synthesized") and existing.get("what_and_why"):
            return {
                "row_key": row_key,
                "explanation": existing,
                "provider": cached_intel.get("provider", "CACHED"),
                "model": cached_intel.get("model", ""),
                "cache_hit": "LOCAL_DUCKDB",
            }

    row_note_map = extracted.get("row_note_map") or {}
    paired_meta = row_note_map.get(row_key) or []
    paired_ids = {p["note_id"] for p in paired_meta}
    notes_by_id = {n["note_id"]: n for n in (extracted.get("notes") or [])}
    paired_notes = [notes_by_id[nid] for nid in [p["note_id"] for p in paired_meta] if nid in notes_by_id]

    snap = stmt_snapshot.get(row_key)
    label = row_label or (snap["label"] if snap else row_key)
    uk = snap["unit_kind"] if snap else "USD_M"

    lines = [
        f"COMPANY: {extracted.get('entity_name', extracted.get('symbol'))} ({extracted.get('symbol')})",
        f"FILING: {af.get('label', '10-K')} (Filed {af.get('filing_date', 'N/A')})",
        f"TARGET LINE ITEM: {row_key} — {label}",
    ]
    if snap:
        lines.append(
            f"VERIFIED FIGURES: {snap['latest_period']}={_fmt_m(snap['latest_val'], uk)} | "
            f"{snap['prior_period'] or 'Prior'}={_fmt_m(snap['prior_val'], uk)} | "
            f"Change={_fmt_delta_m(snap.get('delta_val'), uk)}"
            + (f" ({snap['yoy_pct']:+.1f}%)" if snap.get("yoy_pct") is not None else "")
        )

    lines.append("\n=== PAIRED SEC FOOTNOTES ===")
    for note in paired_notes[:4]:
        lines.append(f"\n### [{note['note_id']}] {note['title']} ({note.get('unit_hint') or 'standard units'})")
        if note.get("excerpt"):
            lines.append(note["excerpt"][:2400])
        for tbl in (note.get("tables") or [])[:3]:
            md = _render_compact_table_md(tbl, max_rows=14)
            if md:
                lines.append(md)

    if not paired_notes:
        lines.append("No direct footnote matched; explain based on the verified 3-statement context below:")
        for rk in ("total_revenue", "operating_income", "net_income", "operating_cf", "capex", "long_term_debt"):
            s = stmt_snapshot.get(rk)
            if s:
                lines.append(f"- {rk}: {_fmt_m(s.get('latest_val'), s['unit_kind'])} (Δ {_fmt_delta_m(s.get('delta_val'), s['unit_kind'])})")

    raw_ai, provider, model = _invoke_json_llm(
        system_prompt=_SINGLE_ROW_SYSTEM_PROMPT,
        user_prompt="\n".join(lines)[:16_000],
        preferred_provider=preferred_provider,
        max_tokens=1400,
        timeout_sec=35,
    )

    if raw_ai and raw_ai.get("what_and_why"):
        exp = {
            "what_and_why": str(raw_ai.get("what_and_why") or ""),
            "inference": str(raw_ai.get("inference") or ""),
            "dollar_bridge": raw_ai.get("dollar_bridge") if isinstance(raw_ai.get("dollar_bridge"), list) else [],
            "three_statement_ripple": raw_ai.get("three_statement_ripple") if isinstance(raw_ai.get("three_statement_ripple"), list) else [],
            "note_refs": raw_ai.get("note_refs") if isinstance(raw_ai.get("note_refs"), list) else sorted(paired_ids),
            "is_ai_synthesized": True,
        }
        # Merge into local DuckDB filing cache if present
        if cached_intel and cik and acc:
            merged = dict(cached_intel)
            exps = dict(merged.get("line_item_explanations") or {})
            exps[row_key] = exp
            merged["line_item_explanations"] = exps
            save_cached_intelligence(warehouse, cik, acc, merged)
        return {
            "row_key": row_key,
            "explanation": exp,
            "provider": provider,
            "model": model,
            "cache_hit": "FRESH_AI",
        }

    # Deterministic fallback
    fb_all = _build_deterministic_fallback_intelligence(extracted, stmt_snapshot)
    fb_exp = (fb_all.get("line_item_explanations") or {}).get(row_key) or {
        "what_and_why": f"{label}: {_fmt_m(snap['latest_val'], uk) if snap else 'See SEC table'} ({_fmt_delta_m(snap.get('delta_val'), uk) if snap else 'N/A'} vs prior period).",
        "inference": "Configure an AI key in Settings for narrative footnote synthesis, or review the extracted official SEC Note tables below.",
        "dollar_bridge": [],
        "three_statement_ripple": [],
        "note_refs": [p["note_id"] for p in paired_meta],
        "is_ai_synthesized": False,
    }
    return {
        "row_key": row_key,
        "explanation": fb_exp,
        "provider": "QUANT_LOCAL",
        "model": "deterministic-sec-footnotes-v1",
        "cache_hit": "FALLBACK_LOCAL",
    }


def build_nonsec_statement_bundle(
    symbol: str,
    sec_3stmt_bundle: dict[str, Any] | None,
) -> dict[str, Any]:
    """
    Build a structured Statement Intelligence bundle for international / non-SEC companies
    (e.g., pure TSX filers like DOL.TO, CSU.TO, L.TO, NA.TO or 40-F filings without iXBRL notes)
    directly from their audited Yahoo/FMP 3-Statement Financials & profile so NO ticker is a dead end.
    """
    sym = symbol.strip().upper()
    snap = build_statement_snapshot(sec_3stmt_bundle, prefer_quarterly=False)
    prof = (sec_3stmt_bundle or {}).get("profile") or {}
    entity = str((sec_3stmt_bundle or {}).get("entity_name") or prof.get("name") or sym)
    latest_period = next((s["latest_period"] for s in snap.values() if s.get("latest_period")), "")
    prior_period = next((s["prior_period"] for s in snap.values() if s.get("prior_period")), "")

    if not snap:
        return {
            "symbol": sym,
            "status": "UNAVAILABLE",
            "reason": f"No SEC filings or financial statements were returned for {sym}.",
            "cik": None,
            "entity_name": entity,
            "active_filing": None,
            "available_filings": [],
            "notes": [],
            "row_note_map": {},
            "filing_diff": {"available": False, "added_notes": [], "removed_notes": [], "continuing_count": 0},
        }

    def _make_section_note(
        nid: str,
        pos: int,
        title: str,
        cat: str,
        cat_lbl: str,
        keys: tuple[str, ...],
        blurb: str,
    ) -> dict[str, Any]:
        rows_tbl: list[list[str]] = []
        highlights: list[str] = []
        mapped: list[str] = []
        for rk in keys:
            s = snap.get(rk)
            if not s or s.get("latest_val") is None:
                continue
            mapped.append(rk)
            uk = s["unit_kind"]
            cur_s = _fmt_m(s["latest_val"], uk)
            pri_s = _fmt_m(s.get("prior_val"), uk)
            chg_s = _fmt_delta_m(s.get("delta_val"), uk)
            yoy_s = f"{s['yoy_pct']:+.1f}%" if s.get("yoy_pct") is not None else "—"
            rows_tbl.append([s["label"], cur_s, pri_s, chg_s, yoy_s])
            highlights.append(f"{s['label']}: {cur_s} in {s['latest_period']} (vs {pri_s} prior, change {chg_s}).")
        tables = (
            [
                {
                    "headers": ["Line Item", latest_period or "Latest", prior_period or "Prior", "Net Δ", "YoY %"],
                    "rows": rows_tbl,
                    "row_count": len(rows_tbl),
                    "unit_hint": "standardized statements",
                }
            ]
            if rows_tbl
            else []
        )
        return {
            "note_id": nid,
            "position": pos,
            "raw_title": title,
            "title": title,
            "html_file": "",
            "category": cat,
            "category_label": cat_lbl,
            "priority": 90,
            "sec_url": "",
            "unit_hint": "standardized statements",
            "xbrl_concepts": [],
            "paragraph_count": len(highlights) + 1,
            "char_count": len(blurb) + sum(len(h) for h in highlights),
            "excerpt": f"{blurb}\n\n" + "\n".join(highlights),
            "highlights": highlights or [blurb],
            "tables": tables,
            "mapped_rows": mapped,
        }

    summary_text = str(prof.get("summary") or f"{entity} ({sym}) international financial statement overview.")
    notes = [
        _make_section_note(
            "S1",
            1,
            "Revenue, Gross Margin & Profitability",
            "REVENUE_SEGMENTS",
            "Revenue & Segments",
            ("total_revenue", "cost_of_revenue", "gross_profit", "gross_margin_pct", "operating_income", "operating_margin_pct", "net_income", "diluted_eps"),
            summary_text[:600],
        ),
        _make_section_note(
            "S2",
            2,
            "Operating Spending, R&D & Capital Investment",
            "SPENDING_CAPEX_RD",
            "Spending, CapEx & PP&E",
            ("rd_expense", "sga_expense", "operating_expense", "da_expense", "capex", "net_ppe", "acquisitions", "goodwill"),
            f"Capital allocation and operating expense breakdown derived from {entity}'s annual 3-statement filings.",
        ),
        _make_section_note(
            "S3",
            3,
            "Balance Sheet Liquidity, Debt & Working Capital",
            "DEBT_LIQUIDITY",
            "Debt & Liquidity",
            ("total_cash", "receivables", "inventory", "short_term_debt", "long_term_debt", "total_debt", "net_debt", "stockholders_equity"),
            f"Liquidity, working capital, and capital structure snapshot for {entity}.",
        ),
        _make_section_note(
            "S4",
            4,
            "Cash Flow Generation & Shareholder Capital Return",
            "EQUITY_CAPITAL_RETURN",
            "Buybacks, Dividends & Equity",
            ("operating_cf", "sbc", "free_cf", "fcf_conversion_pct", "debt_issued", "debt_repaid", "buybacks", "dividends_paid"),
            f"Operating cash conversion, free cash flow, and financing cash flows for {entity}.",
        ),
    ]
    notes = [n for n in notes if n["tables"]]

    row_note_map: dict[str, list[dict[str, Any]]] = {}
    for n in notes:
        for rk in n["mapped_rows"]:
            row_note_map.setdefault(rk, []).append(
                {
                    "note_id": n["note_id"],
                    "title": n["title"],
                    "category": n["category"],
                    "sec_url": "",
                    "match_score": 80,
                    "match_reason": "3-Statement Schedule",
                }
            )

    acc_id = f"NONSEC-{sym}-{latest_period or 'LATEST'}"
    return {
        "symbol": sym,
        "status": "OK",
        "data_mode": "NON_SEC_STATEMENTS",
        "cik": f"NONSEC_{sym}",
        "entity_name": entity,
        "schema_version": INTEL_SCHEMA_VERSION,
        "active_filing": {
            "form": "INTL-ANNUAL",
            "filing_date": latest_period or "",
            "report_date": latest_period or "",
            "accession_number": acc_id,
            "label": f"FY{latest_period[:4]} Statement Brief" if latest_period else "Annual Statement Brief",
            "role": "NON_SEC_STATEMENTS",
            "is_newer_update": False,
            "sec_url": "",
            "cache_key": f"NONSEC_{sym}:{acc_id}:v{INTEL_SCHEMA_VERSION}",
            "total_notes_in_filing": len(notes),
            "extracted_notes_count": len(notes),
        },
        "available_filings": [
            {
                "form": "INTL-ANNUAL",
                "filing_date": latest_period or "",
                "report_date": latest_period or "",
                "accession_number": acc_id,
                "label": f"FY{latest_period[:4]} Statement Brief" if latest_period else "Annual Statement Brief",
                "role": "NON_SEC_STATEMENTS",
                "is_newer_update": False,
            }
        ],
        "notes": notes,
        "row_note_map": row_note_map,
        "filing_diff": {"available": False, "added_notes": [], "removed_notes": [], "continuing_count": 0},
        "extracted_at": datetime.now(timezone.utc).isoformat(),
    }
