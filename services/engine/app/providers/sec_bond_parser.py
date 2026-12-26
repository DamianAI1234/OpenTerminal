"""Live SEC EDGAR 10-K/10-Q Debt Footnote (FilingSummary R*.htm) & 424B5/FWP Bond Prospectus Parser."""

from __future__ import annotations

import html
import re
import xml.etree.ElementTree as ET
from datetime import date
from typing import Any

from app.providers.sec_edgar_provider import SecEdgarProvider

_MONTH_MAP: dict[str, int] = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}

# Retail structured note phrases to reject in 424B2/FWP filings (common for big banks like JPM/GS/MS/BAC)
_STRUCTURED_NOTE_RE = re.compile(
    r"\b(?:autocallable|knock-?in|barrier\s+notes?|buffered|buffer\s+securities|linked\s+to\s+the|"
    r"market-?linked|equity-?linked|worst-?performing|contingent\s+income|dual\s+directional|"
    r"trigger\s+plus|return\s+enhanced\s+notes|phoenix\s+autocall|principal\s+at\s+risk|"
    r"accelerated\s+return\s+notes|reverse\s+convertible)\b",
    re.IGNORECASE,
)

# Matches e.g. "2.850% Senior Notes due April 1, 2030", "3.50% Notes due 2040", "4.95% Senior Unsecured Debentures due Sep 15, 2034"
_BOND_CLAUSE_RE = re.compile(
    r"(?:(?:\$\s*(?P<amt_pre>[\d,]+(?:\.\d+)?)\s*(?P<unit_pre>billion|million|b|m)?\s+(?:aggregate\s+principal\s+amount\s+of\s+)?)?)"
    r"(?P<coupon>\d{1,2}(?:\.\d{1,4})?)\s*%\s*"
    r"(?P<desc>(?:fixed[- ]rate\s+|fixed-to-floating\s+|senior\s+|subordinated\s+|junior\s+|"
    r"guaranteed\s+|unsecured\s+|secured\s+|convertible\s+|first\s+mortgage\s+|global\s+|medium[- ]term\s+){0,4}"
    r"(?:notes?|debentures?|bonds?))\s+"
    r"(?:due\s+|maturing\s+(?:on\s+|in\s+)?)"
    r"(?:(?P<month>[A-Za-z]{3,9})\.?\s+(?:(?P<day>\d{1,2}),?\s+)?)?"
    r"(?P<year>20\d{2}|21\d{2})",
    re.IGNORECASE,
)

# Alternate table format: "Senior Notes due 2030 (2.85%)" or "Notes due April 2030, 2.850%"
_BOND_ALT_RE = re.compile(
    r"(?P<desc>(?:senior\s+|subordinated\s+|secured\s+|unsecured\s+|convertible\s+){0,3}(?:notes?|debentures?|bonds?))\s+"
    r"due\s+(?:(?P<month>[A-Za-z]{3,9})\.?\s+(?:(?P<day>\d{1,2}),?\s+)?)?"
    r"(?P<year>20\d{2}|21\d{2})\s*[,(\-–—:]\s*(?P<coupon>\d{1,2}(?:\.\d{1,4})?)\s*%",
    re.IGNORECASE,
)

# Table-row split helper
_TR_RE = re.compile(r"<tr\b[^>]*>(.*?)</tr>", re.IGNORECASE | re.DOTALL)
_CELL_RE = re.compile(r"<t[dh]\b[^>]*>(.*?)</t[dh]>", re.IGNORECASE | re.DOTALL)
_TAG_RE = re.compile(r"<[^>]+>")
_NUM_RE = re.compile(r"^\$?\s*([\d,]+(?:\.\d+)?)\s*$")
_CUSIP_RE = re.compile(r"\bCUSIP(?:\s*(?:/\s*ISIN)?\s*(?:No\.?|Number)?\s*[:#]?\s*)([0-9A-Z]{9})\b", re.IGNORECASE)


