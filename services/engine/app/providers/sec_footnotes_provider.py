"""Deterministic SEC EDGAR 10-K / 10-Q Footnote Extractor, Line-Item Pairer & Prior-Filing Diff Engine.

Uses SEC EDGAR's official FilingSummary.xml + individual Note R*.htm files so every financial
statement footnote is extracted cleanly with real verified tables, XBRL tag overlap mapping,
and zero brittle full-document scraping.
"""

from __future__ import annotations

import html
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from html.parser import HTMLParser
from typing import Any

from app.providers.sec_edgar_provider import SecEdgarProvider
from app.providers.sec_statements_parser import (
    SEC_BALANCE_SPEC,
    SEC_CASHFLOW_SPEC,
    SEC_INCOME_SPEC,
    XbrlLineSpec,
)

EXTRACTION_SCHEMA_VERSION = 2
MAX_NOTES_TO_FETCH = 24

_XBRL_VIEWER_HEADER_RE = re.compile(r"^xml\s+\d+\s+r\d+\.htm.*$", re.IGNORECASE)
_UNIT_BANNER_RE = re.compile(
    r"^\s*\(?\s*(?:in\s+(?:millions|thousands|billions)|\$?\s*in\s+(?:millions|thousands|billions)|"
    r"except\s+per\s+share|unaudited|year\s+ended|years\s+ended|three\s+months\s+ended|"
    r"fiscal\s+year\s+ended|as\s+of)\b",
    re.IGNORECASE,
)

_DEFREF_GAAP_RE = re.compile(r"defref_us-gaap_([A-Za-z0-9_]+)")
_USGAAP_PREFIX_RE = re.compile(r"\bus-gaap:([A-Za-z0-9_]+)\b")
_NOTE_NUM_RE = re.compile(r"^\s*note\s+(\d+[a-z]?)\s*[\.\-:—–]?\s*(.*)$", re.IGNORECASE)
_WHITESPACE_RE = re.compile(r"\s+")
_NON_ALNUM_RE = re.compile(r"[^a-z0-9\s]+")

_HIGH_SIGNAL_SENTENCE_RE = re.compile(
    r"(?:\$\s*[\d,]+(?:\.\d+)?|\b\d+(?:\.\d+)?\s*%|\b(?:million|billion|thousand)\b|"
    r"\b(?:useful\s+li(?:fe|ves)|change\s+in\s+(?:accounting|estimate)|concentration|"
    r"single\s+customer|major\s+customer|unconditional\s+purchase|purchase\s+commitment|"
    r"purchase\s+obligation|restructur|severance|impairment|litigation|settlement|"
    r"contingency|acquisition|goodwill|maturit|refinanc|repurchase|buyback|dividend|"
    r"stock-based|share-based|convertible|revolving\s+credit|covenant)\b)",
    re.IGNORECASE,
)

# Normalized categories for investor theme grouping & filtering
NOTE_CATEGORY_RULES: list[tuple[str, str, int, tuple[str, ...]]] = [
    (
        "REVENUE_SEGMENTS",
        "Revenue & Segments",
        96,
        ("revenue", "segment", "disaggregat", "geographic", "contract with customer", "deferred revenue", "remaining performance"),
    ),
    (
        "SPENDING_CAPEX_RD",
        "Spending, CapEx & PP&E",
        94,
        ("property", "plant and equipment", "property and equipment", "research and development", "capitalized software", "depreciation"),
    ),
    (
        "DEBT_LIQUIDITY",
        "Debt & Liquidity",
        95,
        ("debt", "borrowing", "credit facilit", "senior note", "financing arrangement", "commercial paper", "convertible"),
    ),
    (
        "LEASES_COMMITMENTS",
        "Leases & Commitments",
        93,
        ("commitment", "contingenc", "lease", "litigation", "legal proceeding", "purchase obligation", "guarantee"),
    ),
    (
        "ACQUISITIONS_GOODWILL",
        "M&A, Goodwill & Intangibles",
        92,
        ("business combination", "acquisition", "goodwill", "intangible", "divestiture", "discontinued operation"),
    ),
    (
        "SBC_DILUTION",
        "SBC & Share Dilution",
        90,
        ("stock-based", "share-based", "equity incentive", "stock compensation", "employee benefit", "pension", "net income per share", "earnings per share"),
    ),
    (
        "RESTRUCTURING_LEGAL",
        "Restructuring & Special Charges",
        91,
        ("restructur", "severance", "impairment", "exit", "special charge", "workforce reduction"),
    ),
    (
        "EQUITY_CAPITAL_RETURN",
        "Buybacks, Dividends & Equity",
        86,
        ("stockholders' equity", "shareholders' equity", "stockholders equity", "shareholders equity", "repurchase", "dividend", "accumulated other comprehensive", "common stock", "treasury"),
    ),
    (
        "TAXES",
        "Income Taxes",
        85,
        ("income tax", "taxes on income", "provision for income tax"),
    ),
    (
        "WORKING_CAPITAL_INVENTORY",
        "Cash, Investments & Working Capital",
        84,
        ("inventor", "receivable", "marketable securit", "cash equivalent", "fair value", "financial instrument", "derivative", "balance sheet detail", "supplemental balance sheet", "other assets", "accrued"),
    ),
    (
        "ACCOUNTING_POLICIES",
        "Accounting Policies",
        82,
        ("significant accounting polic", "summary of accounting", "accounting policies", "basis of presentation", "organization and summary"),
    ),
]

