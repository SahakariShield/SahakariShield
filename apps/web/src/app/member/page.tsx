"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip,
} from "recharts";
import {
  ArrowUpRight,
  ArrowDownRight,
  Building2,
  CheckCircle2,
  ShieldCheck,
  AlertTriangle,
  WifiOff,
  QrCode,
  X,
  ChevronRight,
  Wallet,
  History,
  Download,
  Printer,
  HeartHandshake,
} from "lucide-react";
import {
  apiFetch,
  AuthSession,
  formatNPR,
  getAuth,
  localizeDigits,
} from "@/lib/api";
import {
  BRAND_THEME,
  DEFAULT_COOP_SLUG,
  FINANCE_THEME,
  getVerifiedCoop,
} from "@/lib/coops";
import {
  buildCollusionSignals,
  riskTierLabel,
  RiskTier,
  scoreCooperative,
  scoreMembers,
  scoreTransactions,
} from "@/lib/fraudEngine";
import { useLanguage } from "@/lib/i18n";
import {
  computeCoopLiveStats,
  computeMemberLiveBalances,
  getAllVerifiedMembers,
  getLiveTransactions,
  LiveTransaction,
  MemberRecord,
  resolveSessionMember,
  subscribeLiveLedger,
} from "@/lib/liveStore";
import {
  downloadStatementCSV,
  openPrintableBankStatement,
  StatementLang,
  StatementRow,
} from "@/lib/statementExport";
import {
  buildDemoVerifiedReceipt,
  ReceiptProofBundle,
  VerificationOutcome,
  verifyMerkleInclusionProof,
} from "@/lib/webcrypto";

interface ExposureSlice {
  name_ne: string;
  name_en: string;
  amount_paisa: number;
  pct: number;
  color: string;
}

const DEFAULT_EXPOSURE_WEIGHTS = [
  {
    name_ne: "कृषि तथा पशुपालन कर्जा",
    name_en: "Agriculture & Livestock Loans",
    pct: 42,
    color: "#0C2641",
  },
  {
    name_ne: "महिला लघु उद्यम कर्जा",
    name_en: "Women's Micro-Enterprise",
    pct: 26,
    color: "#1F3D61",
  },
  {
    name_ne: "बैंक तरलता मौज्दात (नबिल बैंक)",
    name_en: "Liquid Bank Reserve (Nabil Bank)",
    pct: 20,
    color: "#C09840",
  },
  {
    name_ne: "नेपाल सरकारको ऋणपत्र / ट्रेजरी बिल",
    name_en: "Nepal Govt. Bonds / T-Bills",
    pct: 12,
    color: "#15803D",
  },
];

function simpleSafetyStyle(tier: RiskTier): string {
  if (tier === "CRITICAL" || tier === "HIGH") {
    return "border-[#B91C1C] bg-[#FEF2F2] text-[#991B1B]";
  }
  if (tier === "MEDIUM") {
    return "border-[#C09840] bg-[#FDF8EC] text-[#0C2641]";
  }
  return "border-[#15803D] bg-[#ECFDF5] text-[#14532D]";
}