def _strip_html(raw: str) -> str:
    txt = _TAG_RE.sub(" ", raw)
    txt = html.unescape(txt).replace("\xa0", " ")
    return re.sub(r"\s+", " ", txt).strip()


def _detect_unit_multiplier_to_millions(text: str) -> float:
    low = text[:4000].lower()
    if re.search(r"\b(?:in\s+billions|\$\s*in\s+billions)\b", low):
        return 1000.0
    if re.search(r"\b(?:in\s+thousands|\$\s*in\s+thousands)\b", low):
        return 0.001
    if re.search(r"\b(?:in\s+millions|\$\s*in\s+millions)\b", low):
        return 1.0
    return 1.0


def _normalize_amount_to_m(amt_str: str | None, unit_str: str | None, table_mult: float) -> int | None:
    if not amt_str:
        return None
    try:
        val = float(amt_str.replace(",", ""))
    except ValueError:
        return None
    if val <= 0:
        return None
    u = (unit_str or "").strip().lower()
    if u in ("billion", "b"):
        m_val = val * 1000.0
    elif u in ("million", "m"):
        m_val = val
    elif val >= 50_000_000:
        # Raw exact dollars like $1,500,000,000
        m_val = val / 1e6
    elif val >= 50_000 and table_mult == 1.0:
        # Likely thousands like 1,500,000 ($1.5B in thousands)
        m_val = val / 1000.0
    else:
        m_val = val * table_mult

    if 25.0 <= m_val <= 30_000.0:
        return int(round(m_val))
    return None


def _parse_maturity_iso(year_s: str, month_s: str | None, day_s: str | None) -> tuple[str, bool]:
    yr = int(year_s)
    has_exact = False
    mo = 6
    dy = 15
    if month_s:
        m_num = _MONTH_MAP.get(month_s.strip().lower().rstrip("."))
        if m_num:
            mo = m_num
            has_exact = True
            if day_s:
                try:
                    d_num = int(day_s)
                    if 1 <= d_num <= 28:
                        dy = d_num
                    elif 29 <= d_num <= 31:
                        dy = min(d_num, 28 if mo == 2 else (30 if mo in (4, 6, 9, 11) else 31))
                except ValueError:
                    pass
    return f"{yr:04d}-{mo:02d}-{dy:02d}", has_exact


def _classify_seniority(desc: str) -> str:
    d = desc.lower()
    if "convertible" in d:
        return "Convertible Senior"
    if "subordinated" in d or "junior" in d:
        return "Subordinated"
    if "secured" in d or "first mortgage" in d:
        return "Senior Secured"
    return "Senior Unsecured"