# Curated GAAP line-item -> keyword/category pairing rules to guarantee high-precision linking
LINE_ITEM_KEYWORDS: dict[str, tuple[str, ...]] = {
    # Income Statement
    "total_revenue": ("revenue", "segment", "disaggregat", "contract with customer"),
    "cost_of_revenue": ("inventor", "cost of", "segment", "revenue", "property", "warranty", "purchase obligation"),
    "gross_profit": ("revenue", "segment", "inventor", "cost of"),
    "gross_margin_pct": ("revenue", "segment", "inventor"),
    "rd_expense": ("research and development", "stock-based", "share-based", "restructur", "segment"),
    "sga_expense": ("stock-based", "share-based", "restructur", "lease", "advertising", "marketing"),
    "sales_marketing": ("stock-based", "share-based", "advertising", "marketing", "restructur"),
    "general_admin": ("stock-based", "share-based", "restructur", "litigation", "legal", "lease"),
    "restructuring_charges": ("restructur", "severance", "impairment", "exit", "workforce"),
    "operating_expense": ("restructur", "stock-based", "share-based", "research and development", "lease", "intangible"),
    "operating_income": ("segment", "restructur", "stock-based", "share-based", "property", "accounting polic"),
    "operating_margin_pct": ("segment", "restructur", "accounting polic"),
    "da_expense": ("property", "intangible", "depreciation", "amortization", "accounting polic"),
    "ebitda": ("segment", "property", "intangible", "restructur"),
    "interest_income": ("marketable securit", "cash equivalent", "fair value", "financial instrument", "other income"),
    "interest_expense": ("debt", "borrowing", "credit facilit", "senior note", "financing", "other income"),
    "other_nonop": ("other income", "fair value", "financial instrument", "derivative", "equity method", "investment"),
    "pretax_income": ("income tax", "segment", "other income"),
    "tax_provision": ("income tax", "taxes on income"),
    "effective_tax_rate_pct": ("income tax", "taxes on income"),
    "net_income": ("net income per share", "earnings per share", "income tax", "segment"),
    "net_margin_pct": ("segment", "income tax"),
    "basic_eps": ("earnings per share", "net income per share", "stockholders' equity", "shareholders' equity"),
    "diluted_eps": ("earnings per share", "net income per share", "stock-based", "share-based", "convertible"),
    "basic_shares_m": ("earnings per share", "net income per share", "stockholders' equity", "repurchase"),
    "diluted_shares_m": ("earnings per share", "net income per share", "stock-based", "share-based", "repurchase"),
    "dividends_per_share": ("dividend", "stockholders' equity", "shareholders' equity"),
    # Balance Sheet
    "cash_equiv": ("cash", "marketable securit", "fair value", "financial instrument"),
    "short_term_inv": ("marketable securit", "fair value", "financial instrument", "investment"),
    "total_cash": ("cash", "marketable securit", "fair value", "financial instrument"),
    "receivables": ("receivable", "allowance", "concentration", "balance sheet detail", "revenue"),
    "inventory": ("inventor", "balance sheet detail", "commitment"),
    "other_current_assets": ("balance sheet detail", "other assets", "prepaid", "derivative"),
    "current_assets": ("cash", "marketable securit", "receivable", "inventor", "balance sheet detail"),
    "net_ppe": ("property", "plant and equipment", "property and equipment", "accounting polic"),
    "operating_lease_assets": ("lease",),
    "goodwill": ("goodwill", "business combination", "acquisition", "intangible"),
    "intangible_assets": ("intangible", "goodwill", "business combination", "acquisition"),
    "long_term_inv": ("marketable securit", "investment", "fair value", "equity method", "strategic"),
    "deferred_tax_assets": ("income tax", "taxes on income"),
    "other_noncurrent_assets": ("other assets", "balance sheet detail", "lease", "investment"),
    "total_assets": ("segment", "property", "goodwill", "marketable securit"),
    "accounts_payable": ("balance sheet detail", "supplier", "commitment"),
    "accrued_liabilities": ("accrued", "balance sheet detail", "restructur", "commitment", "contingenc", "warranty"),
    "short_term_debt": ("debt", "borrowing", "commercial paper", "credit facilit", "senior note"),
    "deferred_rev_curr": ("revenue", "deferred revenue", "contract with customer", "remaining performance"),
    "lease_liab_curr": ("lease",),
    "other_current_liab": ("accrued", "balance sheet detail", "contingenc", "restructur"),
    "current_liabilities": ("debt", "accrued", "lease", "revenue", "balance sheet detail"),
    "long_term_debt": ("debt", "borrowing", "credit facilit", "senior note", "convertible", "financing"),
    "lease_liab_noncurr": ("lease",),
    "deferred_rev_noncurr": ("revenue", "deferred revenue", "contract with customer", "remaining performance"),
    "other_noncurr_liab": ("income tax", "contingenc", "commitment", "pension", "benefit", "other liabilit"),
    "total_liabilities": ("debt", "lease", "commitment", "contingenc", "income tax"),
    "common_stock_apic": ("stockholders' equity", "shareholders' equity", "stock-based", "share-based"),
    "retained_earnings": ("stockholders' equity", "shareholders' equity", "dividend", "repurchase"),
    "aoci": ("accumulated other comprehensive", "comprehensive income", "derivative", "foreign currency"),
    "treasury_stock": ("repurchase", "treasury", "stockholders' equity", "shareholders' equity"),
    "stockholders_equity": ("stockholders' equity", "shareholders' equity", "repurchase", "dividend", "stock-based"),
    "total_debt": ("debt", "borrowing", "credit facilit", "senior note", "commercial paper"),
    "net_debt": ("debt", "marketable securit", "cash"),
    "working_capital": ("receivable", "inventor", "balance sheet detail", "accrued"),
    "shares_ending_m": ("stockholders' equity", "shareholders' equity", "repurchase", "earnings per share"),
    # Cash Flow Statement
    "net_income_cf": ("segment", "income tax", "earnings per share"),
    "da_cf": ("property", "intangible", "depreciation", "amortization", "accounting polic"),
    "sbc": ("stock-based", "share-based", "equity incentive", "stock compensation"),
    "deferred_tax_cf": ("income tax", "taxes on income"),
    "chg_receivables": ("receivable", "revenue", "concentration"),
    "chg_inventory": ("inventor", "commitment"),
    "chg_payables": ("balance sheet detail", "supplier", "accrued"),
    "other_operating_cf": ("supplemental cash", "restructur", "lease", "accrued", "impairment"),
    "operating_cf": ("supplemental cash", "stock-based", "share-based", "income tax", "inventor", "receivable"),
    "capex": ("property", "plant and equipment", "property and equipment", "segment", "commitment"),
    "acquisitions": ("business combination", "acquisition", "goodwill", "intangible"),
    "purchases_securities": ("marketable securit", "fair value", "investment"),
    "sales_maturities_sec": ("marketable securit", "fair value", "investment"),
    "investing_cf": ("property", "business combination", "acquisition", "marketable securit"),
    "debt_issued": ("debt", "borrowing", "senior note", "credit facilit", "convertible"),
    "debt_repaid": ("debt", "borrowing", "senior note", "credit facilit"),
    "buybacks": ("repurchase", "stockholders' equity", "shareholders' equity", "treasury"),
    "dividends_paid": ("dividend", "stockholders' equity", "shareholders' equity"),
    "stock_issued": ("stock-based", "share-based", "stockholders' equity", "shareholders' equity"),
    "financing_cf": ("debt", "repurchase", "dividend", "stockholders' equity", "shareholders' equity"),
    "free_cf": ("property", "plant and equipment", "stock-based", "share-based", "segment"),
    "fcf_margin_pct": ("property", "revenue", "segment"),
    "fcf_conversion_pct": ("stock-based", "share-based", "property", "inventor", "receivable"),
    "net_cash_chg": ("cash", "marketable securit", "supplemental cash"),
}

