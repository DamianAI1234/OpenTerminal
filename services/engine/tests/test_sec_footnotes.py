"""Unit tests for SEC Footnote Extractor, Line-Item Pairer, Prior-Filing Diff & Footnote Intelligence."""

from __future__ import annotations

from pathlib import Path

from app.analytics.footnote_intelligence import (
    _build_deterministic_fallback_intelligence,
    _extract_json_object,
    _normalize_intelligence_payload,
    build_nonsec_statement_bundle,
    build_statement_snapshot,
    get_cached_intelligence,
    save_cached_intelligence,
)
from app.db.warehouse import WarehouseManager
from app.providers.sec_footnotes_provider import (
    build_row_note_map,
    compute_prior_filing_diff,
    parse_filing_summary_notes,
    parse_sec_note_html,
)

SAMPLE_FILING_SUMMARY = """<?xml version="1.0" encoding="utf-8"?>
<FilingSummary>
  <MyReports>
    <Report>
      <ShortName>Document and Entity Information</ShortName>
      <LongName>0000001 - Document - Document and Entity Information</LongName>
      <MenuCategory>Cover</MenuCategory>
      <HtmlFileName>R1.htm</HtmlFileName>
      <Position>1</Position>
    </Report>
    <Report>
      <ShortName>Consolidated Statements of Income</ShortName>
      <LongName>0000002 - Statement - Consolidated Statements of Income</LongName>
      <MenuCategory>Statements</MenuCategory>
      <HtmlFileName>R2.htm</HtmlFileName>
      <Position>2</Position>
    </Report>
    <Report>
      <ShortName>Note 4 - Revenue and Segment Information</ShortName>
      <LongName>0000010 - Disclosure - Revenue and Segment Information</LongName>
      <MenuCategory>Notes</MenuCategory>
      <HtmlFileName>R10.htm</HtmlFileName>
      <Position>10</Position>
    </Report>
    <Report>
      <ShortName>Note 8 - Long-Term Debt</ShortName>
      <LongName>0000014 - Disclosure - Long-Term Debt</LongName>
      <MenuCategory>Notes</MenuCategory>
      <HtmlFileName>R14.htm</HtmlFileName>
      <Position>14</Position>
    </Report>
    <Report>
      <ShortName>Note 8 - Long-Term Debt (Tables)</ShortName>
      <LongName>0000024 - Disclosure - Long-Term Debt (Tables)</LongName>
      <MenuCategory>Tables</MenuCategory>
      <HtmlFileName>R24.htm</HtmlFileName>
      <Position>24</Position>
    </Report>
    <Report>
      <ShortName>Note 12 - Restructuring Charges</ShortName>
      <LongName>0000018 - Disclosure - Restructuring Charges</LongName>
      <MenuCategory>Notes</MenuCategory>
      <HtmlFileName>R18.htm</HtmlFileName>
      <Position>18</Position>
    </Report>
  </MyReports>
</FilingSummary>
"""

SAMPLE_NOTE_HTML = """
<html><body>
<table class="report">
  <tr><td class="text">
    <p>In fiscal 2025, Data Center revenue rose to $115,186 million, representing 88% of total revenue.
    One direct customer accounted for 12% of total revenue in fiscal 2025. We also entered into
    $30.8 billion of unconditional purchase commitments for supply and capacity.</p>
    <table>
      <tr><th>Segment (in millions)</th><th></th><th>FY2025</th><th></th><th>FY2024</th></tr>
      <tr>
        <td><a onclick="top.Show.showAR( this, 'defref_us-gaap_RevenueFromContractWithCustomerExcludingAssessedTax', window );">Data Center</a></td>
        <td>$</td><td>115,186</td><td>$</td><td>47,525</td>
      </tr>
      <tr>
        <td>Gaming</td>
        <td>$</td><td>11,350</td><td>$</td><td>10,447</td>
      </tr>
      <tr>
        <td>Total Revenue</td>
        <td>$</td><td>130,497</td><td>$</td><td>60,922</td>
      </tr>
    </table>
  </td></tr>
</table>
</body></html>
"""


def test_parse_filing_summary_notes_excludes_statements_and_tables() -> None:
    notes = parse_filing_summary_notes(SAMPLE_FILING_SUMMARY)
    ids = [n["note_id"] for n in notes]
    assert ids == ["N4", "N8", "N12"]
    assert notes[0]["title"] == "Revenue and Segment Information"
    assert notes[0]["category"] == "REVENUE_SEGMENTS"
    assert notes[1]["category"] == "DEBT_LIQUIDITY"
    assert notes[2]["category"] == "RESTRUCTURING_LEGAL"


