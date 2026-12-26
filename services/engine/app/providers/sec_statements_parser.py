"""Full Official SEC EDGAR XBRL 3-Statement Financials Parser (10-K Annual & 10-Q Standalone + Derived Q4)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Any

import pandas as pd


@dataclass(frozen=True)
class XbrlLineSpec:
    key: str
    label: str
    section: str
    concepts: tuple[str, ...]
    fact_kind: str        # "DURATION", "INSTANT", or "COMPUTED"
    unit_kind: str        # "USD_M", "PCT", "PER_SHARE", "SHARES_M", "RATIO_X"
    highlight: bool = False


SEC_INCOME_SPEC: list[XbrlLineSpec] = [
    XbrlLineSpec(
        "total_revenue", "Total Revenue", "REVENUE & GROSS PROFIT",
        (
            "RevenueFromContractWithCustomerExcludingAssessedTax",
            "Revenues",
            "SalesRevenueNet",
            "RevenueFromContractWithCustomerIncludingAssessedTax",
            "SalesRevenueGoodsNet",
            "InterestAndDividendIncomeOperating",
            "RegulatedAndUnregulatedOperatingRevenue",
        ),
        "DURATION", "USD_M", True,
    ),
    XbrlLineSpec(
        "cost_of_revenue", "Cost of Revenue / Goods Sold", "REVENUE & GROSS PROFIT",
        (
            "CostOfGoodsAndServicesSold",
            "CostOfRevenue",
            "CostOfGoodsSold",
            "CostOfGoodsAndServiceExcludingDepreciationDepletionAndAmortization",
            "CostOfServices",
        ),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "gross_profit", "Gross Profit", "REVENUE & GROSS PROFIT",
        ("GrossProfit",),
        "DURATION", "USD_M", True,
    ),
    XbrlLineSpec("gross_margin_pct", "Gross Margin %", "REVENUE & GROSS PROFIT", (), "COMPUTED", "PCT", False),
    XbrlLineSpec(
        "rd_expense", "Research & Development (R&D)", "OPERATING EXPENSES",
        (
            "ResearchAndDevelopmentExpense",
            "ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost",
        ),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "sga_expense", "Selling, General & Administrative (SG&A)", "OPERATING EXPENSES",
        ("SellingGeneralAndAdministrativeExpense",),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "sales_marketing", "Sales & Marketing", "OPERATING EXPENSES",
        ("SellingAndMarketingExpense", "MarketingExpense"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "general_admin", "General & Administrative", "OPERATING EXPENSES",
        ("GeneralAndAdministrativeExpense",),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "restructuring_charges", "Restructuring & Special Charges", "OPERATING EXPENSES",
        ("RestructuringCharges", "RestructuringSettlementAndImpairmentProvisions"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "operating_expense", "Total Operating Expenses", "OPERATING EXPENSES",
        ("OperatingExpenses", "CostsAndExpenses"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "operating_income", "Operating Income (EBIT)", "OPERATING PROFITABILITY",
        ("OperatingIncomeLoss",),
        "DURATION", "USD_M", True,
    ),
    XbrlLineSpec("operating_margin_pct", "Operating Margin %", "OPERATING PROFITABILITY", (), "COMPUTED", "PCT", False),
    XbrlLineSpec(
        "da_expense", "Depreciation & Amortization (D&A)", "OPERATING PROFITABILITY",
        (
            "DepreciationDepletionAndAmortization",
            "DepreciationAndAmortization",
            "Depreciation",
            "DepreciationAmortizationAndAccretionNet",
        ),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec("ebitda", "EBITDA (EBIT + D&A)", "OPERATING PROFITABILITY", (), "COMPUTED", "USD_M", True),
    XbrlLineSpec("ebitda_margin_pct", "EBITDA Margin %", "OPERATING PROFITABILITY", (), "COMPUTED", "PCT", False),
    XbrlLineSpec(
        "interest_income", "Interest & Investment Income", "NON-OPERATING & TAXES",
        (
            "InvestmentIncomeInterest",
            "InterestIncomeOther",
            "InterestIncomeOperating",
            "InvestmentIncomeInterestAndDividend",
        ),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "interest_expense", "Interest Expense", "NON-OPERATING & TAXES",
        ("InterestExpense", "InterestExpenseDebt", "InterestExpenseNonoperating"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "other_nonop", "Other Non-Operating Income / (Expense)", "NON-OPERATING & TAXES",
        ("OtherNonoperatingIncomeExpense", "NonoperatingIncomeExpense"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "pretax_income", "Income Before Taxes (EBT)", "NON-OPERATING & TAXES",
        (
            "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
            "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments",
            "IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic",
        ),
        "DURATION", "USD_M", True,
    ),
    XbrlLineSpec(
        "tax_provision", "Income Tax Provision", "NON-OPERATING & TAXES",
        ("IncomeTaxExpenseBenefit",),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec("effective_tax_rate_pct", "Effective Tax Rate %", "NON-OPERATING & TAXES", (), "COMPUTED", "PCT", False),
    XbrlLineSpec(
        "net_income", "Net Income", "NET INCOME & PER SHARE",
        ("NetIncomeLoss", "ProfitLoss", "NetIncomeLossAvailableToCommonStockholdersBasic"),
        "DURATION", "USD_M", True,
    ),
    XbrlLineSpec("net_margin_pct", "Net Profit Margin %", "NET INCOME & PER SHARE", (), "COMPUTED", "PCT", False),
    XbrlLineSpec(
        "basic_eps", "Basic EPS ($)", "NET INCOME & PER SHARE",
        ("EarningsPerShareBasic",),
        "DURATION", "PER_SHARE", False,
    ),
    XbrlLineSpec(
        "diluted_eps", "Diluted EPS ($)", "NET INCOME & PER SHARE",
        ("EarningsPerShareDiluted",),
        "DURATION", "PER_SHARE", True,
    ),
    XbrlLineSpec(
        "basic_shares_m", "Basic Weighted Avg Shares (M)", "NET INCOME & PER SHARE",
        ("WeightedAverageNumberOfSharesOutstandingBasic",),
        "DURATION", "SHARES_M", False,
    ),
    XbrlLineSpec(
        "diluted_shares_m", "Diluted Weighted Avg Shares (M)", "NET INCOME & PER SHARE",
        ("WeightedAverageNumberOfDilutedSharesOutstanding",),
        "DURATION", "SHARES_M", False,
    ),
    XbrlLineSpec(
        "dividends_per_share", "Dividends Per Share ($)", "NET INCOME & PER SHARE",
        ("CommonStockDividendsPerShareDeclared", "CommonStockDividendsPerShareCashPaid"),
        "DURATION", "PER_SHARE", False,
    ),
]


SEC_BALANCE_SPEC: list[XbrlLineSpec] = [
    XbrlLineSpec(
        "cash_equiv", "Cash & Cash Equivalents", "CURRENT ASSETS",
        (
            "CashAndCashEquivalentsAtCarryingValue",
            "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents",
            "Cash",
        ),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "short_term_inv", "Short-Term Marketable Investments", "CURRENT ASSETS",
        (
            "MarketableSecuritiesCurrent",
            "ShortTermInvestments",
            "AvailableForSaleSecuritiesDebtSecuritiesCurrent",
            "OtherShortTermInvestments",
        ),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "total_cash", "Total Cash & Short-Term Investments", "CURRENT ASSETS",
        ("CashCashEquivalentsAndShortTermInvestments",),
        "INSTANT", "USD_M", True,
    ),
    XbrlLineSpec(
        "receivables", "Accounts Receivable, Net", "CURRENT ASSETS",
        ("AccountsReceivableNetCurrent", "ReceivablesNetCurrent", "AccountsNotesAndLoansReceivableNetCurrent"),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "inventory", "Inventory", "CURRENT ASSETS",
        ("InventoryNet", "InventoryFinishedGoodsNetOfReserves", "Inventories"),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "other_current_assets", "Prepaid & Other Current Assets", "CURRENT ASSETS",
        ("PrepaidExpenseAndOtherAssetsCurrent", "OtherAssetsCurrent", "PrepaidExpenseCurrent"),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "current_assets", "Total Current Assets", "CURRENT ASSETS",
        ("AssetsCurrent",),
        "INSTANT", "USD_M", True,
    ),
    XbrlLineSpec(
        "net_ppe", "Property, Plant & Equipment (Net)", "NON-CURRENT ASSETS",
        ("PropertyPlantAndEquipmentNet", "PropertyPlantAndEquipmentAndFinanceLeaseRightOfUseAssetAfterAccumulatedDepreciationAndAmortization"),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "operating_lease_assets", "Operating Lease ROU Assets", "NON-CURRENT ASSETS",
        ("OperatingLeaseRightOfUseAsset",),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "goodwill", "Goodwill", "NON-CURRENT ASSETS",
        ("Goodwill",),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "intangible_assets", "Intangible Assets, Net", "NON-CURRENT ASSETS",
        ("IntangibleAssetsNetExcludingGoodwill", "FiniteLivedIntangibleAssetsNet"),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "long_term_inv", "Long-Term Marketable Investments", "NON-CURRENT ASSETS",
        ("MarketableSecuritiesNoncurrent", "AvailableForSaleSecuritiesDebtSecuritiesNoncurrent", "LongTermInvestments"),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "deferred_tax_assets", "Deferred Tax Assets (Non-Current)", "NON-CURRENT ASSETS",
        ("DeferredIncomeTaxAssetsNet",),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "other_noncurrent_assets", "Other Non-Current Assets", "NON-CURRENT ASSETS",
        ("OtherAssetsNoncurrent",),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "total_assets", "Total Assets", "NON-CURRENT ASSETS",
        ("Assets",),
        "INSTANT", "USD_M", True,
    ),
    XbrlLineSpec(
        "accounts_payable", "Accounts Payable", "CURRENT LIABILITIES",
        ("AccountsPayableCurrent", "AccountsPayableTradeCurrent"),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "accrued_liabilities", "Accrued Liabilities & Compensation", "CURRENT LIABILITIES",
        ("AccruedLiabilitiesCurrent", "EmployeeRelatedLiabilitiesCurrent", "AccruedLiabilitiesAndOtherLiabilities"),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "short_term_debt", "Short-Term Debt / Current Portion LT Debt", "CURRENT LIABILITIES",
        (
            "ShortTermBorrowings",
            "LongTermDebtCurrent",
            "DebtCurrent",
            "CommercialPaper",
            "ShortTermDebtAndCurrentMaturitiesOfLongTermDebt",
            "NotesPayableCurrent",
            "LongTermDebtAndCapitalLeaseObligationsCurrent",
            "OtherShortTermBorrowings",
        ),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "deferred_rev_curr", "Deferred / Unearned Revenue (Current)", "CURRENT LIABILITIES",
        ("ContractWithCustomerLiabilityCurrent", "DeferredRevenueCurrent"),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "lease_liab_curr", "Operating Lease Liabilities (Current)", "CURRENT LIABILITIES",
        ("OperatingLeaseLiabilityCurrent",),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "other_current_liab", "Other Current Liabilities", "CURRENT LIABILITIES",
        ("OtherLiabilitiesCurrent",),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "current_liabilities", "Total Current Liabilities", "CURRENT LIABILITIES",
        ("LiabilitiesCurrent",),
        "INSTANT", "USD_M", True,
    ),
    XbrlLineSpec(
        "long_term_debt", "Long-Term Debt (Non-Current)", "NON-CURRENT LIABILITIES",
        (
            "LongTermDebtNoncurrent",
            "LongTermDebt",
            "LongTermDebtAndCapitalLeaseObligations",
            "LongTermDebtAndFinanceLeaseObligations",
            "LongTermNotesPayable",
            "SeniorLongTermNotes",
            "LongTermDebtExcludingCurrentMaturities",
            "NotesPayable",
        ),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "lease_liab_noncurr", "Operating Lease Liabilities (Non-Current)", "NON-CURRENT LIABILITIES",
        ("OperatingLeaseLiabilityNoncurrent",),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "deferred_rev_noncurr", "Deferred Revenue (Non-Current)", "NON-CURRENT LIABILITIES",
        ("ContractWithCustomerLiabilityNoncurrent", "DeferredRevenueNoncurrent"),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "other_noncurr_liab", "Other Non-Current Liabilities", "NON-CURRENT LIABILITIES",
        ("OtherLiabilitiesNoncurrent", "DeferredIncomeTaxLiabilitiesNet"),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "total_liabilities", "Total Liabilities", "NON-CURRENT LIABILITIES",
        ("Liabilities",),
        "INSTANT", "USD_M", True,
    ),
    XbrlLineSpec(
        "common_stock_apic", "Common Stock & Additional Paid-In Capital", "STOCKHOLDERS' EQUITY",
        (
            "CommonStocksIncludingAdditionalPaidInCapital",
            "AdditionalPaidInCapitalCommonStock",
            "AdditionalPaidInCapital",
            "CommonStockValue",
        ),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "retained_earnings", "Retained Earnings / (Accum. Deficit)", "STOCKHOLDERS' EQUITY",
        ("RetainedEarningsAccumulatedDeficit",),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "aoci", "Accumulated Other Comprehensive Income (AOCI)", "STOCKHOLDERS' EQUITY",
        ("AccumulatedOtherComprehensiveIncomeLossNetOfTax",),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "treasury_stock", "Treasury Stock", "STOCKHOLDERS' EQUITY",
        ("TreasuryStockValue", "TreasuryStockCommonValue"),
        "INSTANT", "USD_M", False,
    ),
    XbrlLineSpec(
        "stockholders_equity", "Total Stockholders' Equity", "STOCKHOLDERS' EQUITY",
        (
            "StockholdersEquity",
            "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest",
        ),
        "INSTANT", "USD_M", True,
    ),
    XbrlLineSpec("total_debt", "Total Debt (Short-Term + Long-Term)", "CAPITAL STRUCTURE & RATIOS", (), "COMPUTED", "USD_M", True),
    XbrlLineSpec("net_debt", "Net Debt (Total Debt − Total Cash)", "CAPITAL STRUCTURE & RATIOS", (), "COMPUTED", "USD_M", True),
    XbrlLineSpec("working_capital", "Net Working Capital (CA − CL)", "CAPITAL STRUCTURE & RATIOS", (), "COMPUTED", "USD_M", False),
    XbrlLineSpec("current_ratio", "Current Ratio (x)", "CAPITAL STRUCTURE & RATIOS", (), "COMPUTED", "RATIO_X", False),
    XbrlLineSpec("debt_to_equity", "Debt / Equity Ratio (x)", "CAPITAL STRUCTURE & RATIOS", (), "COMPUTED", "RATIO_X", False),
    XbrlLineSpec(
        "shares_ending_m", "Ending Common Shares Outstanding (M)", "CAPITAL STRUCTURE & RATIOS",
        ("CommonStockSharesOutstanding", "EntityCommonStockSharesOutstanding"),
        "INSTANT", "SHARES_M", False,
    ),
    XbrlLineSpec("book_value_per_share", "Book Value Per Share ($)", "CAPITAL STRUCTURE & RATIOS", (), "COMPUTED", "PER_SHARE", False),
]


SEC_CASHFLOW_SPEC: list[XbrlLineSpec] = [
    XbrlLineSpec(
        "net_income_cf", "Net Income (Starting Line)", "OPERATING ACTIVITIES",
        ("NetIncomeLoss", "ProfitLoss"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "da_cf", "Depreciation & Amortization", "OPERATING ACTIVITIES",
        (
            "DepreciationDepletionAndAmortization",
            "DepreciationAndAmortization",
            "DepreciationAmortizationAndAccretionNet",
            "Depreciation",
        ),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "sbc", "Stock-Based Compensation (SBC)", "OPERATING ACTIVITIES",
        ("ShareBasedCompensation", "AllocatedShareBasedCompensationExpense"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "deferred_tax_cf", "Deferred Income Taxes", "OPERATING ACTIVITIES",
        ("DeferredIncomeTaxExpenseBenefit", "DeferredIncomeTaxesAndTaxCredits"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "chg_receivables", "Change in Accounts Receivable", "OPERATING ACTIVITIES",
        ("IncreaseDecreaseInAccountsReceivable", "IncreaseDecreaseInAccountsAndOtherReceivables"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "chg_inventory", "Change in Inventory", "OPERATING ACTIVITIES",
        ("IncreaseDecreaseInInventories",),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "chg_payables", "Change in Accounts Payable", "OPERATING ACTIVITIES",
        ("IncreaseDecreaseInAccountsPayable", "IncreaseDecreaseInAccountsPayableAndAccruedLiabilities"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "other_operating_cf", "Other Working Capital & Non-Cash Items", "OPERATING ACTIVITIES",
        ("OtherOperatingActivitiesCashFlowStatement", "IncreaseDecreaseInOtherOperatingCapitalNet"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "operating_cf", "Net Cash from Operating Activities (OCF)", "OPERATING ACTIVITIES",
        ("NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"),
        "DURATION", "USD_M", True,
    ),
    XbrlLineSpec(
        "capex", "Capital Expenditures (Purchases of PP&E)", "INVESTING ACTIVITIES",
        (
            "PaymentsToAcquirePropertyPlantAndEquipment",
            "PaymentsToAcquirePropertyPlantAndEquipmentAndIntangibleAssets",
            "PaymentsToAcquireProductiveAssets",
            "PaymentsForCapitalImprovements",
            "CapitalExpendituresIncurredButNotYetPaid",
        ),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "acquisitions", "Acquisitions, Net of Cash Acquired", "INVESTING ACTIVITIES",
        ("PaymentsToAcquireBusinessesNetOfCashAcquired", "PaymentsToAcquireBusinessesGross"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "purchases_securities", "Purchases of Marketable Securities", "INVESTING ACTIVITIES",
        (
            "PaymentsToAcquireMarketableSecurities",
            "PaymentsToAcquireAvailableForSaleSecuritiesDebt",
            "PaymentsToAcquireInvestments",
        ),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "sales_maturities_sec", "Proceeds from Sales & Maturities of Securities", "INVESTING ACTIVITIES",
        (
            "ProceedsFromMaturitiesPrepaymentsAndCallsOfAvailableForSaleSecurities",
            "ProceedsFromSaleOfAvailableForSaleSecuritiesDebt",
            "ProceedsFromSaleAndMaturityOfMarketableSecurities",
            "ProceedsFromSaleOfShortTermInvestments",
        ),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "investing_cf", "Net Cash from Investing Activities", "INVESTING ACTIVITIES",
        ("NetCashProvidedByUsedInInvestingActivities", "NetCashProvidedByUsedInInvestingActivitiesContinuingOperations"),
        "DURATION", "USD_M", True,
    ),
    XbrlLineSpec(
        "debt_issued", "Proceeds from Issuance of Debt", "FINANCING ACTIVITIES",
        (
            "ProceedsFromIssuanceOfLongTermDebt",
            "ProceedsFromDebtNetOfIssuanceCosts",
            "ProceedsFromIssuanceOfDebt",
        ),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "debt_repaid", "Repayments of Debt", "FINANCING ACTIVITIES",
        ("RepaymentsOfLongTermDebt", "RepaymentsOfDebt", "RepaymentsOfLongTermDebtAndCapitalSecurities"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "buybacks", "Common Stock Repurchases (Buybacks)", "FINANCING ACTIVITIES",
        ("PaymentsForRepurchaseOfCommonStock", "StockRepurchasedDuringPeriodValue"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "dividends_paid", "Cash Dividends Paid", "FINANCING ACTIVITIES",
        ("PaymentsOfDividendsCommonStock", "PaymentsOfDividends"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "stock_issued", "Proceeds from Stock Issuance / Option Plans", "FINANCING ACTIVITIES",
        ("ProceedsFromIssuanceOfCommonStock", "ProceedsFromStockOptionsExercised"),
        "DURATION", "USD_M", False,
    ),
    XbrlLineSpec(
        "financing_cf", "Net Cash from Financing Activities", "FINANCING ACTIVITIES",
        ("NetCashProvidedByUsedInFinancingActivities", "NetCashProvidedByUsedInFinancingActivitiesContinuingOperations"),
        "DURATION", "USD_M", True,
    ),
    XbrlLineSpec("free_cf", "Free Cash Flow (OCF − CapEx)", "FREE CASH FLOW & CONVERSION", (), "COMPUTED", "USD_M", True),
    XbrlLineSpec("fcf_margin_pct", "Free Cash Flow Margin %", "FREE CASH FLOW & CONVERSION", (), "COMPUTED", "PCT", False),
    XbrlLineSpec("fcf_conversion_pct", "FCF / Net Income Conversion %", "FREE CASH FLOW & CONVERSION", (), "COMPUTED", "PCT", False),
    XbrlLineSpec(
        "net_cash_chg", "Net Change in Cash & Equivalents", "FREE CASH FLOW & CONVERSION",
        (
            "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalentsPeriodIncreaseDecreaseIncludingExchangeRateEffect",
            "CashAndCashEquivalentsPeriodIncreaseDecrease",
            "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalentsPeriodIncreaseDecreaseExcludingExchangeRateEffect",
        ),
        "DURATION", "USD_M", False,
    ),
]


ANNUAL_FORMS = {"10-K", "10-K/A", "20-F", "20-F/A", "40-F"}
QUARTERLY_FORMS = {"10-Q", "10-Q/A", "10-K", "10-K/A"}


def _get_unit_entries(facts_root: dict[str, Any], concept: str, unit_kind: str) -> list[dict[str, Any]]:
    us_gaap = facts_root.get("us-gaap", {})
    dei = facts_root.get("dei", {})
    node = us_gaap.get(concept) or dei.get(concept)
    if not node:
        return []
    units = node.get("units", {})
    if unit_kind == "PER_SHARE":
        return units.get("USD/shares", []) or []
    if unit_kind == "SHARES_M":
        return units.get("shares", []) or []
    return units.get("USD", []) or []


def _scale_value(raw_val: float, unit_kind: str) -> float:
    if unit_kind in ("USD_M", "SHARES_M"):
        return round(raw_val / 1e6, 2)
    return round(raw_val, 2)


def _extract_concept_map(
    facts_root: dict[str, Any],
    concepts: tuple[str, ...],
    fact_kind: str,
    unit_kind: str,
    annual_only: bool,
) -> tuple[dict[str, dict[str, Any]], str | None]:
    """
    Returns ({end_date_iso: {val, filed, form, fy, fp}}, matched_concept_tag).
    For quarterly duration facts, automatically derives standalone Q4 = FY - (Q1+Q2+Q3) when available.
    """
    if not concepts or fact_kind == "COMPUTED":
        return {}, None

    merged: dict[str, dict[str, Any]] = {}
    matched_tag: str | None = None

    # Merge across candidate concepts in priority order so historical tag changes (e.g. ASC 606 revenue rename) stay seamless!
    for concept in concepts:
        entries = _get_unit_entries(facts_root, concept, unit_kind)
        if not entries:
            continue

        # Sort newest filed first so restatements/amendments always win over older filings
        sorted_entries = sorted(entries, key=lambda r: str(r.get("filed", "")), reverse=True)
        local_q_map: dict[str, dict[str, Any]] = {}
        local_6m_map: dict[str, dict[str, Any]] = {}
        local_9m_map: dict[str, dict[str, Any]] = {}
        local_fy_map: dict[str, dict[str, Any]] = {}

        for row in sorted_entries:
            form = str(row.get("form", "")).strip()
            end_s = str(row.get("end", "")).strip()[:10]
            start_s = str(row.get("start", "")).strip()[:10]
            filed_s = str(row.get("filed", "")).strip()[:10]
            fp = str(row.get("fp", "")).strip()
            fy = row.get("fy")
            val = row.get("val")
            if not end_s or val is None:
                continue
            try:
                num = float(val)
            except Exception:
                continue

            if fact_kind == "DURATION":
                if not start_s:
                    continue
                try:
                    days = (date.fromisoformat(end_s) - date.fromisoformat(start_s)).days
                except Exception:
                    continue

                if 330 <= days <= 385 and form in ANNUAL_FORMS:
                    if end_s not in local_fy_map:
                        local_fy_map[end_s] = {
                            "val": _scale_value(num, unit_kind),
                            "start": start_s,
                            "filed": filed_s,
                            "form": form,
                            "fy": fy,
                            "fp": "FY",
                        }
                elif not annual_only and form in QUARTERLY_FORMS:
                    if 65 <= days <= 115:
                        if end_s not in local_q_map:
                            local_q_map[end_s] = {
                                "val": _scale_value(num, unit_kind),
                                "start": start_s,
                                "filed": filed_s,
                                "form": form,
                                "fy": fy,
                                "fp": fp or "Q",
                            }
                    elif unit_kind == "USD_M" and 155 <= days <= 215:
                        if end_s not in local_6m_map:
                            local_6m_map[end_s] = {
                                "val": _scale_value(num, unit_kind),
                                "start": start_s,
                                "filed": filed_s,
                                "form": form,
                                "fy": fy,
                                "fp": fp or "Q2",
                            }
                    elif unit_kind == "USD_M" and 245 <= days <= 305:
                        if end_s not in local_9m_map:
                            local_9m_map[end_s] = {
                                "val": _scale_value(num, unit_kind),
                                "start": start_s,
                                "filed": filed_s,
                                "form": form,
                                "fy": fy,
                                "fp": fp or "Q3",
                            }
            else:
                # INSTANT (Balance Sheet)
                if annual_only:
                    if form not in ANNUAL_FORMS:
                        continue
                    if fp and fp != "FY":
                        continue
                    if end_s not in local_fy_map:
                        local_fy_map[end_s] = {
                            "val": _scale_value(num, unit_kind),
                            "filed": filed_s,
                            "form": form,
                            "fy": fy,
                            "fp": "FY",
                        }
                else:
                    if form not in QUARTERLY_FORMS:
                        continue
                    if end_s not in local_q_map:
                        local_q_map[end_s] = {
                            "val": _scale_value(num, unit_kind),
                            "filed": filed_s,
                            "form": form,
                            "fy": fy,
                            "fp": fp or ("FY" if form.startswith("10-K") else "Q"),
                        }

        # De-cumulate SEC 10-Q YTD Cash Flow / D&A facts (6M -> Q2, 9M -> Q3, 12M FY -> Q4) when standalone 3M is absent!
        if not annual_only and fact_kind == "DURATION" and unit_kind == "USD_M":
            def _same_fy_start(s1: str | None, s2: str | None) -> bool:
                if not s1 or not s2:
                    return False
                try:
                    return abs((date.fromisoformat(s1) - date.fromisoformat(s2)).days) <= 6
                except Exception:
                    return False

            # 1) Derive standalone Q2 = 6M YTD - Q1
            for end_6m, rec_6m in local_6m_map.items():
                if end_6m in local_q_map:
                    continue
                try:
                    dt_6m = date.fromisoformat(end_6m)
                except Exception:
                    continue
                q1_match = None
                for q_end, q_rec in local_q_map.items():
                    if not _same_fy_start(q_rec.get("start"), rec_6m.get("start")):
                        continue
                    try:
                        delta = (dt_6m - date.fromisoformat(q_end)).days
                    except Exception:
                        continue
                    if 60 <= delta <= 115:
                        q1_match = q_rec
                        break
                if q1_match is not None:
                    local_q_map[end_6m] = {
                        "val": round(rec_6m["val"] - q1_match["val"], 2),
                        "start": q1_match.get("start"),
                        "filed": rec_6m["filed"],
                        "form": f"{rec_6m['form']} (Q2)",
                        "fy": rec_6m["fy"],
                        "fp": "Q2",
                    }

            # 2) Derive standalone Q3 = 9M YTD - 6M YTD (or fallback 9M - Q1 - Q2)
            for end_9m, rec_9m in local_9m_map.items():
                if end_9m in local_q_map:
                    continue
                try:
                    dt_9m = date.fromisoformat(end_9m)
                except Exception:
                    continue
                m6_match = None
                for end_6m, rec_6m in local_6m_map.items():
                    if not _same_fy_start(rec_6m.get("start"), rec_9m.get("start")):
                        continue
                    try:
                        delta = (dt_9m - date.fromisoformat(end_6m)).days
                    except Exception:
                        continue
                    if 60 <= delta <= 115:
                        m6_match = rec_6m
                        break
                if m6_match is not None:
                    local_q_map[end_9m] = {
                        "val": round(rec_9m["val"] - m6_match["val"], 2),
                        "start": rec_9m.get("start"),
                        "filed": rec_9m["filed"],
                        "form": f"{rec_9m['form']} (Q3)",
                        "fy": rec_9m["fy"],
                        "fp": "Q3",
                    }

            # 3) Derive standalone Q4 = FY - 9M YTD (preferred exact GAAP) or FY - (Q1 + Q2 + Q3)
            for fy_end, fy_rec in local_fy_map.items():
                if fy_end in local_q_map:
                    continue
                try:
                    fy_dt = date.fromisoformat(fy_end)
                except Exception:
                    continue

                m9_match = None
                for end_9m, rec_9m in local_9m_map.items():
                    if not _same_fy_start(rec_9m.get("start"), fy_rec.get("start")):
                        continue
                    try:
                        delta = (fy_dt - date.fromisoformat(end_9m)).days
                    except Exception:
                        continue
                    if 60 <= delta <= 115:
                        m9_match = rec_9m
                        break
                if m9_match is not None:
                    local_q_map[fy_end] = {
                        "val": round(fy_rec["val"] - m9_match["val"], 2),
                        "filed": fy_rec["filed"],
                        "form": "10-K (Q4)",
                        "fy": fy_rec["fy"],
                        "fp": "Q4",
                    }
                    continue

                # Fallback: sum the 3 prior standalone quarters in this fiscal year (60..315 days before fy_end)
                prior_qs = []
                for q_end, q_rec in local_q_map.items():
                    try:
                        q_dt = date.fromisoformat(q_end)
                    except Exception:
                        continue
                    delta_d = (fy_dt - q_dt).days
                    if 60 <= delta_d <= 315:
                        prior_qs.append((q_end, q_rec))
                if len(prior_qs) == 3:
                    q4_val = round(fy_rec["val"] - sum(r["val"] for _, r in prior_qs), 2)
                    local_q_map[fy_end] = {
                        "val": q4_val,
                        "filed": fy_rec["filed"],
                        "form": "10-K (Q4)",
                        "fy": fy_rec["fy"],
                        "fp": "Q4",
                    }

        chosen_map = local_fy_map if annual_only else local_q_map
        if chosen_map and matched_tag is None:
            matched_tag = concept
        for k, v in chosen_map.items():
            if k not in merged:
                merged[k] = v

    return merged, matched_tag


def _lookup_near_date(val_map: dict[str, dict[str, Any]], target_iso: str, tol_days: int = 7) -> dict[str, Any] | None:
    if target_iso in val_map:
        return val_map[target_iso]
    try:
        t_dt = date.fromisoformat(target_iso)
    except Exception:
        return None
    best: tuple[int, dict[str, Any]] | None = None
    for k, rec in val_map.items():
        try:
            d = abs((date.fromisoformat(k) - t_dt).days)
        except Exception:
            continue
        if d <= tol_days and (best is None or d < best[0]):
            best = (d, rec)
    return best[1] if best else None


def _build_statement_matrix(
    facts_root: dict[str, Any],
    specs: list[XbrlLineSpec],
    periods: list[str],
    period_meta: dict[str, dict[str, Any]],
    annual_only: bool,
    denom_by_period: dict[str, float | None] | None = None,
    is_balance: bool = False,
) -> dict[str, Any]:
    raw_vals: dict[str, dict[str, float | None]] = {}
    tags_used: dict[str, str | None] = {}

    for sp in specs:
        c_map, tag = _extract_concept_map(facts_root, sp.concepts, sp.fact_kind, sp.unit_kind, annual_only)
        tags_used[sp.key] = tag
        row_vals: dict[str, float | None] = {}
        for p in periods:
            rec = _lookup_near_date(c_map, p, tol_days=7)
            row_vals[p] = rec["val"] if rec else None
            if rec and p not in period_meta:
                period_meta[p] = {
                    "form": rec.get("form", "10-K" if annual_only else "10-Q"),
                    "fp": rec.get("fp", "FY" if annual_only else "Q"),
                    "filed": rec.get("filed", ""),
                }
        raw_vals[sp.key] = row_vals

    # Derive standard institutional subtotals & ratios where direct XBRL tags are omitted
    for p in periods:
        # Income Statement derivations
        if "total_revenue" in raw_vals:
            rev = raw_vals["total_revenue"].get(p)
            cor = raw_vals.get("cost_of_revenue", {}).get(p)
            gp = raw_vals.get("gross_profit", {}).get(p)
            if gp is None and rev is not None and cor is not None:
                gp = round(rev - cor, 2)
                raw_vals["gross_profit"][p] = gp
            if rev and gp is not None:
                raw_vals["gross_margin_pct"][p] = round((gp / rev) * 100.0, 2)

            if raw_vals.get("sga_expense", {}).get(p) is None:
                sm = raw_vals.get("sales_marketing", {}).get(p)
                ga = raw_vals.get("general_admin", {}).get(p)
                if sm is not None or ga is not None:
                    raw_vals["sga_expense"][p] = round((sm or 0.0) + (ga or 0.0), 2)

            ebit = raw_vals.get("operating_income", {}).get(p)
            if ebit is None and gp is not None and raw_vals.get("operating_expense", {}).get(p) is not None:
                ebit = round(gp - raw_vals["operating_expense"][p], 2)
                raw_vals["operating_income"][p] = ebit
            if rev and ebit is not None:
                raw_vals["operating_margin_pct"][p] = round((ebit / rev) * 100.0, 2)

            da = raw_vals.get("da_expense", {}).get(p)
            if ebit is not None and da is not None:
                ebitda = round(ebit + abs(da), 2)
                raw_vals["ebitda"][p] = ebitda
                if rev:
                    raw_vals["ebitda_margin_pct"][p] = round((ebitda / rev) * 100.0, 2)

            ebt = raw_vals.get("pretax_income", {}).get(p)
            tax = raw_vals.get("tax_provision", {}).get(p)
            if ebt and abs(ebt) > 1e-6 and tax is not None:
                raw_vals["effective_tax_rate_pct"][p] = round((tax / ebt) * 100.0, 1)

            ni = raw_vals.get("net_income", {}).get(p)
            if rev and ni is not None:
                raw_vals["net_margin_pct"][p] = round((ni / rev) * 100.0, 2)

        # Balance Sheet derivations
        if is_balance:
            cash = raw_vals.get("cash_equiv", {}).get(p)
            st_inv = raw_vals.get("short_term_inv", {}).get(p)
            if raw_vals.get("total_cash", {}).get(p) is None and cash is not None:
                raw_vals["total_cash"][p] = round(cash + (st_inv or 0.0), 2)

            ta = raw_vals.get("total_assets", {}).get(p)
            eq = raw_vals.get("stockholders_equity", {}).get(p)
            tl = raw_vals.get("total_liabilities", {}).get(p)
            if tl is None and ta is not None and eq is not None:
                tl = round(ta - eq, 2)
                raw_vals["total_liabilities"][p] = tl

            std = raw_vals.get("short_term_debt", {}).get(p)
            ltd = raw_vals.get("long_term_debt", {}).get(p)
            if std is not None or ltd is not None:
                td = round((std or 0.0) + (ltd or 0.0), 2)
                raw_vals["total_debt"][p] = td
                tc = raw_vals.get("total_cash", {}).get(p)
                if tc is not None:
                    raw_vals["net_debt"][p] = round(td - tc, 2)
                if eq and abs(eq) > 1e-6:
                    raw_vals["debt_to_equity"][p] = round(td / eq, 2)

            ca = raw_vals.get("current_assets", {}).get(p)
            cl = raw_vals.get("current_liabilities", {}).get(p)
            if ca is not None and cl is not None:
                raw_vals["working_capital"][p] = round(ca - cl, 2)
                if abs(cl) > 1e-6:
                    raw_vals["current_ratio"][p] = round(ca / cl, 2)

            sh = raw_vals.get("shares_ending_m", {}).get(p)
            if eq is not None and sh and sh > 0:
                raw_vals["book_value_per_share"][p] = round(eq / sh, 2)

        # Cash Flow derivations
        if "operating_cf" in raw_vals:
            ocf = raw_vals["operating_cf"].get(p)
            cx = raw_vals.get("capex", {}).get(p)
            if ocf is not None and cx is not None:
                fcf = round(ocf - abs(cx), 2)
                raw_vals["free_cf"][p] = fcf
                rev_p = (denom_by_period or {}).get(p)
                if rev_p and abs(rev_p) > 1e-6:
                    raw_vals["fcf_margin_pct"][p] = round((fcf / rev_p) * 100.0, 2)
                ni_cf = raw_vals.get("net_income_cf", {}).get(p)
                if ni_cf and abs(ni_cf) > 1e-6:
                    raw_vals["fcf_conversion_pct"][p] = round((fcf / ni_cf) * 100.0, 1)

    rows_out: list[dict[str, Any]] = []
    for sp in specs:
        vals = raw_vals[sp.key]
        is_ratio = sp.unit_kind in ("PCT", "PER_SHARE", "RATIO_X")
        common_size: dict[str, float | None] = {}
        yoy: dict[str, float | None] = {}

        for i, p in enumerate(periods):
            v = vals.get(p)
            denom = (
                raw_vals.get("total_assets", {}).get(p)
                if is_balance
                else (denom_by_period or raw_vals.get("total_revenue", {})).get(p)
            )
            if sp.unit_kind == "USD_M" and v is not None and denom and abs(denom) > 1e-6:
                common_size[p] = round((v / denom) * 100.0, 1)
            else:
                common_size[p] = v

            # For annual: compare i vs i+1; for quarterly: compare YoY (i vs i+4) if available else sequential (i vs i+1)
            cmp_idx = i + 1 if annual_only else (i + 4 if i + 4 < len(periods) else i + 1)
            if cmp_idx < len(periods):
                prev_v = vals.get(periods[cmp_idx])
                if v is not None and prev_v is not None and abs(prev_v) > 1e-6:
                    if sp.unit_kind in ("PCT", "RATIO_X"):
                        yoy[p] = round(v - prev_v, 2)
                    else:
                        yoy[p] = round(((v - prev_v) / abs(prev_v)) * 100.0, 1)
                else:
                    yoy[p] = None
            else:
                yoy[p] = None

        rows_out.append(
            {
                "key": sp.key,
                "label": sp.label,
                "section": sp.section,
                "unit_kind": sp.unit_kind,
                "is_ratio": is_ratio,
                "highlight": sp.highlight,
                "xbrl_tag": tags_used.get(sp.key),
                "values": vals,
                "common_size": common_size,
                "yoy": yoy,
            }
        )

    return {
        "periods": periods,
        "period_meta": {p: period_meta.get(p, {}) for p in periods},
        "rows": rows_out,
    }


def parse_sec_companyfacts_3_statements(
    companyfacts_json: dict[str, Any],
    max_periods: int = 25,
    max_quarterly_periods: int | None = None,
) -> dict[str, Any]:
    """
    Converts a raw SEC EDGAR companyfacts JSON payload into full institutional Annual (10-K, up to 25Y)
    and Quarterly (10-Q + derived Q4, up to 100 quarters) Income Statement, Balance Sheet, and Cash Flow matrices.
    """
    facts_root = companyfacts_json.get("facts", {})
    entity_name = str(companyfacts_json.get("entityName") or "")
    cik = str(companyfacts_json.get("cik") or "").zfill(10)
    q_limit = max_quarterly_periods if max_quarterly_periods is not None else max(max_periods * 4, 88)

    def _assemble_frequency(annual_only: bool) -> dict[str, Any]:
        limit_n = max_periods if annual_only else q_limit
        # Anchor period axis using primary revenue, net income, assets, and OCF dates
        anchor_dates: dict[str, dict[str, Any]] = {}
        anchor_specs = [
            (SEC_INCOME_SPEC[0].concepts, "DURATION", "USD_M"),
            (("NetIncomeLoss",), "DURATION", "USD_M"),
            (("Assets",), "INSTANT", "USD_M"),
            (("NetCashProvidedByUsedInOperatingActivities",), "DURATION", "USD_M"),
        ]
        for concepts, fkind, ukind in anchor_specs:
            cmap, _ = _extract_concept_map(facts_root, concepts, fkind, ukind, annual_only)
            for dt_iso, rec in cmap.items():
                if dt_iso not in anchor_dates:
                    anchor_dates[dt_iso] = {
                        "form": rec.get("form", "10-K" if annual_only else "10-Q"),
                        "fp": rec.get("fp", "FY" if annual_only else "Q"),
                        "filed": rec.get("filed", ""),
                    }

        # Deduplicate dates within 10 days (keeps the canonical fiscal period end)
        sorted_desc = sorted(anchor_dates.keys(), reverse=True)
        canonical_periods: list[str] = []
        for dt_iso in sorted_desc:
            try:
                d_cur = date.fromisoformat(dt_iso)
            except Exception:
                continue
            if any(abs((date.fromisoformat(existing) - d_cur).days) <= 10 for existing in canonical_periods):
                continue
            canonical_periods.append(dt_iso)
            if len(canonical_periods) >= limit_n:
                break

        inc = _build_statement_matrix(facts_root, SEC_INCOME_SPEC, canonical_periods, anchor_dates, annual_only)
        rev_map = next((r["values"] for r in inc["rows"] if r["key"] == "total_revenue"), {})
        bal = _build_statement_matrix(
            facts_root, SEC_BALANCE_SPEC, canonical_periods, anchor_dates, annual_only, is_balance=True
        )
        cf = _build_statement_matrix(
            facts_root, SEC_CASHFLOW_SPEC, canonical_periods, anchor_dates, annual_only, denom_by_period=rev_map
        )
        return {"income": inc, "balance": bal, "cashflow": cf}

    annual_block = _assemble_frequency(annual_only=True)
    quarterly_block = _assemble_frequency(annual_only=False)
    a_periods = annual_block["income"]["periods"]
    q_periods = quarterly_block["income"]["periods"]
    all_p = sorted(set(a_periods) | set(q_periods))
    available_years = sorted({int(p[:4]) for p in all_p if len(p) >= 4 and p[:4].isdigit()}, reverse=True)

    return {
        "source": "SEC_EDGAR_XBRL",
        "cik": cik,
        "entity_name": entity_name,
        "sec_url": f"https://www.sec.gov/edgar/browse/?CIK={cik}" if cik.strip("0") else "https://www.sec.gov/edgar/searchedgar/companysearch",
        "history_stats": {
            "annual_count": len(a_periods),
            "quarterly_count": len(q_periods),
            "earliest_period": all_p[0] if all_p else None,
            "latest_period": all_p[-1] if all_p else None,
            "available_years": available_years,
        },
        "annual": annual_block,
        "quarterly": quarterly_block,
    }