_ALL_STATEMENT_SPECS: dict[str, tuple[str, XbrlLineSpec]] = {}
for _stmt_kind, _spec_list in (
    ("income", SEC_INCOME_SPEC),
    ("balance", SEC_BALANCE_SPEC),
    ("cashflow", SEC_CASHFLOW_SPEC),
):
    for _sp in _spec_list:
        _ALL_STATEMENT_SPECS[_sp.key] = (_stmt_kind, _sp)


def _clean_space(text: str) -> str:
    return _WHITESPACE_RE.sub(" ", html.unescape(text or "").replace("\xa0", " ")).strip()


def _normalize_title_tokens(title: str) -> set[str]:
    m = _NOTE_NUM_RE.match(title.strip())
    core = m.group(2) if m and m.group(2).strip() else title
    cleaned = _NON_ALNUM_RE.sub(" ", core.lower())
    stop = {
        "and", "the", "of", "in", "to", "for", "on", "note", "notes", "summary",
        "schedule", "other", "related", "information", "disclosure", "disclosures", "detail", "details",
    }
    out: set[str] = set()
    for tok in cleaned.split():
        if len(tok) <= 1 or tok in stop:
            continue
        if tok.endswith("ies") and len(tok) > 5:
            tok = tok[:-3] + "y"
        elif tok.endswith("es") and len(tok) > 4 and tok[-3] in ("x", "s", "z", "h"):
            tok = tok[:-2]
        elif tok.endswith("s") and len(tok) > 4 and not tok.endswith("ss"):
            tok = tok[:-1]
        if tok not in stop:
            out.add(tok)
    return out


def classify_note_category(title: str) -> tuple[str, str, int]:
    """Return (category_id, category_label, priority_score) for a SEC footnote title."""
    low = title.lower()
    # Deprioritize pure boilerplate pronouncements / subsequent events unless paired with real events
    if "recently issued" in low or "new accounting" in low or "recent accounting" in low:
        return ("ACCOUNTING_POLICIES", "Accounting Policies", 40)
    if "quarterly financial" in low or "unaudited quarterly" in low:
        return ("OTHER", "Other Disclosures", 35)
    for cat_id, cat_label, prio, keywords in NOTE_CATEGORY_RULES:
        if any(kw in low for kw in keywords):
            return (cat_id, cat_label, prio)
    return ("OTHER", "Other Disclosures", 60)


def parse_filing_summary_notes(summary_xml: str) -> list[dict[str, Any]]:
    """
    Parse SEC EDGAR FilingSummary.xml and return all primary Financial Statement Notes
    (cleanly excluding Statements, Cover pages, Tables-only duplicates, and XBRL Details).
    """
    try:
        root = ET.fromstring(summary_xml)
    except ET.ParseError:
        return []

    raw_reports: list[dict[str, Any]] = []
    for idx, rep in enumerate(root.findall(".//Report")):
        short = _clean_space(rep.findtext("ShortName") or "")
        long_name = _clean_space(rep.findtext("LongName") or "")
        menu_cat = _clean_space(rep.findtext("MenuCategory") or "")
        fname = _clean_space(rep.findtext("HtmlFileName") or "")
        pos_raw = (rep.findtext("Position") or "").strip()
        try:
            pos = int(pos_raw)
        except ValueError:
            pos = idx + 1
        if not short or not fname or not fname.lower().endswith((".htm", ".html")):
            continue
        raw_reports.append(
            {
                "short_name": short,
                "long_name": long_name,
                "menu_category": menu_cat,
                "html_file": fname,
                "position": pos,
            }
        )

    has_menu_cats = any(r["menu_category"] for r in raw_reports)
    selected: list[dict[str, Any]] = []
    seen_files: set[str] = set()

    for r in raw_reports:
        mc = r["menu_category"].lower()
        ln = r["long_name"].lower()
        sn = r["short_name"].lower()
        if r["html_file"] in seen_files:
            continue

        is_note = False
        if has_menu_cats:
            if mc == "notes":
                is_note = True
        else:
            # Fallback for older/non-standard FilingSummary.xml without MenuCategory
            if (
                "disclosure" in ln
                and "(tables)" not in ln
                and "(details)" not in ln
                and "(policies)" not in ln
                and "parenthetical" not in sn
                and not sn.startswith(("cover", "document and entity"))
            ):
                is_note = True

        if not is_note:
            continue

        # Skip pure statement duplicates mis-tagged as notes
        if any(
            bad in sn
            for bad in (
                "document and entity information",
                "consolidated statements of",
                "consolidated balance sheets",
                "consolidated statements of cash",
                "consolidated statements of stockholders",
                "consolidated statements of shareholders",
            )
        ):
            continue

        seen_files.add(r["html_file"])
        selected.append(r)

    # Also keep one Accounting Policies report if no Policies note appeared under MenuCategory=Notes
    has_policy_note = any("accounting polic" in r["short_name"].lower() for r in selected)
    if not has_policy_note:
        for r in raw_reports:
            if r["menu_category"].lower() == "policies" and r["html_file"] not in seen_files:
                if "significant accounting" in r["short_name"].lower() or "summary of" in r["short_name"].lower():
                    seen_files.add(r["html_file"])
                    selected.insert(0, r)
                    break

    selected.sort(key=lambda x: x["position"])

    # Assign clean unique note IDs (N1, N2, ... or parsed official Note number if unique)
    used_ids: set[str] = set()
    out: list[dict[str, Any]] = []
    for seq, r in enumerate(selected, start=1):
        short = r["short_name"]
        m = _NOTE_NUM_RE.match(short)
        if m:
            num_tok = m.group(1).upper()
            cand_id = f"N{num_tok}"
            clean_title = m.group(2).strip() or short
        else:
            cand_id = f"N{seq}"
            clean_title = short

        if cand_id in used_ids:
            cand_id = f"N{seq}"
            while cand_id in used_ids:
                seq += 1
                cand_id = f"N{seq}"
        used_ids.add(cand_id)

        cat_id, cat_label, priority = classify_note_category(clean_title)
        out.append(
            {
                "note_id": cand_id,
                "position": r["position"],
                "raw_title": short,
                "title": clean_title,
                "html_file": r["html_file"],
                "category": cat_id,
                "category_label": cat_label,
                "priority": priority,
            }
        )

    return out