def parse_bonds_from_sec_html(
    html_text: str,
    today: date | None = None,
    reject_structured: bool = False,
) -> list[dict[str, Any]]:
    """
    Extract real fixed-rate corporate bond tranches (coupon, maturity_date, principal_m, seniority, cusip)
    from SEC EDGAR 10-K/10-Q Debt Footnote HTML (R*.htm) or 424B5/FWP Prospectus HTML.
    """
    if not html_text:
        return []
    now_dt = today or date.today()
    plain_full = _strip_html(html_text)
    if reject_structured and _STRUCTURED_NOTE_RE.search(plain_full[:12000]):
        return []

    table_mult = _detect_unit_multiplier_to_millions(plain_full)
    found_cusips = _CUSIP_RE.findall(plain_full)
    candidates: list[dict[str, Any]] = []

    def _collect_from_text(text_chunk: str, row_principal_m: int | None = None) -> None:
        for pat in (_BOND_CLAUSE_RE, _BOND_ALT_RE):
            for m in pat.finditer(text_chunk):
                try:
                    cpn = float(m.group("coupon"))
                    yr = int(m.group("year"))
                except (TypeError, ValueError):
                    continue
                if not (0.10 <= cpn <= 13.50):
                    continue
                if yr < now_dt.year or yr > now_dt.year + 100:
                    continue
                mat_iso, has_exact = _parse_maturity_iso(str(yr), m.group("month"), m.group("day"))
                try:
                    if (date.fromisoformat(mat_iso) - now_dt).days < 60:
                        continue
                except ValueError:
                    continue
                pre_amt = m.groupdict().get("amt_pre")
                pre_unit = m.groupdict().get("unit_pre")
                prin_m = _normalize_amount_to_m(pre_amt, pre_unit, table_mult) or row_principal_m
                seniority = _classify_seniority(m.group("desc") or "")

                # Look for a nearby CUSIP within 220 chars after match (common in FWP pricing term sheets)
                cusip: str | None = None
                near = text_chunk[m.end() : m.end() + 260]
                cm = _CUSIP_RE.search(near)
                if cm:
                    cusip = cm.group(1).upper()

                candidates.append(
                    {
                        "coupon_pct": round(cpn, 3),
                        "maturity_date": mat_iso,
                        "maturity_year": yr,
                        "has_exact_date": has_exact,
                        "principal_m": prin_m,
                        "seniority": seniority,
                        "callable": True,
                        "cusip": cusip,
                    }
                )

    # Pass 1: Parse HTML table rows so each tranche inherits its exact carrying/principal column!
    for tr_m in _TR_RE.finditer(html_text):
        cells = [_strip_html(c) for c in _CELL_RE.findall(tr_m.group(1))]
        cells = [c for c in cells if c]
        if not cells:
            continue
        row_text = " ".join(cells)
        if not ("%" in row_text and ("note" in row_text.lower() or "debenture" in row_text.lower() or "bond" in row_text.lower())):
            continue
        # Extract first plausible principal amount from numeric cells to the right of the label cell
        row_prin_m: int | None = None
        for cell in cells[1:]:
            nm = _NUM_RE.match(cell)
            if nm:
                parsed_m = _normalize_amount_to_m(nm.group(1), None, table_mult)
                if parsed_m is not None:
                    row_prin_m = parsed_m
                    break
        _collect_from_text(row_text, row_principal_m=row_prin_m)

    # Pass 2: Also scan full prose (catches cover-page / FWP narrative tranches outside <tr> tables)
    _collect_from_text(plain_full[:80_000], row_principal_m=None)

    # If a prospectus has a single CUSIP and a single bond tranche, attach it
    if len(found_cusips) == 1 and len(candidates) == 1 and not candidates[0]["cusip"]:
        candidates[0]["cusip"] = found_cusips[0].upper()

    # Deduplicate by (round(coupon, 2), maturity_year), keeping the richest record
    merged: dict[tuple[float, int], dict[str, Any]] = {}
    for c in candidates:
        key = (round(c["coupon_pct"], 2), int(c["maturity_year"]))
        prev = merged.get(key)
        if prev is None:
            merged[key] = c
        else:
            # Prefer exact month/day date, non-null principal, and non-null CUSIP
            if c["has_exact_date"] and not prev["has_exact_date"]:
                prev["maturity_date"] = c["maturity_date"]
                prev["has_exact_date"] = True
            if c["principal_m"] and (not prev["principal_m"] or c["principal_m"] > prev["principal_m"]):
                prev["principal_m"] = c["principal_m"]
            if c["cusip"] and not prev["cusip"]:
                prev["cusip"] = c["cusip"]
            if prev["seniority"] == "Senior Unsecured" and c["seniority"] != "Senior Unsecured":
                prev["seniority"] = c["seniority"]

    out = list(merged.values())
    # Default missing principal to $750M (typical benchmark corporate tranche) so weighted averages never divide by 0
    for item in out:
        if not item["principal_m"]:
            item["principal_m"] = 750
        item.pop("has_exact_date", None)
        item.pop("maturity_year", None)

    out.sort(key=lambda x: (x["maturity_date"], x["coupon_pct"]))
    return out[:24]