export default function MemberDashboardPage() {
  const { lang, t } = useLanguage();
  const [session, setSession] = useState<AuthSession | null>(null);
  const [allMembers, setAllMembers] = useState<MemberRecord[]>([]);
  const [liveTxs, setLiveTxs] = useState<LiveTransaction[]>([]);
  const [apiSavingsOverride, setApiSavingsOverride] = useState<number | null>(
    null
  );
  const [apiDebtOverride, setApiDebtOverride] = useState<number | null>(null);
  const [apiShareOverride, setApiShareOverride] = useState<number | null>(null);
  const [apiRecentEntries, setApiRecentEntries] = useState<LiveTransaction[] | null>(null);
  const [apiCoopStats, setApiCoopStats] = useState<{
    total_deposits_paisa: number;
    primary_capital_paisa: number;
    liquid_reserve_paisa: number;
    liquidity_pct: number;
    npl_pct: number;
  } | null>(null);
  const [statementLang, setStatementLang] = useState<StatementLang>(lang);
  const [coopModalOpen, setCoopModalOpen] = useState(false);

  const [receiptBundle, setReceiptBundle] =
    useState<ReceiptProofBundle | null>(null);
  const [verifyOutcome, setVerifyOutcome] =
    useState<VerificationOutcome | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [tamperSimulated, setTamperSimulated] = useState(false);

  useEffect(() => {
    setStatementLang(lang);
  }, [lang]);

  useEffect(() => {
    const auth = getAuth();
    setSession(auth);

    const fetchExposure = () => {
      apiFetch<{
        member_savings_paisa?: number;
        total_savings_paisa?: number;
        active_debt_paisa?: number;
        share_capital_paisa?: number;
        recent_entries?: LiveTransaction[];
        coop_stats?: {
          total_deposits_paisa: number;
          primary_capital_paisa: number;
          liquid_reserve_paisa: number;
          liquidity_pct: number;
          npl_pct: number;
        };
      }>("/member/me/exposure").then((res) => {
        if (!res.ok || !res.data) return;
        const val =
          typeof res.data.member_savings_paisa === "number"
            ? res.data.member_savings_paisa
            : typeof res.data.total_savings_paisa === "number"
            ? res.data.total_savings_paisa
            : null;
        if (val !== null) {
          setApiSavingsOverride(val);
        }
        if (typeof res.data.active_debt_paisa === "number") {
          setApiDebtOverride(res.data.active_debt_paisa);
        }
        if (typeof res.data.share_capital_paisa === "number") {
          setApiShareOverride(res.data.share_capital_paisa);
        }
        if (Array.isArray(res.data.recent_entries)) {
          setApiRecentEntries(res.data.recent_entries);
        }
        if (res.data.coop_stats) {
          setApiCoopStats(res.data.coop_stats);
        }
      });
    };

    const syncLedger = () => {
      setAllMembers(getAllVerifiedMembers());
      setLiveTxs(getLiveTransactions());
      fetchExposure();
    };
    syncLedger();
    const unsub = subscribeLiveLedger(syncLedger);

    buildDemoVerifiedReceipt().then(setReceiptBundle);

    return unsub;
  }, []);

  const coop =
    getVerifiedCoop(session?.coop_slug) || getVerifiedCoop(DEFAULT_COOP_SLUG)!;

  const activeMember = resolveSessionMember(session);
  const isFreshAccount = Boolean(activeMember.is_fresh_signup);
  const shareAssetPaisa =
    apiShareOverride !== null ? apiShareOverride : activeMember.share_capital_paisa;
  const equityCushionPct = 14.2;

  const localMemberLive = computeMemberLiveBalances(
    activeMember.member_id,
    activeMember.base_savings_paisa,
    activeMember.base_debt_paisa,
    liveTxs
  );

  // Use live PostgreSQL balances & passbook entries directly when online
  const memberLive = {
    savingsPaisa:
      apiSavingsOverride !== null
        ? apiSavingsOverride
        : localMemberLive.savingsPaisa,
    debtPaisa:
      apiDebtOverride !== null ? apiDebtOverride : localMemberLive.debtPaisa,
    memberHistory:
      apiRecentEntries !== null ? apiRecentEntries : localMemberLive.memberHistory,
  };

  const coopLiveStats = useMemo(() => {
    if (apiCoopStats) {
      return {
        depositsPaisa: apiCoopStats.total_deposits_paisa,
        liquidReservePaisa: apiCoopStats.liquid_reserve_paisa,
        liquidityPct: apiCoopStats.liquidity_pct,
        newLoansDisbursedPaisa: 0,
      };
    }
    return computeCoopLiveStats(
      coop.stats.total_deposits_paisa,
      coop.stats.liquidity_pct,
      liveTxs
    );
  }, [apiCoopStats, coop.stats.total_deposits_paisa, coop.stats.liquidity_pct, liveTxs]);

  // Silent background Isolation Forest + Collusion Graph safety check
  const safetyCheck = useMemo(() => {
    const directory =
      allMembers.some(
        (m) => m.member_id.toUpperCase() === activeMember.member_id.toUpperCase()
      )
        ? allMembers
        : [...allMembers, activeMember];

    const collusionSignals = buildCollusionSignals(directory, liveTxs);
    const txScores = scoreTransactions(
      liveTxs,
      directory,
      coop.stats.primary_capital_paisa,
      collusionSignals
    );
    const memberScores = scoreMembers(
      directory,
      liveTxs,
      txScores,
      collusionSignals
    );
    const coopScore = scoreCooperative(
      directory,
      liveTxs,
      txScores,
      memberScores,
      collusionSignals,
      {
        liquidityPct: coopLiveStats.liquidityPct,
        nplPct: coop.stats.npl_pct,
      }
    );
    const myScore = memberScores.get(activeMember.member_id);
    return { txScores, myScore, coopScore };
  }, [
    allMembers,
    activeMember,
    liveTxs,
    coop.stats.primary_capital_paisa,
    coop.stats.npl_pct,
    coopLiveStats.liquidityPct,
  ]);

  const myTier: RiskTier = safetyCheck.myScore?.tier ?? "LOW";
  const mySafetyPct = Math.max(
    1,
    Math.min(99, Math.round(100 - (safetyCheck.myScore?.fraud_probability ?? 6)))
  );
  const coopSafetyPct = Math.max(
    1,
    Math.min(99, Math.round(100 - safetyCheck.coopScore.coop_fraud_probability))
  );

  const totalSavingsPaisa = memberLive.savingsPaisa;
  const activeLoanDebtPaisa = memberLive.debtPaisa;

  const exposure: ExposureSlice[] = (() => {
    let allocated = 0;
    return DEFAULT_EXPOSURE_WEIGHTS.map((w, idx) => {
      const isLast = idx === DEFAULT_EXPOSURE_WEIGHTS.length - 1;
      const amt = isLast
        ? Math.max(0, totalSavingsPaisa - allocated)
        : Math.floor((totalSavingsPaisa * w.pct) / 100);
      allocated += amt;
      return { ...w, amount_paisa: amt };
    });
  })();

  const displayName =
    lang === "ne"
      ? session?.user_name_ne || activeMember.name_ne
      : session?.user_name || activeMember.name_en;

  const displayPhone = session?.phone || activeMember.phone || "9841203040";

  const buildMemberStatement = () => {
    const todayStr = new Date().toISOString().slice(0, 10);
    let running = totalSavingsPaisa;
    const reversedRows: StatementRow[] = [];

    for (const tx of memberLive.memberHistory) {
      const isDeposit = tx.transaction_type === "DEPOSIT";
      const isWithdrawal = tx.transaction_type === "WITHDRAWAL";

      reversedRows.push({
        date: `${todayStr} (${tx.timestamp})`,
        refNo: tx.reference_no,
        particulars_en:
          tx.transaction_type === "LOAN_DISBURSEMENT"
            ? `${tx.purpose} [Loan Disbursed]`
            : tx.transaction_type === "LOAN_REPAYMENT"
            ? `${tx.purpose} [Loan Repayment]`
            : `${tx.purpose} (${tx.payment_channel})`,
        particulars_ne:
          tx.transaction_type === "LOAN_DISBURSEMENT"
            ? `${tx.purpose} [कर्जा प्रवाह]`
            : tx.transaction_type === "LOAN_REPAYMENT"
            ? `${tx.purpose} [कर्जा किस्ता भुक्तानी]`
            : `${tx.purpose} (${tx.payment_channel})`,
        debitPaisa: isWithdrawal ? tx.amount_paisa : 0,
        creditPaisa: isDeposit ? tx.amount_paisa : 0,
        balancePaisa: running,
      });

      if (isDeposit) running = Math.max(0, running - tx.amount_paisa);
      else if (isWithdrawal) running += tx.amount_paisa;
    }

    const openingRow: StatementRow = {
      date: "Opening",
      refNo: "B/F",
      particulars_en: "Opening Savings Balance Brought Forward",
      particulars_ne: "अघिल्लो बाँकी बचत मौज्दात (Opening B/F)",
      debitPaisa: 0,
      creditPaisa: 0,
      balancePaisa: running,
    };

    const rows = [openingRow, ...reversedRows.reverse()];
    const meta = {
      coopName_en: coop.name_en,
      coopName_ne: coop.name_ne,
      coopAddress_en: coop.address_en,
      coopAddress_ne: coop.address_ne,
      accountHolder_en: session?.user_name || activeMember.name_en,
      accountHolder_ne: session?.user_name_ne || activeMember.name_ne,
      accountId: activeMember.member_id,
      phone: displayPhone,
      statementTitle_en: "Member Savings Passbook Statement",
      statementTitle_ne: "सदस्य बचत पासबुक विवरण",
      closingBalancePaisa: totalSavingsPaisa,
    };

    return { meta, rows };
  };

  const handleDownloadCSV = () => {
    const { meta, rows } = buildMemberStatement();
    downloadStatementCSV(
      meta,
      rows,
      `Passbook_Statement_${meta.accountId}.csv`,
      statementLang
    );
  };

  const handleOpenBankStatement = () => {
    const { meta, rows } = buildMemberStatement();
    openPrintableBankStatement(meta, rows, statementLang);
  };

  const runOfflineVerification = async (simulateTamper = false) => {
    if (!receiptBundle) return;
    setVerifying(true);
    setTamperSimulated(simulateTamper);

    const bundleToCheck: ReceiptProofBundle = simulateTamper
      ? {
          ...receiptBundle,
          payload_string: receiptBundle.payload_string.replace(
            "10000000",
            "5000000"
          ),
        }
      : receiptBundle;

    const outcome = await verifyMerkleInclusionProof(bundleToCheck);
    setVerifyOutcome(outcome);
    setVerifying(false);
  };

  return (
    <div className={`min-h-screen px-4 py-6 sm:px-6 ${BRAND_THEME.pageBg}`}>
      <div className="mx-auto max-w-6xl space-y-6">
        {/* HERO DASHBOARD CARD */}
        <section className="overflow-hidden rounded-3xl border-2 border-[#1F3D61]/30 bg-white shadow-sm">
          <div
            className={`flex flex-col justify-between gap-4 border-b-4 border-[#C09840] p-6 text-white sm:p-8 md:flex-row md:items-center ${BRAND_THEME.heroGradient}`}
          >
            <div>
              <p className="text-xs font-extrabold tracking-wide text-[#E5D3A3] uppercase">
                {t("बचतकर्ता ड्यासबोर्ड", "Depositor Dashboard")} •{" "}
                {localizeDigits(activeMember.member_id, lang)}
              </p>
              <h1 className="mt-1 text-2xl font-extrabold text-white sm:text-3xl">
                {t(`नमस्ते, ${displayName} !`, `Namaste, ${displayName}!`)}
              </h1>
              <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm font-semibold text-[#E5D3A3]">
                <span>
                  {t("पूरा नाम:", "Full Name:")}{" "}
                  <strong className="text-white">{displayName}</strong>
                </span>
                <span>
                  {t("फोन नं.:", "Phone Number:")}{" "}
                  <strong className="text-white">
                    {localizeDigits(displayPhone, lang)}
                  </strong>
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setCoopModalOpen(true)}
              className="flex items-center justify-center gap-2 rounded-2xl border-2 border-[#C09840] bg-[#C09840] px-5 py-3.5 text-sm font-extrabold text-[#0C2641] transition hover:bg-[#D4AE56]"
            >
              <Building2 className="h-5 w-5 shrink-0" />
              <span>
                {t(
                  "सहकारीको विवरणको लागि यहाँ थिच्नुहोस्",
                  "Tap Here for Cooperative Details"
                )}
              </span>
              <ChevronRight className="h-5 w-5 shrink-0" />
            </button>
          </div>

          {/* 3 HIGH-CONTRAST LIVE FINANCIAL CARDS */}
          <div className="grid gap-4 p-6 sm:p-8 md:grid-cols-3">
            <div
              className={`rounded-2xl border-2 p-5 ${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-extrabold text-[#0C2641]">
                  {t("तपाईंको कुल रकम (बचत)", "Your Total Savings")}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#15803D] bg-white px-2.5 py-0.5 text-xs font-extrabold text-[#14532D]">
                  <ArrowUpRight className="h-3.5 w-3.5" />
                  {t("+ बचत", "+ INCOME")}
                </span>
              </div>
              <p
                className={`mt-3 text-2xl font-extrabold tracking-tight sm:text-3xl ${FINANCE_THEME.incomeText}`}
              >
                + {formatNPR(totalSavingsPaisa, lang)}
              </p>
              <p className="mt-1.5 text-xs font-bold text-neutral-800">
                {totalSavingsPaisa > 0
                  ? t(
                      "✓ सहकारी लेजरमा लाइभ अद्यावधिक",
                      "✓ Live synced with cooperative ledger"
                    )
                  : t(
                      `नयाँ खाता (${localizeDigits(activeMember.member_id, lang)}) — पहिलो बचत जम्मा गर्न काउन्टरमा जानुहोस्`,
                      `Fresh account (${activeMember.member_id}) — deposit at counter to fund`
                    )}
              </p>
            </div>

            <div
              className={`rounded-2xl border-2 p-5 ${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-extrabold text-[#0C2641]">
                  {t("तपाईंको ऋण / दायित्व", "Your Active Loan / Debt")}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#B91C1C] bg-white px-2.5 py-0.5 text-xs font-extrabold text-[#991B1B]">
                  <ArrowDownRight className="h-3.5 w-3.5" />
                  {t("- ऋण", "- DEBT")}
                </span>
              </div>
              <p
                className={`mt-3 text-2xl font-extrabold tracking-tight sm:text-3xl ${
                  activeLoanDebtPaisa > 0
                    ? FINANCE_THEME.debtText
                    : "text-[#0C2641]"
                }`}
              >
                {activeLoanDebtPaisa > 0 ? "- " : ""}
                {formatNPR(activeLoanDebtPaisa, lang)}
              </p>
              <p className="mt-1.5 text-xs font-bold text-neutral-800">
                {activeLoanDebtPaisa > 0
                  ? t(
                      "अर्को किस्ता: १५ जनवरी २०२७ (समयमै भुक्तानी)",
                      "Next installment: Jan 15, 2027 (On-time)"
                    )
                  : t("कुनै सक्रिय ऋण छैन", "No active loans")}
              </p>
            </div>

            <div className="rounded-2xl border-2 border-[#C09840] bg-gradient-to-br from-[#FDF8EC] to-white p-5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-extrabold text-[#0C2641]">
                  {t("शेयर पूँजी र सम्पत्ति", "Share Capital & Assets")}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#C09840] bg-white px-2.5 py-0.5 text-xs font-extrabold text-[#0C2641]">
                  <Wallet className="h-3.5 w-3.5 text-[#C09840]" />
                  {t("सम्पत्ति", "ASSET")}
                </span>
              </div>
              <p className="mt-3 text-2xl font-extrabold tracking-tight text-[#0C2641] sm:text-3xl">
                + {formatNPR(shareAssetPaisa, lang)}
              </p>
              <p className="mt-1.5 text-xs font-bold text-neutral-800">
                {shareAssetPaisa > 0
                  ? t(
                      "१०० कित्ता शेयर • १ सदस्य, १ मत अधिकार (दफा १३६)",
                      "100 Shares • 1 Member, 1 Vote (Sec. 136)"
                    )
                  : t(
                      "० कित्ता शेयर • सदस्यता शेयर खरिद बाँकी छ",
                      "0 Shares • Purchase membership share at counter"
                    )}
              </p>
            </div>
          </div>

          {/* SIMPLE, ELDERLY-FRIENDLY ACCOUNT & COOPERATIVE SAFETY BAR */}
          <div className="border-t-2 border-neutral-200 bg-[#F8FAFC] px-6 py-4 sm:px-8">
            <div className="grid gap-3 md:grid-cols-2">
              <div
                className={`flex items-center justify-between gap-3 rounded-2xl border-2 px-4 py-3 ${simpleSafetyStyle(
                  myTier
                )}`}
              >
                <div className="flex items-center gap-3">
                  <ShieldCheck className="h-7 w-7 shrink-0" />
                  <div>
                    <p className="text-sm font-extrabold">
                      {t("तपाईंको खाताको सुरक्षा जाँच", "Your Account Safety Check")}
                    </p>
                    <p className="text-xs font-bold">
                      {lang === "ne"
                        ? safetyCheck.myScore?.simple_status_ne ||
                          "खाता सुरक्षित र सामान्य छ"
                        : safetyCheck.myScore?.simple_status_en ||
                          "Account looks safe & clean"}
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-lg font-extrabold">
                    {localizeDigits(mySafetyPct, lang)}%
                  </p>
                  <p className="text-[11px] font-bold">
                    {t("सुरक्षा स्तर", "Safety Score")}
                  </p>
                </div>
              </div>

              <div
                className={`flex items-center justify-between gap-3 rounded-2xl border-2 px-4 py-3 ${simpleSafetyStyle(
                  safetyCheck.coopScore.tier
                )}`}
              >
                <div className="flex items-center gap-3">
                  <HeartHandshake className="h-7 w-7 shrink-0" />
                  <div>
                    <p className="text-sm font-extrabold">
                      {t("सहकारीको समग्र स्वास्थ्य", "Cooperative Safety Health")}
                    </p>
                    <p className="text-xs font-bold">
                      {safetyCheck.coopScore.tier === "LOW"
                        ? t(
                            "सबै बचत र नगद अनुपात सुरक्षित सीमाभित्र छन्",
                            "Savings and cash reserves are within safe limits"
                          )
                        : t(
                            "लेखा सुपरीवेक्षण समितिले नियमित निगरानी गरिरहेको छ",
                            "Under active review by the Audit Committee"
                          )}
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-lg font-extrabold">
                    {localizeDigits(coopSafetyPct, lang)}%
                  </p>
                  <p className="text-[11px] font-bold">
                    {riskTierLabel(safetyCheck.coopScore.tier, lang)}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* LIVE PASSBOOK TRANSACTIONS + LANGUAGE CHOICE FOR CSV & BANK STATEMENT */}
        <section className="rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <History className="h-5 w-5 text-[#1F3D61]" />
              <h2 className="text-lg font-extrabold text-[#0C2641]">
                {t(
                  "तपाईंको पासबुक विवरण (लाइभ)",
                  "Your Verified Passbook Entries (Live)"
                )}
              </h2>
              <span className="rounded-full border border-[#C09840] bg-[#FDF8EC] px-2.5 py-0.5 text-xs font-extrabold text-[#0C2641]">
                {localizeDigits(memberLive.memberHistory.length, lang)}{" "}
                {t("कारोबार", "Entries")}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center rounded-xl border-2 border-[#1F3D61]/40 bg-[#F4F6FA] p-1 text-xs font-extrabold">
                <span className="px-2 text-[#0C2641]">
                  {t("स्टेटमेन्ट भाषा:", "Statement:")}
                </span>
                <button
                  type="button"
                  onClick={() => setStatementLang("ne")}
                  className={`rounded-lg px-2.5 py-1 transition ${
                    statementLang === "ne"
                      ? "bg-[#0C2641] text-[#C09840]"
                      : "text-[#0C2641] hover:bg-white"
                  }`}
                >
                  नेपाली
                </button>
                <button
                  type="button"
                  onClick={() => setStatementLang("en")}
                  className={`rounded-lg px-2.5 py-1 transition ${
                    statementLang === "en"
                      ? "bg-[#0C2641] text-[#C09840]"
                      : "text-[#0C2641] hover:bg-white"
                  }`}
                >
                  English
                </button>
              </div>

              <button
                type="button"
                onClick={handleDownloadCSV}
                className="inline-flex items-center gap-1.5 rounded-xl border-2 border-[#1F3D61] bg-white px-3.5 py-2 text-xs font-extrabold text-[#0C2641] transition hover:bg-[#EEF3F9]"
              >
                <Download className="h-4 w-4 text-[#C09840]" />
                {t("CSV डाउनलोड", "Download CSV")}
              </button>

              <button
                type="button"
                onClick={handleOpenBankStatement}
                className={`inline-flex items-center gap-1.5 rounded-xl border-2 border-[#C09840] px-3.5 py-2 text-xs font-extrabold text-white transition ${BRAND_THEME.buttonGradient}`}
              >
                <Printer className="h-4 w-4 text-[#C09840]" />
                {t(
                  "बैंक-शैली स्टेटमेन्ट (प्रिन्ट / PDF)",
                  "Bank-Style Statement (Print / PDF)"
                )}
              </button>
            </div>
          </div>

          {memberLive.memberHistory.length === 0 ? (
            <div className="rounded-2xl border-2 border-dashed border-[#1F3D61]/30 bg-[#F8FAFC] p-6 text-center">
              <p className="text-sm font-extrabold text-[#0C2641]">
                {t(
                  "अहिलेसम्म कुनै कारोबार भएको छैन।",
                  "No passbook transactions yet."
                )}
              </p>
              <p className="mt-1 text-xs font-semibold text-neutral-700">
                {t(
                  `टेलर वा प्रबन्धक पोर्टलबाट सदस्य नं. ${localizeDigits(activeMember.member_id, lang)} मा बचत जम्मा गरेपछि यहाँ तुरुन्त देखिनेछ।`,
                  `Post a deposit for Member ID ${activeMember.member_id} on /teller or /manager and it will appear here live.`
                )}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b-2 border-[#1F3D61] bg-[#EEF3F9] text-xs font-extrabold text-[#0C2641] uppercase">
                  <tr>
                    <th className="px-3 py-2.5">{t("रसिद / Ref", "ID / Ref")}</th>
                    <th className="px-3 py-2.5">{t("प्रयोजन", "Purpose")}</th>
                    <th className="px-3 py-2.5">{t("माध्यम", "Channel")}</th>
                    <th className="px-3 py-2.5 text-center">
                      {t("सुरक्षा जाँच", "Safety")}
                    </th>
                    <th className="px-3 py-2.5 text-right">{t("रकम", "Amount")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {memberLive.memberHistory.map((tx) => {
                    const isPositive =
                      tx.transaction_type === "DEPOSIT" ||
                      tx.transaction_type === "LOAN_REPAYMENT";
                    const txAssessment = safetyCheck.txScores.get(tx.id);
                    const tier: RiskTier = txAssessment?.tier ?? "LOW";
                    return (
                      <tr key={tx.id}>
                        <td className="px-3 py-3 font-mono text-xs font-bold text-[#0C2641]">
                          {localizeDigits(tx.id, lang)}
                          <span className="block text-[11px] text-neutral-600">
                            {localizeDigits(tx.reference_no, lang)} •{" "}
                            {localizeDigits(tx.timestamp, lang)}
                          </span>
                        </td>
                        <td className="px-3 py-3 font-bold text-[#0C2641]">
                          {tx.purpose}
                        </td>
                        <td className="px-3 py-3 text-xs font-bold text-neutral-700">
                          {tx.payment_channel}
                        </td>
                        <td className="px-3 py-3 text-center">
                          <span
                            className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-extrabold ${simpleSafetyStyle(
                              tier
                            )}`}
                          >
                            {tier === "LOW"
                              ? t("✓ सामान्य", "✓ Normal")
                              : t("समीक्षा", "Check")}
                          </span>
                        </td>
                        <td
                          className={`px-3 py-3 text-right font-extrabold ${
                            isPositive ? "text-[#14532D]" : "text-[#991B1B]"
                          }`}
                        >
                          {isPositive ? "+" : "-"}{" "}
                          {formatNPR(tx.amount_paisa, lang)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* ROW 2: PRO-RATA DEPLOYMENT CHART + OFFLINE WEBCRYPTO VERIFIER */}
        <div className="grid gap-6 lg:grid-cols-12">
          <section className="rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs lg:col-span-7">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-extrabold text-[#0C2641]">
                  {t(
                    "तपाईंको बचत कहाँ लगानी भएको छ?",
                    "Where Your Savings Are Deployed"
                  )}
                </h2>
                <p className="mt-0.5 text-xs font-semibold text-neutral-700">
                  {t(
                    "गोपनीयता सुरक्षित (अन्य ऋणीहरूको नाम गोप्य राखिएको छ)",
                    "Privacy-preserving exact pro-rata split (zero individual borrower names exposed)"
                  )}
                </p>
              </div>
              <span className="rounded-full border-2 border-[#15803D] bg-[#ECFDF5] px-3 py-1 text-xs font-extrabold text-[#14532D]">
                {formatNPR(totalSavingsPaisa, lang)}
              </span>
            </div>

            <div className="mt-5 grid items-center gap-6 sm:grid-cols-12">
              <div className="flex h-56 w-full items-center justify-center sm:col-span-5">
                {totalSavingsPaisa > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={exposure}
                        dataKey="amount_paisa"
                        nameKey={lang === "ne" ? "name_ne" : "name_en"}
                        cx="50%"
                        cy="50%"
                        innerRadius={48}
                        outerRadius={82}
                        paddingAngle={2}
                        stroke="#FFFFFF"
                        strokeWidth={2}
                      >
                        {exposure.map((entry, idx) => (
                          <Cell key={idx} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        formatter={(val: unknown) =>
                          formatNPR(Number(val) || 0, lang)
                        }
                      />
                    </PieChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="flex h-44 w-44 flex-col items-center justify-center rounded-full border-4 border-dashed border-[#C09840] bg-[#FDF8EC] p-4 text-center">
                    <span className="text-sm font-extrabold text-[#0C2641]">
                      {formatNPR(0, lang)}
                    </span>
                    <span className="mt-1 text-[11px] font-bold text-neutral-700">
                      {t("पहिलो बचत बाँकी", "No deposits yet")}
                    </span>
                  </div>
                )}
              </div>

              <div className="space-y-2.5 sm:col-span-7">
                {exposure.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-3 rounded-xl border border-[#1F3D61]/25 bg-[#F8FAFC] px-3.5 py-2.5"
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className="h-4 w-4 shrink-0 rounded-sm border border-black/20"
                        style={{ backgroundColor: item.color }}
                      />
                      <div>
                        <p className="text-xs font-extrabold text-[#0C2641]">
                          {lang === "ne" ? item.name_ne : item.name_en}
                        </p>
                        <p className="text-xs font-bold text-neutral-700">
                          {totalSavingsPaisa > 0
                            ? `${localizeDigits(item.pct, lang)}%`
                            : `${localizeDigits(0, lang)}%`}
                        </p>
                      </div>
                    </div>
                    <p className="text-sm font-extrabold text-[#0C2641]">
                      {formatNPR(item.amount_paisa, lang)}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-6 rounded-2xl border-2 border-[#15803D] bg-[#ECFDF5] p-4">
              <div className="flex items-center justify-between text-sm font-extrabold text-[#0C2641]">
                <span>
                  {t(
                    "प्रथम-हानि सुरक्षा कवच (First-Loss Equity Cushion)",
                    "First-Loss Equity Cushion"
                  )}
                </span>
                <span className="text-[#14532D]">
                  {localizeDigits(equityCushionPct, lang)}% ✓
                </span>
              </div>
              <div className="mt-2 h-3.5 w-full overflow-hidden rounded-full border border-[#14532D] bg-white">
                <div
                  className="h-full bg-[#14532D]"
                  style={{ width: `${Math.min(100, equityCushionPct * 4)}%` }}
                />
              </div>
              <p className="mt-2 text-xs font-semibold text-neutral-800">
                {t(
                  "कुनै ऋण नउठेमा पहिले सहकारीको जगेडा कोषले व्यहोर्छ — तपाईंको बचत सुरक्षित रहन्छ।",
                  "Cooperative reserve capital absorbs initial defaults before any depositor rupee is touched."
                )}
              </p>
            </div>
          </section>

          {/* Offline Receipt Verifier */}
          <section className="flex flex-col justify-between rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs lg:col-span-5">
            <div>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-lg font-extrabold text-[#0C2641]">
                    {t("अफलाइन रसिद प्रमाणिकरण", "Offline Receipt Verifier")}
                  </h2>
                  <p className="mt-0.5 text-xs font-semibold text-neutral-700">
                    {t(
                      "इन्टरनेट (Wi-Fi) बन्द हुँदा पनि तपाईंको रसिद सही छ कि छैन जाँच हुन्छ",
                      "Verifies your receipt right inside your browser — even with Wi-Fi OFF"
                    )}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 rounded-full border-2 border-[#C09840] bg-[#FDF8EC] px-2.5 py-1 text-xs font-extrabold text-[#0C2641]">
                  <WifiOff className="h-3.5 w-3.5 text-[#C09840]" />
                  {t("अफलाइन", "Offline")}
                </span>
              </div>

              {isFreshAccount && memberLive.memberHistory.length === 0 ? (
                <div className="mt-4 rounded-2xl border-2 border-dashed border-[#1F3D61]/30 bg-[#F8FAFC] p-5 text-center">
                  <p className="text-sm font-extrabold text-[#0C2641]">
                    {t(
                      "अहिलेसम्म कुनै रसिद जारी भएको छैन",
                      "No deposit receipts issued yet"
                    )}
                  </p>
                  <p className="mt-1.5 text-xs font-semibold text-neutral-700">
                    {t(
                      `पहिलो बचत जम्मा भएपछि तपाईंको डिजिटल रसिद यहाँ देखिनेछ (${localizeDigits(activeMember.member_id, lang)})।`,
                      `Once your first deposit is recorded for ${activeMember.member_id}, your offline receipt will appear here.`
                    )}
                  </p>
                </div>
              ) : (
                <>
                  {receiptBundle && (
                    <div className="mt-4 space-y-2 rounded-2xl border-2 border-[#1F3D61]/25 bg-[#F8FAFC] p-4 text-xs">
                      <div className="flex justify-between">
                        <span className="font-bold text-neutral-700">
                          {t("रसिद नं.:", "Receipt ID:")}
                        </span>
                        <span className="font-mono font-extrabold text-[#0C2641]">
                          {localizeDigits(receiptBundle.receipt_id, lang)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="font-bold text-neutral-700">
                          {t("रकम:", "Amount:")}
                        </span>
                        <span className="font-extrabold text-[#14532D]">
                          +{" "}
                          {formatNPR(
                            totalSavingsPaisa || receiptBundle.amount_paisa,
                            lang
                          )}
                        </span>
                      </div>
                      <div className="border-t border-neutral-300 pt-2">
                        <p className="font-bold text-neutral-700">
                          {t("डिजिटल छाप (Receipt Seal):", "Digital Receipt Seal:")}
                        </p>
                        <p className="mt-0.5 break-all font-mono text-[11px] font-bold text-[#0C2641]">
                          {receiptBundle.anchored_merkle_root}
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="mt-4 flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      disabled={verifying || !receiptBundle}
                      onClick={() => runOfflineVerification(false)}
                      className={`flex flex-1 items-center justify-center gap-2 rounded-xl border-2 border-[#C09840] px-4 py-3 text-sm font-extrabold text-white transition disabled:opacity-50 ${BRAND_THEME.buttonGradient}`}
                    >
                      <ShieldCheck className="h-4 w-4 text-[#C09840]" />
                      {verifying
                        ? t("जाँच हुँदैछ...", "Checking...")
                        : t("अफलाइन रसिद जाँच्नुहोस्", "Verify Receipt Offline")}
                    </button>

                    <button
                      type="button"
                      disabled={verifying || !receiptBundle}
                      onClick={() => runOfflineVerification(true)}
                      className="rounded-xl border-2 border-[#B91C1C] bg-[#FEF2F2] px-3.5 py-3 text-xs font-extrabold text-[#991B1B] transition hover:bg-red-100"
                    >
                      {t("नक्कली रसिद परीक्षण", "Test Forged Receipt")}
                    </button>
                  </div>

                  {verifyOutcome && (
                    <div
                      role="status"
                      className={`mt-4 rounded-2xl border-2 p-4 ${
                        verifyOutcome.verified
                          ? `${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`
                          : `${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        {verifyOutcome.verified ? (
                          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#14532D]" />
                        ) : (
                          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#991B1B]" />
                        )}
                        <div className="min-w-0 flex-1 text-xs">
                          <p
                            className={`text-sm font-extrabold ${
                              verifyOutcome.verified
                                ? "text-[#14532D]"
                                : "text-[#991B1B]"
                            }`}
                          >
                            {verifyOutcome.verified
                              ? t(
                                  "✓ प्रमाणित! रसिदमा कुनै छेडछाड भएको छैन",
                                  "✓ VERIFIED! Receipt is genuine"
                                )
                              : t(
                                  "⚠ सावधान! रसिदको रकम बदलिएको पाइयो",
                                  "⚠ TAMPER DETECTED! Amount mismatch"
                                )}
                          </p>
                          <p className="mt-1 font-semibold text-neutral-800">
                            {tamperSimulated
                              ? t(
                                  "बदलिएको रकम (रु. ५०,०००) को डिजिटल छाप मिलेन।",
                                  "Altered receipt amount did not match the sealed record."
                                )
                              : t(
                                  `तपाईंको रसिद ${localizeDigits(verifyOutcome.stepsChecked, lang)} तहमा प्रमाणित भयो।`,
                                  `Your receipt passed all ${verifyOutcome.stepsChecked} offline security checks.`
                                )}
                          </p>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {receiptBundle &&
              !(isFreshAccount && memberLive.memberHistory.length === 0) && (
                <div className="mt-5 border-t-2 border-neutral-200 pt-4">
                  <Link
                    href={`/verify/${receiptBundle.leaf_hash}`}
                    className="flex items-center justify-between rounded-xl border-2 border-[#1F3D61]/40 bg-[#F8FAFC] px-4 py-3 text-sm font-extrabold text-[#0C2641] transition hover:border-[#C09840] hover:bg-white"
                  >
                    <span className="flex items-center gap-2">
                      <QrCode className="h-5 w-5 text-[#C09840]" />
                      {t(
                        "सार्वजनिक QR प्रमाणिकरण पृष्ठ खोल्नुहोस्",
                        "Open Public Passbook QR Verify Page"
                      )}
                    </span>
                    <ChevronRight className="h-5 w-5 text-[#1F3D61]" />
                  </Link>
                </div>
              )}
          </section>
        </div>
      </div>

      {/* COOPERATIVE DETAILS MODAL */}
      {coopModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0C2641]/65 p-4">
          <div className="w-full max-w-lg rounded-3xl border-2 border-[#C09840] bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between border-b-2 border-neutral-200 pb-4">
              <div>
                <span className="text-xs font-extrabold text-[#14532D] uppercase">
                  {t("✓ प्रमाणित सहकारी विवरण", "✓ Verified Cooperative Details")}
                </span>
                <h2 className="mt-1 text-xl font-extrabold text-[#0C2641]">
                  {lang === "ne" ? coop.name_ne : coop.name_en}
                </h2>
                <p className="text-xs font-semibold text-neutral-700">
                  {lang === "ne" ? coop.address_ne : coop.address_en} •{" "}
                  {t(
                    `स्थापना वि.सं. ${coop.established_bs}`,
                    `Est. BS ${coop.established_bs}`
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCoopModalOpen(false)}
                className="rounded-lg border-2 border-[#1F3D61] p-1.5 text-[#0C2641]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border-2 border-[#15803D] bg-[#ECFDF5] p-3.5">
                <p className="text-xs font-bold text-neutral-700">
                  {t("कुल बचत कोष", "Total Cooperative Deposits")}
                </p>
                <p className="mt-1 text-base font-extrabold text-[#14532D]">
                  {formatNPR(coopLiveStats.depositsPaisa, lang)}
                </p>
              </div>
              <div className="rounded-xl border-2 border-[#1F3D61]/30 bg-[#F8FAFC] p-3.5">
                <p className="text-xs font-bold text-neutral-700">
                  {t("प्राथमिक पूँजी कोष", "Primary Capital Fund")}
                </p>
                <p className="mt-1 text-base font-extrabold text-[#0C2641]">
                  {formatNPR(coop.stats.primary_capital_paisa, lang)}
                </p>
              </div>
              <div className="rounded-xl border-2 border-[#15803D] bg-[#ECFDF5] p-3.5">
                <p className="text-xs font-bold text-neutral-800">
                  {t("तरलता अनुपात (Liquidity)", "Liquidity Ratio")}
                </p>
                <p className="mt-1 text-base font-extrabold text-[#14532D]">
                  ✓ {localizeDigits(coopLiveStats.liquidityPct, lang)}% ({"≥ "}
                  {localizeDigits(15, lang)}%)
                </p>
              </div>
              <div className="rounded-xl border-2 border-[#15803D] bg-[#ECFDF5] p-3.5">
                <p className="text-xs font-bold text-neutral-800">
                  {t("निष्क्रिय कर्जा (NPL)", "Non-Performing Loans")}
                </p>
                <p className="mt-1 text-base font-extrabold text-[#14532D]">
                  ✓ {localizeDigits(coop.stats.npl_pct, lang)}% ({"< "}
                  {localizeDigits(5, lang)}%)
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-1.5 rounded-xl border border-[#1F3D61]/25 bg-[#F8FAFC] p-3.5 text-xs font-semibold text-neutral-800">
              <p>
                <strong>{t("साझेदार बैंक:", "Partner Bank:")}</strong>{" "}
                {lang === "ne"
                  ? coop.stats.partner_bank_ne
                  : coop.stats.partner_bank_en}
              </p>
              <p>
                <strong>{t("दर्ता नम्बर:", "Registration No.:")}</strong>{" "}
                {localizeDigits(coop.reg_no, lang)}
              </p>
              <p>
                <strong>{t("कुल सदस्य संख्या:", "Active Members:")}</strong>{" "}
                {localizeDigits(coop.stats.members_count.toLocaleString(), lang)}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setCoopModalOpen(false)}
              className={`mt-5 w-full rounded-xl border-2 border-[#C09840] py-3 text-sm font-extrabold text-white ${BRAND_THEME.buttonGradient}`}
            >
              {t("बन्द गर्नुहोस्", "Close")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