def _compact_sec_table_row(raw_cells: list[str]) -> list[str]:
    """
    SEC EDGAR R*.htm tables put '<th colspan="2">2026</th>' above '<td>$</td><td>254,098</td>'.
    Merging '$' + '254,098' LEFTWARDS into the '$' slot puts '$254,098' directly beneath the
    spanned '2026' header cell while leaving the right half empty for clean global column pruning.
    """
    cells = [_clean_space(c) for c in raw_cells]
    n = len(cells)
    for i in range(n):
        c = cells[i]
        if c in ("$", "€", "£", "¥") and i + 1 < n and cells[i + 1]:
            cells[i] = f"{c}{cells[i + 1]}"
            cells[i + 1] = ""
        elif c == "(" and i + 1 < n and cells[i + 1]:
            cells[i] = f"({cells[i + 1]}"
            cells[i + 1] = ""
        elif c in ("%", ")", "x", "X") and i > 0:
            j = i - 1
            while j >= 0 and not cells[j]:
                j -= 1
            if j >= 0:
                cells[j] = f"{cells[j]}{c}"
                cells[i] = ""
    return cells


def _align_spanned_numeric_columns(rows: list[list[str]], header_row_idx: int = 0) -> list[list[str]]:
    """
    After merging '$' leftwards, subsequent rows without a '$' sign still have ['', '29,984']
    under ['2026', '']. Shift those orphan right-half numbers left into the matching header column
    so every row aligns cleanly under its year header before empty columns are pruned.
    """
    if len(rows) < 2:
        return rows
    max_cols = max(len(r) for r in rows)
    grid = [r + [""] * (max_cols - len(r)) for r in rows]

    h_idx = min(max(0, header_row_idx), len(grid) - 1)
    header = grid[h_idx]
    for c in range(1, max_cols - 1):
        if header[c].strip() and not header[c + 1].strip():
            for r_idx in range(h_idx + 1, len(grid)):
                if not grid[r_idx][c].strip() and grid[r_idx][c + 1].strip():
                    grid[r_idx][c] = grid[r_idx][c + 1]
                    grid[r_idx][c + 1] = ""
    return grid


def _prune_empty_columns(rows: list[list[str]], header_row_idx: int = 0) -> list[list[str]]:
    if not rows:
        return []
    aligned = _align_spanned_numeric_columns(rows, header_row_idx=header_row_idx)
    max_cols = max(len(r) for r in aligned)
    padded = [r + [""] * (max_cols - len(r)) for r in aligned]
    keep_cols = [c for c in range(max_cols) if any(row[c].strip() for row in padded)]
    if not keep_cols:
        return []
    return [[row[c] for c in keep_cols] for row in padded]