def select_debt_reports_from_filing_summary(summary_xml: str) -> list[tuple[str, str]]:
    """
    Parse SEC EDGAR FilingSummary.xml and return up to 3 highest-priority Debt Footnote R*.htm filenames
    (preferring structured Debt Details / Long-Term Debt Schedule tables).
    """
    scored: list[tuple[int, str, str]] = []
    try:
        root = ET.fromstring(summary_xml)
    except ET.ParseError:
        return []

    for rep in root.findall(".//Report"):
        short = (rep.findtext("ShortName") or "").strip()
        fname = (rep.findtext("HtmlFileName") or "").strip()
        if not short or not fname or not fname.lower().endswith((".htm", ".html")):
            continue
        low = short.lower()
        if not any(k in low for k in ("debt", "borrowing", "senior note", "credit facilit", "financing")):
            continue
        # Exclude irrelevant leases/tax/derivatives/fair-value notes unless clearly debt schedule
        if any(bad in low for bad in ("lease", "income tax", "pension", "goodwill", "stockholders")):
            if "debt" not in low:
                continue
        score = 10
        if "long-term debt" in low or "long term debt" in low:
            score += 20
        if "detail" in low or "schedule" in low or "summary" in low or "carrying" in low or "maturit" in low:
            score += 15
        if "debt" == low or low.startswith("debt "):
            score += 12
        if "tables" in low:
            score += 10
        scored.append((score, short, fname))

    scored.sort(key=lambda x: x[0], reverse=True)
    seen: set[str] = set()
    res: list[tuple[str, str]] = []
    for _, short, fname in scored:
        if fname not in seen:
            seen.add(fname)
            res.append((short, fname))
        if len(res) >= 3:
            break
    return res