def test_parse_sec_note_html_merges_currency_cells_and_extracts_xbrl() -> None:
    parsed = parse_sec_note_html(SAMPLE_NOTE_HTML)
    assert "RevenueFromContractWithCustomerExcludingAssessedTax" in parsed["xbrl_concepts"]
    assert parsed["unit_hint"] == "in millions"
    assert len(parsed["tables"]) == 1
    tbl = parsed["tables"][0]
    assert tbl["rows"][0][0] == "Data Center"
    assert tbl["rows"][0][1] == "$115,186"
    assert tbl["rows"][0][2] == "$47,525"
    assert any("12%" in h for h in parsed["highlights"])


def test_row_note_map_and_prior_diff() -> None:
    cur_notes = parse_filing_summary_notes(SAMPLE_FILING_SUMMARY)
    parsed0 = parse_sec_note_html(SAMPLE_NOTE_HTML)
    cur_notes[0].update(parsed0)
    cur_notes[1].update({"xbrl_concepts": ["LongTermDebtNoncurrent"], "tables": [], "highlights": [], "excerpt": ""})
    cur_notes[2].update({"xbrl_concepts": ["RestructuringCharges"], "tables": [], "highlights": [], "excerpt": ""})

    row_map = build_row_note_map(cur_notes)
    assert "total_revenue" in row_map
    assert row_map["total_revenue"][0]["note_id"] == "N4"
    assert "long_term_debt" in row_map
    assert row_map["long_term_debt"][0]["note_id"] == "N8"
    assert "restructuring_charges" in row_map
    assert row_map["restructuring_charges"][0]["note_id"] == "N12"

    prior_notes = [
        {"note_id": "N4", "title": "Revenue & Segments", "category": "REVENUE_SEGMENTS"},
        {"note_id": "N8", "title": "Debt", "category": "DEBT_LIQUIDITY"},
        {"note_id": "N11", "title": "Acquisitions", "category": "ACQUISITIONS_GOODWILL"},
    ]
    diff = compute_prior_filing_diff(cur_notes, prior_notes, {"label": "FY2024 10-K"})
    assert diff["available"] is True
    assert [n["note_id"] for n in diff["added_notes"]] == ["N12"]
    assert [n["note_id"] for n in diff["removed_notes"]] == ["N11"]
    assert diff["continuing_count"] == 2


def test_json_extractor_fallback_and_duckdb_cache(tmp_path: Path) -> None:
    assert _extract_json_object('```json\n{"executive_brief": {"headline": "Test"}}\n```') == {
        "executive_brief": {"headline": "Test"}
    }

    cur_notes = parse_filing_summary_notes(SAMPLE_FILING_SUMMARY)
    cur_notes[0].update(parse_sec_note_html(SAMPLE_NOTE_HTML))
    cur_notes[1].update({"xbrl_concepts": ["LongTermDebtNoncurrent"], "tables": [], "highlights": [], "excerpt": ""})
    cur_notes[2].update({"xbrl_concepts": ["RestructuringCharges"], "tables": [], "highlights": [], "excerpt": ""})
    row_map = build_row_note_map(cur_notes)

    extracted = {
        "symbol": "NVDA",
        "cik": "0001045810",
        "entity_name": "NVIDIA CORP",
        "active_filing": {"label": "FY2025 10-K", "filing_date": "2025-02-26", "accession_number": "0001045810-25-000023"},
        "notes": cur_notes,
        "row_note_map": row_map,
        "filing_diff": {"available": False, "added_notes": [], "removed_notes": [], "continuing_count": 0},
    }
    snap = build_statement_snapshot(
        {
            "statements": {
                "annual": {
                    "income": {
                        "periods": ["2025-01-26", "2024-01-28"],
                        "rows": [
                            {
                                "key": "total_revenue",
                                "label": "Total Revenue",
                                "unit_kind": "USD_M",
                                "values": {"2025-01-26": 130497.0, "2024-01-28": 60922.0},
                                "yoy": {"2025-01-26": 114.2},
                            }
                        ],
                    },
                    "balance": {"periods": [], "rows": []},
                    "cashflow": {"periods": [], "rows": []},
                }
            }
        }
    )

    fb = _build_deterministic_fallback_intelligence(extracted, snap)
    assert fb["is_ai_generated"] is False
    assert "total_revenue" in fb["line_item_explanations"]
    assert any(f["category"] in ("OFF_BALANCE_SHEET", "CONCENTRATION") for f in fb["accounting_quality_flags"])

    norm = _normalize_intelligence_payload(
        {"executive_brief": {"headline": "AI Growth Surge"}},
        fb,
        provider="GEMINI",
        model="gemini-2.5-flash",
        is_ai=True,
    )
    assert norm["is_ai_generated"] is True
    assert norm["executive_brief"]["headline"] == "AI Growth Surge"

    wh = WarehouseManager(tmp_path / "test_fn.duckdb")
    try:
        save_cached_intelligence(wh, "0001045810", "0001045810-25-000023", norm)
        loaded = get_cached_intelligence(wh, "0001045810", "0001045810-25-000023")
        assert loaded is not None
        assert loaded["executive_brief"]["headline"] == "AI Growth Surge"
    finally:
        wh.close()