class _SecNoteHtmlParser(HTMLParser):
    """Lightweight stdlib HTML parser extracting clean narrative blocks and structured financial tables."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._table_stack: list[dict[str, Any]] = []
        self._in_cell = False
        self._cell_is_header = False
        self._cell_colspan = 1
        self._cell_buf: list[str] = []

        self._block_buf: list[str] = []
        self.paragraphs: list[str] = []
        self.raw_tables: list[dict[str, Any]] = []

    def _flush_block(self) -> None:
        if not self._block_buf:
            return
        text = _clean_space(" ".join(self._block_buf))
        self._block_buf.clear()
        if len(text) >= 24:
            self.paragraphs.append(text)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in ("script", "style", "head", "noscript"):
            self._skip_depth += 1
            return
        if self._skip_depth > 0:
            return

        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if t == "table":
            # Flush prose before entering a nested financial table
            if len(self._table_stack) <= 1:
                self._flush_block()
            cls = attr_map.get("class", "").lower()
            is_outer_report = "report" in cls and len(self._table_stack) == 0
            self._table_stack.append(
                {
                    "is_outer_report": is_outer_report,
                    "rows": [],
                    "current_row": None,
                    "current_row_headers": False,
                }
            )
            return

        if t == "tr" and self._table_stack:
            top = self._table_stack[-1]
            top["current_row"] = []
            top["current_row_headers"] = True
            return

        if t in ("td", "th") and self._table_stack:
            top = self._table_stack[-1]
            # Inside SEC's outer <table class="report">, narrative paragraphs sit inside <td class="text">
            if top["is_outer_report"] and len(self._table_stack) == 1:
                if "text" in attr_map.get("class", "").lower():
                    return
            self._in_cell = True
            self._cell_is_header = t == "th"
            try:
                cs = int(attr_map.get("colspan", "1") or "1")
                self._cell_colspan = max(1, min(cs, 6))
            except ValueError:
                self._cell_colspan = 1
            self._cell_buf = []
            return

        if t in ("p", "div", "li", "h1", "h2", "h3", "h4", "br") and not self._in_cell:
            self._flush_block()

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in ("script", "style", "head", "noscript"):
            if self._skip_depth > 0:
                self._skip_depth -= 1
            return
        if self._skip_depth > 0:
            return

        if t in ("td", "th") and self._in_cell and self._table_stack:
            top = self._table_stack[-1]
            cell_txt = _clean_space(" ".join(self._cell_buf))
            span = self._cell_colspan
            self._in_cell = False
            self._cell_colspan = 1
            self._cell_buf = []
            if top["current_row"] is not None:
                top["current_row"].append(cell_txt)
                if span > 1:
                    top["current_row"].extend([""] * (span - 1))
                if not self._cell_is_header and cell_txt:
                    top["current_row_headers"] = False
            return

        if t == "tr" and self._table_stack:
            top = self._table_stack[-1]
            row = top.get("current_row")
            if row:
                compacted = _compact_sec_table_row(row)
                if any(c.strip() for c in compacted):
                    top["rows"].append((compacted, bool(top.get("current_row_headers"))))
            top["current_row"] = None
            return

        if t == "table" and self._table_stack:
            tbl = self._table_stack.pop()
            if not tbl["is_outer_report"] and tbl["rows"]:
                self.raw_tables.append(tbl)
            return

        if t in ("p", "div", "li", "h1", "h2", "h3", "h4") and not self._in_cell:
            self._flush_block()

    def handle_data(self, data: str) -> None:
        if self._skip_depth > 0:
            return
        if not data or not data.strip():
            return
        if self._in_cell:
            self._cell_buf.append(data)
        else:
            self._block_buf.append(data)


def _detect_unit_hint(text: str) -> str:
    low = text[:3500].lower()
    if re.search(r"\b(?:in\s+billions|\$\s*in\s+billions)\b", low):
        return "in billions"
    if re.search(r"\b(?:in\s+thousands|\$\s*in\s+thousands)\b", low):
        return "in thousands"
    if re.search(r"\b(?:in\s+millions|\$\s*in\s+millions)\b", low):
        return "in millions"
    return ""


def _is_numeric_cell(cell: str) -> bool:
    s = cell.strip().replace("$", "").replace(",", "").replace("%", "").replace("(", "").replace(")", "").replace("—", "").replace("-", "").strip()
    if not s:
        return False
    try:
        float(s)
        return True
    except ValueError:
        return False


def _is_date_or_year_cell(cell: str) -> bool:
    s = cell.strip()
    if not s:
        return False
    if re.fullmatch(r"(?:FY)?20\d{2}", s, re.IGNORECASE):
        return True
    if re.search(r"\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+20\d{2}\b", s, re.IGNORECASE):
        return True
    return False


def _clean_extracted_tables(raw_tables: list[dict[str, Any]], fallback_unit: str) -> list[dict[str, Any]]:
    """Filter raw HTML tables down to clean numeric financial schedules (max 6 per Note)."""
    cleaned_tables: list[dict[str, Any]] = []
    for tbl in raw_tables:
        row_tuples = tbl.get("rows") or []
        if len(row_tuples) < 2:
            continue
        raw_matrix = [r[0] for r in row_tuples]

        # Find how many leading non-numeric header/banner rows exist (up to 4)
        first_data_idx = 1
        for idx in range(min(4, len(raw_matrix))):
            non_empty = [c for c in raw_matrix[idx] if c.strip()]
            if not non_empty:
                continue
            num_in_row = sum(
                1
                for c in non_empty[1:]
                if _is_numeric_cell(c) and not _is_date_or_year_cell(c)
            )
            if num_in_row == 0:
                first_data_idx = idx + 1
            else:
                break

        if first_data_idx >= len(raw_matrix):
            continue

        # Identify best date/column header row among leading header rows (skipping pure "(In millions)" / "Year Ended" banners)
        header_rows_raw = raw_matrix[:first_data_idx]
        extracted_unit = ""
        meaningful_header_rows: list[list[str]] = []
        for hr in header_rows_raw:
            hr_joined = " ".join(c for c in hr if c.strip())
            if not hr_joined:
                continue
            u = _detect_unit_hint(hr_joined)
            if u and not extracted_unit:
                extracted_unit = u
            non_empty_cells = [c.strip() for c in hr if c.strip()]
            # Drop single-cell banner rows like ["Year Ended"] or ["(In millions)"] from column headers
            if len(non_empty_cells) == 1 and _UNIT_BANNER_RE.match(non_empty_cells[0]):
                continue
            meaningful_header_rows.append(hr)

        if not meaningful_header_rows:
            meaningful_header_rows = [header_rows_raw[-1]]

        # Combine meaningful multi-row headers into 1 clean row, then align spanned data columns under it
        max_c = max(len(r) for r in raw_matrix)
        merged_hdr: list[str] = []
        for c_i in range(max_c):
            bits = []
            for hr in meaningful_header_rows:
                val = hr[c_i].strip() if c_i < len(hr) else ""
                if val and val not in bits:
                    bits.append(val)
            merged_hdr.append(" ".join(bits))

        combined_matrix = [merged_hdr] + raw_matrix[first_data_idx:]
        pruned = _prune_empty_columns(combined_matrix, header_row_idx=0)
        if not pruned or len(pruned) < 2 or len(pruned[0]) < 2:
            continue

        num_cells = sum(1 for row in pruned[1:] for cell in row[1:] if _is_numeric_cell(cell))
        if num_cells < 2:
            continue

        headers = pruned[0]
        data_rows = [r for r in pruned[1:] if any(c.strip() for c in r)]
        if not data_rows:
            continue

        # Truncate mega-tables cleanly so payloads stay fast & readable
        headers = [h[:64] for h in headers[:9]]
        trimmed_rows = [[c[:96] for c in r[: len(headers)]] for r in data_rows[:24]]
        table_text = " ".join(headers) + " " + " ".join(trimmed_rows[0])
        unit_hint = extracted_unit or _detect_unit_hint(table_text) or fallback_unit

        cleaned_tables.append(
            {
                "headers": headers,
                "rows": trimmed_rows,
                "row_count": len(data_rows),
                "unit_hint": unit_hint,
            }
        )
        if len(cleaned_tables) >= 6:
            break
    return cleaned_tables


def parse_sec_note_html(raw_html: str) -> dict[str, Any]:
    """Parse one SEC EDGAR R*.htm Footnote into clean narrative, structured tables, highlights & XBRL tags."""
    xbrl_tags = sorted(set(_DEFREF_GAAP_RE.findall(raw_html) + _USGAAP_PREFIX_RE.findall(raw_html)))

    parser = _SecNoteHtmlParser()
    try:
        parser.feed(raw_html)
        parser.close()
    except Exception:
        pass
    parser._flush_block()

    # Deduplicate paragraphs while preserving order and filtering SEC XBRL viewer chrome
    seen_p: set[str] = set()
    paragraphs: list[str] = []
    for p in parser.paragraphs:
        low = p.lower()
        if _XBRL_VIEWER_HEADER_RE.match(p):
            continue
        if "idea: xbrl document" in low:
            continue
        if low.startswith(("12 months ended", "3 months ended", "6 months ended", "9 months ended", "v3.")):
            continue
        if p in seen_p:
            continue
        seen_p.add(p)
        paragraphs.append(p)

    full_text = "\n\n".join(paragraphs)
    unit_hint = _detect_unit_hint(full_text) or _detect_unit_hint(raw_html[:8000])
    tables = _clean_extracted_tables(parser.raw_tables, unit_hint)

    # Extract high-signal sentences for fast previews & token-efficient LLM prompts
    highlights: list[str] = []
    seen_h: set[str] = set()
    for p in paragraphs:
        # Split into sentences carefully without breaking on "$1.4" or "Inc."
        sentences = re.split(r"(?<=[.!?])\s+(?=[A-Z])", p)
        for sent in sentences:
            s = sent.strip()
            if 35 <= len(s) <= 420 and _HIGH_SIGNAL_SENTENCE_RE.search(s):
                if s not in seen_h:
                    seen_h.add(s)
                    highlights.append(s)
                if len(highlights) >= 12:
                    break
        if len(highlights) >= 12:
            break

    # Fallback snippet if prose was short or mostly tabular
    if not highlights and paragraphs:
        highlights = [p[:360] for p in paragraphs[:4]]

    return {
        "unit_hint": unit_hint,
        "xbrl_concepts": xbrl_tags[:60],
        "paragraph_count": len(paragraphs),
        "char_count": len(full_text),
        "excerpt": "\n\n".join(paragraphs[:8])[:3600],
        "highlights": highlights,
        "tables": tables,
    }


def build_row_note_map(notes: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """
    Deterministically map every Income, Balance Sheet, and Cash Flow row key to its backing SEC Notes
    using verified XBRL concept overlap + curated US-GAAP taxonomy keywords.
    Also populates `mapped_rows` directly onto each note dict for bidirectional navigation.
    """
    note_to_rows: dict[str, list[str]] = {n["note_id"]: [] for n in notes}
    row_note_map: dict[str, list[dict[str, Any]]] = {}

    for row_key, (stmt_kind, spec) in _ALL_STATEMENT_SPECS.items():
        spec_concepts = set(spec.concepts)
        keywords = LINE_ITEM_KEYWORDS.get(row_key, ())
        scored: list[tuple[int, dict[str, Any], list[str]]] = []

        for note in notes:
            score = 0
            reasons: list[str] = []
            note_concepts = set(note.get("xbrl_concepts") or [])
            title_low = f"{note.get('title', '')} {note.get('raw_title', '')}".lower()
            is_policy_only = note.get("category") == "ACCOUNTING_POLICIES"

            # Prevent EPS / SBC notes from polluting unrelated top-line / OpEx rows via incidental table mentions
            is_eps_note = "per share" in title_low or "earnings per" in title_low
            is_sbc_note = "stock-based" in title_low or "share-based" in title_low
            if is_eps_note and row_key in ("rd_expense", "sga_expense", "sales_marketing", "general_admin", "total_revenue", "cost_of_revenue"):
                continue
            if is_sbc_note and row_key in ("total_revenue", "gross_profit", "gross_margin_pct"):
                continue

            shared_concepts = sorted(spec_concepts & note_concepts)
            if shared_concepts:
                score += 28 + min(24, len(shared_concepts) * 12)
                reasons.append(f"XBRL:{shared_concepts[0]}")

            kw_hits = [kw for kw in keywords if kw in title_low]
            if kw_hits:
                base_pts = 14 if is_policy_only else 26
                score += base_pts + min(12, (len(kw_hits) - 1) * 6)
                reasons.append(f"Topic:{kw_hits[0]}")

            # Also check first table headers if no title match yet (helps "Supplemental Balance Sheet Details")
            if score == 0 and keywords and not is_policy_only:
                tbl_text = " ".join(
                    " ".join(t.get("headers") or []) + " " + " ".join(r[0] for r in (t.get("rows") or [])[:12] if r)
                    for t in (note.get("tables") or [])[:3]
                ).lower()
                if row_key in ("total_revenue", "gross_profit", "gross_margin_pct"):
                    tbl_text = tbl_text.replace("cost of revenue", "").replace("cost of sales", "")
                tbl_hits = [kw for kw in keywords if len(kw) >= 5 and kw in tbl_text]
                if tbl_hits:
                    score += 16
                    reasons.append(f"Table:{tbl_hits[0]}")

            # Also check prose highlights for named deal/event notes (e.g., "Groq" discussing goodwill/intangibles/acquisition)
            if score == 0 and keywords and not is_policy_only and note.get("category") == "OTHER":
                prose_low = " ".join((note.get("highlights") or [])[:4]).lower()
                prose_hits = [kw for kw in keywords if len(kw) >= 6 and kw in prose_low]
                if prose_hits:
                    score += 18
                    reasons.append(f"Disclosure:{prose_hits[0]}")

            if score >= 14:
                scored.append((score, note, reasons))

        scored.sort(key=lambda x: (-x[0], x[1].get("position", 999)))
        # Keep top 4 most relevant notes per line item (preventing policy-note noise)
        picked: list[dict[str, Any]] = []
        policy_used = False
        for sc, note, reasons in scored:
            if note.get("category") == "ACCOUNTING_POLICIES":
                if policy_used or len(picked) >= 2:
                    continue
                policy_used = True
            picked.append(
                {
                    "note_id": note["note_id"],
                    "title": note["title"],
                    "category": note["category"],
                    "sec_url": note.get("sec_url", ""),
                    "match_score": sc,
                    "match_reason": reasons[0] if reasons else "GAAP",
                }
            )
            if row_key not in note_to_rows[note["note_id"]]:
                note_to_rows[note["note_id"]].append(row_key)
            if len(picked) >= 4:
                break

        if picked:
            row_note_map[row_key] = picked

    for note in notes:
        note["mapped_rows"] = note_to_rows.get(note["note_id"], [])[:12]

    return row_note_map


def compute_prior_filing_diff(
    current_notes: list[dict[str, Any]],
    prior_notes: list[dict[str, Any]],
    prior_meta: dict[str, Any] | None,
) -> dict[str, Any]:
    """Compare current filing's Note index against the prior-year 10-K Note index via token Jaccard similarity."""
    if not prior_notes or not prior_meta:
        return {
            "available": False,
            "prior_filing": prior_meta,
            "added_notes": [],
            "removed_notes": [],
            "continuing_count": 0,
        }

    prior_tokens = [(p, _normalize_title_tokens(p["title"])) for p in prior_notes]
    matched_prior_ids: set[str] = set()
    added_notes: list[dict[str, Any]] = []
    continuing_count = 0

    for cur in current_notes:
        cur_toks = _normalize_title_tokens(cur["title"])
        best_sim = 0.0
        best_prior: dict[str, Any] | None = None
        for pr, p_toks in prior_tokens:
            if not cur_toks or not p_toks:
                continue
            inter = len(cur_toks & p_toks)
            union = len(cur_toks | p_toks)
            sim = inter / union if union else 0.0
            # Exact subset containment (e.g. "Debt" vs "Long-Term Debt") counts as a match
            if inter > 0 and (cur_toks <= p_toks or p_toks <= cur_toks):
                sim = max(sim, 0.72)
            if sim > best_sim:
                best_sim = sim
                best_prior = pr

        if best_sim >= 0.42 and best_prior is not None:
            matched_prior_ids.add(best_prior["note_id"])
            continuing_count += 1
            cur["prior_match"] = {
                "note_id": best_prior["note_id"],
                "title": best_prior["title"],
                "is_new": False,
            }
        else:
            cur["prior_match"] = {"note_id": None, "title": None, "is_new": True}
            # Boost brand-new notes (e.g. major new acquisition, restructuring, or partnership note) so AI never drops them
            cur["priority"] = min(99, int(cur.get("priority", 60)) + 28)
            added_notes.append(
                {
                    "note_id": cur["note_id"],
                    "title": cur["title"],
                    "category": cur["category"],
                    "sec_url": cur.get("sec_url", ""),
                }
            )

    removed_notes = [
        {"note_id": pr["note_id"], "title": pr["title"], "category": pr["category"]}
        for pr in prior_notes
        if pr["note_id"] not in matched_prior_ids
    ]

    return {
        "available": True,
        "prior_filing": prior_meta,
        "added_notes": added_notes,
        "removed_notes": removed_notes,
        "continuing_count": continuing_count,
    }