def fetch_live_sec_corporate_bonds(
    edgar: SecEdgarProvider,
    symbol: str,
    force: bool = False,
) -> dict[str, Any] | None:
    """
    Pull live corporate bond tranches directly from SEC EDGAR for ANY US public filer:
      1. Checks 7-day DuckDB cache (`sec:bonds:v1:{SYM}`) for <1ms warm reads.
      2. Resolves CIK -> fetches `submissions/CIK{cik}.json`.
      3. Extracts audited Debt Footnote tables from latest 10-K (via FilingSummary.xml R*.htm — only ~40KB!).
      4. Also scans recent FWP / 424B5 debt prospectuses filed after the 10-K (or when 10-K has <3 tranches)
         to capture brand-new bond offerings and CUSIPs.
    """
    sym = symbol.strip().upper()
    cache_key = f"sec:bonds:v1:{sym}"
    if not force:
        cached = edgar.warehouse.get_snapshot(cache_key)
        if cached is not None and cached[1] <= 86400 * 7 and isinstance(cached[0], dict):
            return cached[0]

    cik, sec_entity_name = edgar.resolve_cik(sym)
    if not cik:
        return None

    cik_int = str(int(cik))
    try:
        sub_resp = edgar._sec_get(f"https://data.sec.gov/submissions/CIK{cik}.json")
        sub_data = sub_resp.json()
    except Exception:
        return None

    recent = (sub_data.get("filings") or {}).get("recent") or {}
    forms = recent.get("form") or []
    dates = recent.get("filingDate") or []
    accs = recent.get("accessionNumber") or []
    prim_docs = recent.get("primaryDocument") or []
    n = min(len(forms), len(dates), len(accs), len(prim_docs))

    latest_10k: tuple[str, str, str] | None = None
    latest_10q: tuple[str, str, str] | None = None
    debt_prospectuses: list[tuple[str, str, str, str]] = []

    for i in range(n):
        f = str(forms[i]).upper()
        dt = str(dates[i])
        acc = str(accs[i])
        pdoc = str(prim_docs[i])
        if f == "10-K" and latest_10k is None:
            latest_10k = (dt, acc, pdoc)
        elif f == "10-Q" and latest_10q is None:
            latest_10q = (dt, acc, pdoc)
        elif f in ("424B5", "FWP") and len(debt_prospectuses) < 4:
            debt_prospectuses.append((f, dt, acc, pdoc))

    all_bonds: list[dict[str, Any]] = []
    filing_sources: list[str] = []
    primary_url = f"https://www.sec.gov/edgar/browse/?CIK={cik}"

    # 1. Parse latest 10-K (and 10-Q if newer) Debt Footnote R*.htm via FilingSummary.xml
    targets_periodic = [x for x in (("10-K", latest_10k), ("10-Q", latest_10q)) if x[1] is not None]
    for form_lbl, rec in targets_periodic:
        assert rec is not None
        f_date, acc, _ = rec
        acc_nodash = acc.replace("-", "")
        base_dir = f"https://www.sec.gov/Archives/edgar/data/{cik_int}/{acc_nodash}"
        try:
            sum_resp = edgar._sec_get(f"{base_dir}/FilingSummary.xml")
            reports = select_debt_reports_from_filing_summary(sum_resp.text)
        except Exception:
            reports = []
        found_here = 0
        for _short, fname in reports:
            try:
                r_url = f"{base_dir}/{fname}"
                r_resp = edgar._sec_get(r_url)
                parsed = parse_bonds_from_sec_html(r_resp.text, reject_structured=False)
                if parsed:
                    all_bonds.extend(parsed)
                    found_here += len(parsed)
                    if primary_url.endswith(f"CIK={cik}"):
                        primary_url = r_url
            except Exception:
                continue
        if found_here > 0:
            filing_sources.append(f"{form_lbl} ({f_date})")
            if form_lbl == "10-K" and found_here >= 3:
                break  # 10-K already gave complete audited debt schedule

    # 2. Supplement with recent 424B5 / FWP bond prospectuses (captures post-10-K issuances & CUSIPs!)
    tenk_date = latest_10k[0] if latest_10k else "2000-01-01"
    for f_lbl, f_date, acc, pdoc in debt_prospectuses:
        # Always check prospectuses filed after latest 10-K, or if 10-K yielded <3 bonds
        if f_date < tenk_date and len(all_bonds) >= 3:
            continue
        acc_nodash = acc.replace("-", "")
        p_url = f"https://www.sec.gov/Archives/edgar/data/{cik_int}/{acc_nodash}/{pdoc}"
        try:
            resp = edgar._sec_get(p_url)
            # Cover page & pricing term sheet are in first 90KB
            parsed = parse_bonds_from_sec_html(resp.text[:90_000], reject_structured=True)
            if parsed:
                all_bonds.extend(parsed)
                filing_sources.append(f"{f_lbl} ({f_date})")
                if primary_url.endswith(f"CIK={cik}"):
                    primary_url = p_url
        except Exception:
            continue

    if not all_bonds:
        return None

    # Final deduplication across 10-K + 424B5/FWP by (round(coupon, 2), maturity_year)
    dedup: dict[tuple[float, int], dict[str, Any]] = {}
    for b in all_bonds:
        yr = int(b["maturity_date"][:4])
        key = (round(float(b["coupon_pct"]), 2), yr)
        prev = dedup.get(key)
        if prev is None:
            dedup[key] = dict(b)
        else:
            if b.get("cusip") and not prev.get("cusip"):
                prev["cusip"] = b["cusip"]
            if b.get("principal_m") and int(b["principal_m"]) > int(prev.get("principal_m") or 0):
                prev["principal_m"] = int(b["principal_m"])
            if not prev["maturity_date"].endswith("-15") or b["maturity_date"] != f"{yr:04d}-06-15":
                if prev["maturity_date"] == f"{yr:04d}-06-15" and b["maturity_date"] != f"{yr:04d}-06-15":
                    prev["maturity_date"] = b["maturity_date"]

    final_bonds = sorted(dedup.values(), key=lambda x: (x["maturity_date"], x["coupon_pct"]))[:24]
    result = {
        "symbol": sym,
        "cik": cik,
        "entity_name": sec_entity_name or sub_data.get("name") or sym,
        "sec_filing_label": " + ".join(dict.fromkeys(filing_sources)) or "SEC EDGAR",
        "sec_filing_url": primary_url,
        "bonds": final_bonds,
    }
    try:
        edgar.warehouse.put_snapshot(cache_key, result)
    except Exception:
        pass
    return result