def test_multirow_sec_table_headers_and_xbrl_chrome_stripping() -> None:
    raw = """
    <html><body><table class="report"><tr><td class="text">
      <p>XML 29 R12.htm IDEA: XBRL DOCUMENT v3.25.4</p>
      <p>In December 2025, we entered into a license agreement with Groq and recorded $14.4 billion of goodwill and a $2.5 billion intangible asset.</p>
      <table>
        <tr><td></td><td colspan="6">Year Ended</td></tr>
        <tr><td></td><td colspan="2">Jan 25, 2026</td><td colspan="2">Jan 26, 2025</td><td colspan="2">Jan 28, 2024</td></tr>
        <tr><td></td><td colspan="6">(In millions)</td></tr>
        <tr><td>Cost of revenue</td><td>$</td><td>261</td><td>$</td><td>178</td><td>$</td><td>141</td></tr>
        <tr><td>Research and development</td><td></td><td>4,676</td><td></td><td>3,423</td><td></td><td>2,532</td></tr>
      </table>
    </td></tr></table></body></html>
    """
    parsed = parse_sec_note_html(raw)
    assert "IDEA: XBRL DOCUMENT" not in parsed["excerpt"]
    assert len(parsed["tables"]) == 1
    tbl = parsed["tables"][0]
    assert tbl["unit_hint"] == "in millions"
    assert tbl["headers"] == ["", "Jan 25, 2026", "Jan 26, 2025", "Jan 28, 2024"]
    assert tbl["rows"][0] == ["Cost of revenue", "$261", "$178", "$141"]
    assert tbl["rows"][1] == ["Research and development", "4,676", "3,423", "2,532"]

    groq_note = {
        "note_id": "N2",
        "position": 2,
        "raw_title": "Groq",
        "title": "Groq",
        "category": "OTHER",
        "category_label": "Other Disclosures",
        "sec_url": "",
        **parsed,
    }
    rmap = build_row_note_map([groq_note])
    assert "goodwill" in rmap and rmap["goodwill"][0]["note_id"] == "N2"
    assert "intangible_assets" in rmap and rmap["intangible_assets"][0]["note_id"] == "N2"


def test_nonsec_statement_bundle_fallback_for_international_tickers() -> None:
    bundle = build_nonsec_statement_bundle(
        "DOL.TO",
        {
            "entity_name": "Dollarama Inc.",
            "profile": {"name": "Dollarama Inc.", "summary": "Canadian value retailer."},
            "statements": {
                "annual": {
                    "income": {
                        "periods": ["2026-01-31", "2025-01-31"],
                        "rows": [
                            {
                                "key": "total_revenue",
                                "label": "Total Revenue",
                                "unit_kind": "USD_M",
                                "values": {"2026-01-31": 6400.0, "2025-01-31": 5867.0},
                                "yoy": {"2026-01-31": 9.1},
                            }
                        ],
                    },
                    "balance": {"periods": [], "rows": []},
                    "cashflow": {"periods": [], "rows": []},
                }
            },
        },
    )
    assert bundle["status"] == "OK"
    assert bundle["data_mode"] == "NON_SEC_STATEMENTS"
    assert len(bundle["notes"]) >= 1
    assert "total_revenue" in bundle["row_note_map"]