def _format_filing_label(form: str, report_date: str, filing_date: str) -> str:
    ref = report_date or filing_date or ""
    yr = ref[:4] if len(ref) >= 4 else ""
    if form.startswith("10-K") or form.startswith("20-F"):
        return f"FY{yr} {form}" if yr else form
    if form.startswith("10-Q") and len(ref) >= 7:
        try:
            mo = int(ref[5:7])
            q = (mo - 1) // 3 + 1
            return f"Q{q} {yr} {form}"
        except ValueError:
            pass
    return f"{form} ({filing_date})"


class SecFootnotesProvider:
    """Deterministic SEC EDGAR 10-K / 10-Q Footnotes & Line-Item Attribution Provider."""

    def __init__(self, edgar: SecEdgarProvider) -> None:
        self.edgar = edgar

    def _get_submissions_filings(self, cik: str, force: bool = False) -> dict[str, Any] | None:
        cache_key = f"sec:submissions:filings:v1:{cik}"
        if not force:
            cached = self.edgar.warehouse.get_snapshot(cache_key)
            if cached is not None and cached[1] <= 21600 and isinstance(cached[0], dict):
                return cached[0]
        try:
            resp = self.edgar._sec_get(f"https://data.sec.gov/submissions/CIK{cik}.json")
            data = resp.json()
        except Exception:
            return None

        recent = (data.get("filings") or {}).get("recent") or {}
        forms = recent.get("form") or []
        f_dates = recent.get("filingDate") or []
        r_dates = recent.get("reportDate") or []
        accs = recent.get("accessionNumber") or []
        prim_docs = recent.get("primaryDocument") or []
        n = min(len(forms), len(f_dates), len(accs))

        filings_10k: list[dict[str, Any]] = []
        filings_10q: list[dict[str, Any]] = []
        for i in range(n):
            form = str(forms[i]).strip().upper()
            fdate = str(f_dates[i])
            rdate = str(r_dates[i]) if i < len(r_dates) else ""
            acc = str(accs[i])
            pdoc = str(prim_docs[i]) if i < len(prim_docs) else ""
            rec = {
                "form": form,
                "filing_date": fdate,
                "report_date": rdate,
                "accession_number": acc,
                "primary_document": pdoc,
                "label": _format_filing_label(form, rdate, fdate),
            }
            if form in ("10-K", "20-F", "40-F") and len(filings_10k) < 3:
                filings_10k.append(rec)
            elif form == "10-Q" and len(filings_10q) < 4:
                filings_10q.append(rec)

        bundle = {
            "entity_name": str(data.get("name") or ""),
            "cik": cik,
            "filings_10k": filings_10k,
            "filings_10q": filings_10q,
        }
        self.edgar.warehouse.put_snapshot(cache_key, bundle)
        return bundle

    def fetch_filing_footnotes(
        self,
        symbol: str,
        filing_kind: str = "10-K",
        accession: str | None = None,
        force: bool = False,
    ) -> dict[str, Any]:
        """
        Fetch and deterministically extract all Financial Statement Notes, clean tables,
        XBRL line-item pairings, and Prior-10-K Note Diff for a US SEC filer.
        """
        sym = symbol.strip().upper()
        cik, sec_name = self.edgar.resolve_cik(sym)
        if not cik:
            return {
                "symbol": sym,
                "status": "UNAVAILABLE",
                "reason": f"No SEC EDGAR CIK found for {sym}. Footnote Intelligence supports US SEC-reporting public companies (10-K / 10-Q).",
                "cik": None,
                "entity_name": sec_name or sym,
                "active_filing": None,
                "available_filings": [],
                "notes": [],
                "row_note_map": {},
                "filing_diff": {"available": False, "added_notes": [], "removed_notes": [], "continuing_count": 0},
            }

        sub = self._get_submissions_filings(cik, force=force)
        if not sub:
            return {
                "symbol": sym,
                "status": "ERROR",
                "reason": f"Unable to reach SEC EDGAR submissions feed for {sym} (CIK {cik}).",
                "cik": cik,
                "entity_name": sec_name or sym,
                "active_filing": None,
                "available_filings": [],
                "notes": [],
                "row_note_map": {},
                "filing_diff": {"available": False, "added_notes": [], "removed_notes": [], "continuing_count": 0},
            }

        entity_name = sub.get("entity_name") or sec_name or sym
        filings_10k: list[dict[str, Any]] = sub.get("filings_10k") or []
        filings_10q: list[dict[str, Any]] = sub.get("filings_10q") or []

        latest_10k = filings_10k[0] if filings_10k else None
        prior_10k = filings_10k[1] if len(filings_10k) > 1 else None
        latest_10q = filings_10q[0] if filings_10q else None

        # Build clean switcher pills: Latest 10-K (full annual baseline) + Latest 10-Q (if newer) + Prior 10-K
        available_filings: list[dict[str, Any]] = []
        if latest_10k:
            available_filings.append({**latest_10k, "role": "LATEST_10K", "is_newer_update": False})
        if latest_10q and (not latest_10k or latest_10q["filing_date"] > latest_10k["filing_date"]):
            available_filings.append({**latest_10q, "role": "LATEST_10Q", "is_newer_update": True})
        elif latest_10q:
            available_filings.append({**latest_10q, "role": "RECENT_10Q", "is_newer_update": False})
        if prior_10k:
            available_filings.append({**prior_10k, "role": "PRIOR_10K", "is_newer_update": False})

        # Select target filing
        target: dict[str, Any] | None = None
        if accession:
            for f in available_filings:
                if f["accession_number"] == accession:
                    target = f
                    break
        if target is None:
            want = filing_kind.strip().upper()
            if want == "10-Q" and latest_10q:
                target = next((f for f in available_filings if f["accession_number"] == latest_10q["accession_number"]), latest_10q)
            elif latest_10k:
                target = available_filings[0]
            elif latest_10q:
                target = available_filings[0]

        if not target:
            return {
                "symbol": sym,
                "status": "UNAVAILABLE",
                "reason": f"No recent 10-K or 10-Q filings found on SEC EDGAR for {sym} (CIK {cik}).",
                "cik": cik,
                "entity_name": entity_name,
                "active_filing": None,
                "available_filings": [],
                "notes": [],
                "row_note_map": {},
                "filing_diff": {"available": False, "added_notes": [], "removed_notes": [], "continuing_count": 0},
            }

        acc = target["accession_number"]
        cik_int = str(int(cik))
        acc_nodash = acc.replace("-", "")
        base_dir = f"https://www.sec.gov/Archives/edgar/data/{cik_int}/{acc_nodash}"
        filing_sec_url = (
            f"{base_dir}/{target['primary_document']}"
            if target.get("primary_document")
            else f"https://www.sec.gov/edgar/browse/?CIK={cik}"
        )

        # Check permanent DuckDB extraction cache (SEC accessions are immutable once filed!)
        extract_cache_key = f"sec:footnotes:extracted:v{EXTRACTION_SCHEMA_VERSION}:{cik}:{acc}"
        if not force:
            cached_ext = self.edgar.warehouse.get_snapshot(extract_cache_key)
            if cached_ext is not None and isinstance(cached_ext[0], dict) and cached_ext[0].get("notes"):
                payload = dict(cached_ext[0])
                # Always refresh available_filings list in case a newer 10-Q was filed since caching this 10-K
                payload["available_filings"] = available_filings
                payload["symbol"] = sym
                return payload

        # 1. Fetch FilingSummary.xml for active filing
        try:
            sum_resp = self.edgar._sec_get(f"{base_dir}/FilingSummary.xml")
            note_index = parse_filing_summary_notes(sum_resp.text)
        except Exception as exc:
            return {
                "symbol": sym,
                "status": "UNAVAILABLE",
                "reason": f"This filing ({target['label']}) does not expose an iXBRL FilingSummary.xml index ({exc}).",
                "cik": cik,
                "entity_name": entity_name,
                "active_filing": {**target, "sec_url": filing_sec_url, "cache_key": f"{cik}:{acc}:v{EXTRACTION_SCHEMA_VERSION}"},
                "available_filings": available_filings,
                "notes": [],
                "row_note_map": {},
                "filing_diff": {"available": False, "added_notes": [], "removed_notes": [], "continuing_count": 0},
            }

        # Select top MAX_NOTES_TO_FETCH notes by priority while preserving original filing order
        if len(note_index) > MAX_NOTES_TO_FETCH:
            ranked = sorted(note_index, key=lambda n: (-n["priority"], n["position"]))
            keep_ids = {n["note_id"] for n in ranked[:MAX_NOTES_TO_FETCH]}
            notes_to_fetch = [n for n in note_index if n["note_id"] in keep_ids]
        else:
            notes_to_fetch = note_index

        extracted_notes: list[dict[str, Any]] = []
        for meta in notes_to_fetch:
            r_url = f"{base_dir}/{meta['html_file']}"
            try:
                r_resp = self.edgar._sec_get(r_url)
                parsed_html = parse_sec_note_html(r_resp.text)
            except Exception:
                parsed_html = {
                    "unit_hint": "",
                    "xbrl_concepts": [],
                    "paragraph_count": 0,
                    "char_count": 0,
                    "excerpt": "",
                    "highlights": [],
                    "tables": [],
                }
            extracted_notes.append(
                {
                    **meta,
                    "sec_url": r_url,
                    **parsed_html,
                }
            )

        # 2. Deterministically pair every statement row <-> SEC Notes
        row_note_map = build_row_note_map(extracted_notes)

        # 3. Lightweight Prior-10-K Note Diff (1 tiny FilingSummary.xml fetch, zero R*.htm downloads!)
        compare_prior = prior_10k if target["accession_number"] == (latest_10k or {}).get("accession_number") else latest_10k
        prior_notes: list[dict[str, Any]] = []
        if compare_prior and compare_prior["accession_number"] != acc:
            p_nodash = compare_prior["accession_number"].replace("-", "")
            p_base = f"https://www.sec.gov/Archives/edgar/data/{cik_int}/{p_nodash}"
            try:
                p_resp = self.edgar._sec_get(f"{p_base}/FilingSummary.xml")
                prior_notes = parse_filing_summary_notes(p_resp.text)
            except Exception:
                prior_notes = []

        filing_diff = compute_prior_filing_diff(extracted_notes, prior_notes, compare_prior)

        result = {
            "symbol": sym,
            "status": "OK",
            "cik": cik,
            "entity_name": entity_name,
            "schema_version": EXTRACTION_SCHEMA_VERSION,
            "active_filing": {
                **target,
                "sec_url": filing_sec_url,
                "cache_key": f"{cik}:{acc}:v{EXTRACTION_SCHEMA_VERSION}",
                "total_notes_in_filing": len(note_index),
                "extracted_notes_count": len(extracted_notes),
            },
            "available_filings": available_filings,
            "notes": extracted_notes,
            "row_note_map": row_note_map,
            "filing_diff": filing_diff,
            "extracted_at": datetime.now(timezone.utc).isoformat(),
        }

        if extracted_notes:
            self.edgar.warehouse.put_snapshot(extract_cache_key, result)
        return result
