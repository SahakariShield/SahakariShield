"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import {
  Scale,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  Network,
  Database,
  RotateCcw,
  CheckCircle2,
  Flame,
  Clock,
  Lock,
  Terminal,
  Users,
  History,
  Printer,
  Download,
  Search,
  ChevronDown,
  ChevronUp,
  FileCheck2,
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
  exportAuditLogCSV,
  openPrintableCoopAuditReport,
  openPrintableMemberAuditReport,
} from "@/lib/auditLogExport";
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
  getAllVerifiedMembers,
  getLiveTransactions,
  LiveTransaction,
  MemberRecord,
  subscribeLiveLedger,
} from "@/lib/liveStore";
import type { StatementLang } from "@/lib/statementExport";
import { sha256Hex } from "@/lib/webcrypto";
import CollusionGraph, {
  CollusionGraphPayload,
} from "@/components/CollusionGraph";

type AuditorTab = "alerts" | "members" | "transactions" | "graph" | "tamper";
type VerdictAction = "FREEZE_ACCOUNT" | "ESCALATE_NCRA" | "APPROVE_CLEAN";

interface AscAlert {
  id: string;
  tier: "IMMEDIATE" | "WEEKLY";
  title_en: string;
  title_ne: string;
  member_id: string;
  member_name: string;
  amount_paisa: number;
  fraud_probability: number;
  collusion_links_count: number;
  law_citation: string;
  factors_en: string[];
  factors_ne: string[];
  created_at: string;
  verdict?: {
    action: VerdictAction;
    note: string;
    sealed_hash: string;
    sealed_at: string;
  };
}

interface LedgerChainBlock {
  seq_no: number;
  batch_date: string;
  tx_id: string;
  member_id: string;
  recorded_amount_paisa: number;
  actual_db_amount_paisa: number;
  prev_hash: string;
  stored_hash: string;
  recomputed_hash: string;
  status: "VERIFIED" | "TAMPERED" | "CHAIN_BROKEN";
}

const INITIAL_ALERTS: AscAlert[] = [
  {
    id: "ASC-2026-901",
    tier: "IMMEDIATE",
    title_en: "Connected Insider Loan Ring & Board Guarantee",
    title_ne: "सञ्चालक मिलेमतो सञ्जाल र गैरकानुनी कर्जा जमानत",
    member_id: "M0002",
    member_name: "Narayan Shrestha → M0088 / M0091",
    amount_paisa: 117000000,
    fraud_probability: 89.4,
    collusion_links_count: 3,
    law_citation: "Cooperatives Act, 2017 — Sec. 46 & Sec. 122(e)",
    factors_en: [
      "Collusion Graph linked Board Director M0002 to 2 borrowers via shared bank details",
      "Isolation Forest marked loan size & 48-hour approval pace as unusual",
      "Same land parcel listed as collateral on M0088 and M0091",
    ],
    factors_ne: [
      "मिलेमतो ग्राफमा सञ्चालक M0002 र २ ऋणीको बैंक विवरण एकै देखिएको",
      "Isolation Forest ले कर्जा रकम र ४८ घण्टाभित्रको स्वीकृतिलाई असामान्य चिह्नित गरेको",
      "M0088 र M0091 मा एउटै जग्गाको धितो दोहोर्याएर राखिएको",
    ],
    created_at: "Today, 10:05 NST",
  },
  {
    id: "ASC-2026-902",
    tier: "IMMEDIATE",
    title_en: "Bank Debit Missing From Cooperative Books",
    title_ne: "बैंकबाट झिकिएको तर सहकारी लेजरमा नदेखिएको रकम",
    member_id: "NABIL-9930",
    member_name: "Unlinked External A/C #4419",
    amount_paisa: 77000000,
    fraud_probability: 82.0,
    collusion_links_count: 2,
    law_citation: "NRB AML/CFT Directive & Sec. 73 Reconciliation Rule",
    factors_en: [
      "2 Nabil Bank withdrawals (NPR 4.5L & NPR 3.2L) do not appear in internal ledger",
      "Isolation Forest flagged after-hours transfer timing",
    ],
    factors_ne: [
      "नबिल बैंकबाट झिकिएको रु. ४.५ लाख र रु. ३.२ लाख सहकारी लेजरमा नदेखिएको",
      "कार्यालय समय बाहिरको रकम ट्रान्सफर Isolation Forest द्वारा चिह्नित",
    ],
    created_at: "Today, 09:30 NST",
  },
  {
    id: "ASC-2026-887",
    tier: "WEEKLY",
    title_en: "Repeated Cash Deposits Just Below NPR 5 Lakh Limit",
    title_ne: "रु. ५ लाख सीमा ठीक तल दोहोरिएका नगद जम्मा",
    member_id: "M0042",
    member_name: "Hari Bahadur Thapa",
    amount_paisa: 49500000,
    fraud_probability: 61.5,
    collusion_links_count: 1,
    law_citation: "NRB AML/CFT Cash Threshold Watch",
    factors_en: [
      "3 consecutive cash deposits between NPR 4.90L and NPR 4.95L",
      "Needs simple source-of-funds confirmation from member",
    ],
    factors_ne: [
      "रु. ४.९०–४.९५ लाखबीच लगातार ३ पटक नगद जम्मा",
      "सदस्यबाट आयस्रोतको सामान्य पुष्टि आवश्यक",
    ],
    created_at: "2 days ago",
  },
];

async function buildHashChain(tamperSeqNo?: number): Promise<LedgerChainBlock[]> {
  const baseRows = [
    { seq_no: 411, batch_date: "2026-12-23", tx_id: "TX-2026-0838", member_id: "M0021", amount: 18000000 },
    { seq_no: 412, batch_date: "2026-12-24", tx_id: "TX-2026-0841", member_id: "M0014", amount: 10000000 },
    { seq_no: 413, batch_date: "2026-12-25", tx_id: "TX-2026-0842", member_id: "M0031", amount: 35000000 },
    { seq_no: 414, batch_date: "2026-12-25", tx_id: "TX-2026-0845", member_id: "M0037", amount: 24000000 },
  ];

  let prevSealed = "0".repeat(64);
  const sealedHashes: string[] = [];
  const prevHashes: string[] = [];
  for (const r of baseRows) {
    prevHashes.push(prevSealed);
    const h = await sha256Hex(
      `${r.seq_no}|${r.batch_date}|${r.tx_id}|${r.member_id}|${r.amount}|${prevSealed}`
    );
    sealedHashes.push(h);
    prevSealed = h;
  }

  let prevLive = "0".repeat(64);
  let brokenUpstream = false;
  const blocks: LedgerChainBlock[] = [];
  for (let i = 0; i < baseRows.length; i++) {
    const r = baseRows[i];
    const isDirect = tamperSeqNo === r.seq_no;
    const liveAmount = isDirect ? 1000000 : r.amount;
    const recomputed = await sha256Hex(
      `${r.seq_no}|${r.batch_date}|${r.tx_id}|${r.member_id}|${liveAmount}|${prevLive}`
    );
    const status: LedgerChainBlock["status"] = isDirect
      ? "TAMPERED"
      : brokenUpstream || recomputed !== sealedHashes[i]
      ? "CHAIN_BROKEN"
      : "VERIFIED";
    if (status !== "VERIFIED") brokenUpstream = true;
    blocks.push({
      seq_no: r.seq_no,
      batch_date: r.batch_date,
      tx_id: r.tx_id,
      member_id: r.member_id,
      recorded_amount_paisa: r.amount,
      actual_db_amount_paisa: liveAmount,
      prev_hash: prevHashes[i],
      stored_hash: sealedHashes[i],
      recomputed_hash: recomputed,
      status,
    });
    prevLive = recomputed;
  }
  return blocks;
}

function tierBadgeClass(tier: RiskTier): string {
  if (tier === "CRITICAL") return "border-[#B91C1C] bg-[#991B1B] text-white";
  if (tier === "HIGH") return "border-[#B91C1C] bg-[#FEF2F2] text-[#991B1B]";
  if (tier === "MEDIUM") return "border-[#C09840] bg-[#FDF8EC] text-[#0C2641]";
  return "border-[#15803D] bg-[#ECFDF5] text-[#14532D]";
}

export default function AuditorWorkbenchPage() {
  const { lang, t } = useLanguage();
  const [session, setSession] = useState<AuthSession | null>(null);
  const [activeTab, setActiveTab] = useState<AuditorTab>("alerts");
  const [reportLang, setReportLang] = useState<StatementLang>(lang);

  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [liveTxs, setLiveTxs] = useState<LiveTransaction[]>([]);

  const [alerts, setAlerts] = useState<AscAlert[]>(INITIAL_ALERTS);
  const [selectedAlertId, setSelectedAlertId] = useState("ASC-2026-901");
  const [verdictNote, setVerdictNote] = useState("");
  const [sealingVerdict, setSealingVerdict] = useState(false);

  const [memberSearch, setMemberSearch] = useState("");
  const [expandedMemberId, setExpandedMemberId] = useState<string | null>(null);
  const [txSearch, setTxSearch] = useState("");
  const [txRiskFilter, setTxRiskFilter] = useState<"ALL" | RiskTier>("ALL");

  const [externalGraph, setExternalGraph] =
    useState<CollusionGraphPayload | null>(null);
  const [chainBlocks, setChainBlocks] = useState<LedgerChainBlock[]>([]);
  const [tamperActive, setTamperActive] = useState(false);
  const [tamperLoading, setTamperLoading] = useState(false);
  const [sqlLog, setSqlLog] = useState<string | null>(null);

  useEffect(() => {
    setReportLang(lang);
  }, [lang]);

  useEffect(() => {
    setSession(getAuth());
    const syncData = () => {
      setMembers(getAllVerifiedMembers());
      setLiveTxs(getLiveTransactions());
    };
    syncData();
    const unsub = subscribeLiveLedger(syncData);

    buildHashChain().then(setChainBlocks);

    // Try live backend APIs silently (keeps demo state when offline)
    apiFetch<Array<Record<string, unknown>>>("/asc/alerts").then((res) => {
      if (res.ok && Array.isArray(res.data) && res.data.length > 0) {
        const mapped: AscAlert[] = res.data.map((row) => {
          const exp = (row.explanation || {}) as Record<string, unknown>;
          const band = String(row.triage_band || "IMMEDIATE").toUpperCase();
          const score = Number(row.risk_score ?? 0.5);
          const amount = Number(exp.amount_paisa ?? 0);
          const code = String(exp.alert_code || row.source_tier || "ASC_ALERT");
          return {
            id: String(row.alert_id || row.id || "ASC-ALERT"),
            tier: band === "DIGEST" || band === "WEEKLY" ? "WEEKLY" : "IMMEDIATE",
            title_en: code.replaceAll("_", " "),
            title_ne: code.replaceAll("_", " "),
            member_id: String(exp.bank_ref || row.source_tier || "N/A"),
            member_name: String(exp.bank_ref || row.source_tier || "Coop Alert"),
            amount_paisa: Number.isFinite(amount) ? amount : 0,
            fraud_probability: Math.max(
              1,
              Math.min(99, Number((score <= 1 ? score * 100 : score).toFixed(1)))
            ),
            collusion_links_count: Number(exp.collusion_links_count ?? exp.linked_count ?? 1),
            law_citation: "Cooperatives Act, 2074 / NRB Prudential Directive",
            factors_en: [String(exp.triage_reason || code)],
            factors_ne: [String(exp.triage_reason || code)],
            created_at: String(row.created_at || "Live"),
          };
        });
        setAlerts(mapped);
        setSelectedAlertId(mapped[0].id);
      }
    });
    apiFetch<CollusionGraphPayload>("/asc/collusion-graph").then((res) => {
      if (res.ok && res.data) setExternalGraph(res.data);
    });
    apiFetch<{ status?: string; broken_seq_no?: number }>("/audit/verify").then(
      (res) => {
        if (res.ok && res.data?.status === "TAMPERED") {
          setTamperActive(true);
          buildHashChain(res.data.broken_seq_no || 412).then(setChainBlocks);
        }
      }
    );

    return unsub;
  }, []);

  const coop =
    getVerifiedCoop(session?.coop_slug) || getVerifiedCoop(DEFAULT_COOP_SLUG)!;

  const liveStats = useMemo(
    () =>
      computeCoopLiveStats(
        coop.stats.total_deposits_paisa,
        coop.stats.liquidity_pct,
        liveTxs
      ),
    [coop.stats.total_deposits_paisa, coop.stats.liquidity_pct, liveTxs]
  );

  // Full live Isolation Forest + Collusion Graph scoring
  const auditModel = useMemo(() => {
    const collusionSignals = buildCollusionSignals(members, liveTxs);
    const txScores = scoreTransactions(
      liveTxs,
      members,
      coop.stats.primary_capital_paisa,
      collusionSignals
    );
    const memberScores = scoreMembers(members, liveTxs, txScores, collusionSignals);
    const coopScore = scoreCooperative(
      members,
      liveTxs,
      txScores,
      memberScores,
      collusionSignals,
      {
        liquidityPct: liveStats.liquidityPct,
        nplPct: coop.stats.npl_pct,
        tamperActive,
      }
    );
    return { collusionSignals, txScores, memberScores, coopScore };
  }, [
    members,
    liveTxs,
    coop.stats.primary_capital_paisa,
    coop.stats.npl_pct,
    liveStats.liquidityPct,
    tamperActive,
  ]);

  const singleObligorCapPaisa = Math.floor(
    (coop.stats.primary_capital_paisa * 15) / 100
  );
  const totalMemberSavingsPaisa = Array.from(
    auditModel.memberScores.values()
  ).reduce((s, m) => s + m.live_savings_paisa, 0);
  const totalMemberDebtPaisa = Array.from(
    auditModel.memberScores.values()
  ).reduce((s, m) => s + m.live_debt_paisa, 0);

  const complianceChecks = [
    {
      label_en: "Cash Reserve Liquidity (≥ 15%)",
      label_ne: "नगद तरलता अनुपात (≥ १५%)",
      detail_en: `${liveStats.liquidityPct}% available`,
      detail_ne: `${localizeDigits(liveStats.liquidityPct, lang)}% उपलब्ध`,
      pass: liveStats.liquidityPct >= 15,
    },
    {
      label_en: "Overdue Loans / NPL (< 5%)",
      label_ne: "निष्क्रिय कर्जा अनुपात (< ५%)",
      detail_en: `${coop.stats.npl_pct}% current`,
      detail_ne: `हाल ${localizeDigits(coop.stats.npl_pct, lang)}%`,
      pass: coop.stats.npl_pct < 5,
    },
    {
      label_en: "Single-Borrower 15% Capital Cap",
      label_ne: "एकल ऋणी १५% पूँजी सीमा",
      detail_en: `Max ${formatNPR(singleObligorCapPaisa, "en")}`,
      detail_ne: `अधिकतम ${formatNPR(singleObligorCapPaisa, "ne")}`,
      pass: !liveTxs.some(
        (tx) =>
          tx.transaction_type === "LOAN_DISBURSEMENT" &&
          tx.amount_paisa > singleObligorCapPaisa
      ),
    },
    {
      label_en: "No Board Director Guarantee (Sec. 46)",
      label_ne: "सञ्चालक जमानत रोक (दफा ४६)",
      detail_en: "Checked via Collusion Graph",
      detail_ne: "मिलेमतो ग्राफबाट जाँच",
      pass: !auditModel.collusionSignals.edges.some(
        (e) => e.edge_type === "DIRECTOR_GUARANTEE"
      ),
    },
    {
      label_en: "Ledger Hash-Chain Intact (SHA-256)",
      label_ne: "लेजर ह्यास-चेन सुरक्षित (SHA-256)",
      detail_en: tamperActive ? "Broken at Seq #412" : "All blocks match",
      detail_ne: tamperActive ? "Seq #४१२ भङ्ग" : "सबै ब्लक मिलेको",
      pass: !tamperActive,
    },
  ];

  const immediateAlerts = alerts.filter((a) => a.tier === "IMMEDIATE");
  const weeklyAlerts = alerts.filter((a) => a.tier === "WEEKLY");
  const selectedAlert = alerts.find((a) => a.id === selectedAlertId) || alerts[0];

  const filteredMembers = members.filter((m) => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      m.member_id.toLowerCase().includes(q) ||
      m.name_en.toLowerCase().includes(q) ||
      m.name_ne.toLowerCase().includes(q) ||
      m.phone.includes(q)
    );
  });

  const filteredTxs = liveTxs.filter((tx) => {
    const q = txSearch.trim().toLowerCase();
    const sc = auditModel.txScores.get(tx.id);
    if (txRiskFilter !== "ALL" && sc?.tier !== txRiskFilter) return false;
    if (!q) return true;
    return (
      tx.id.toLowerCase().includes(q) ||
      tx.member_id.toLowerCase().includes(q) ||
      tx.member_name.toLowerCase().includes(q) ||
      tx.reference_no.toLowerCase().includes(q) ||
      tx.purpose.toLowerCase().includes(q)
    );
  });

  const handlePrintFullAudit = () => {
    const printableAlerts = alerts.map((a) => ({
      id: a.id,
      tier: a.tier,
      title_en: a.title_en,
      title_ne: a.title_ne,
      member_name: a.member_name,
      amount_paisa: a.amount_paisa,
      fraud_probability: a.fraud_probability,
      law_citation: a.law_citation,
      verdict_label: a.verdict ? verdictLabel(a.verdict.action) : undefined,
      verdict_note: a.verdict?.note,
      sealed_hash: a.verdict?.sealed_hash,
    }));
    openPrintableCoopAuditReport(
      coop,
      liveStats,
      auditModel.coopScore,
      members,
      auditModel.memberScores,
      liveTxs,
      auditModel.txScores,
      tamperActive,
      printableAlerts,
      reportLang
    );
  };

  const handleExportFullCsv = () => {
    exportAuditLogCSV(
      coop,
      members,
      auditModel.memberScores,
      liveTxs,
      auditModel.txScores,
      reportLang
    );
  };

  const handleSealVerdict = async (action: VerdictAction) => {
    if (!selectedAlert) return;
    setSealingVerdict(true);
    const noteText =
      verdictNote.trim() ||
      (action === "FREEZE_ACCOUNT"
        ? "Account paused pending ASC committee review."
        : action === "ESCALATE_NCRA"
        ? "Sent to NCRA & Department of Cooperatives with audit log."
        : "Reviewed supporting records; cleared by ASC.");

    const backendVerdictMap: Record<VerdictAction, string> = {
      FREEZE_ACCOUNT: "ESCALATE_BOARD_FREEZE_AND_EGM",
      ESCALATE_NCRA: "CONFIRM_FRAUD_GENERATE_GOAML_STR",
      APPROVE_CLEAN: "CLEARED_WITH_EVIDENCE",
    };

    const apiRes = await apiFetch<{ sealed_hash?: string; verdict_sha256?: string }>(
      `/asc/alerts/${encodeURIComponent(selectedAlert.id)}/verdict`,
      {
        method: "POST",
    body: JSON.stringify({
          verdict: backendVerdictMap[action],
          rationale:
            noteText.length >= 10 ? noteText : `${noteText} (ASC signed)`,
        }),

      }
    );
    const timestamp =
      new Date().toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
      }) + " NST";
    const sealedHash =
      apiRes.data?.verdict_sha256 ||
      apiRes.data?.sealed_hash ||
      (await sha256Hex(`${selectedAlert.id}|${action}|${noteText}|${timestamp}`));

    setAlerts((prev) =>
      prev.map((item) =>
        item.id === selectedAlert.id
          ? {
              ...item,
              verdict: {
                action,
                note: noteText,
                sealed_hash: sealedHash,
                sealed_at: timestamp,
              },
            }
          : item
      )
    );
    setVerdictNote("");
    setSealingVerdict(false);
  };

  const handleSimulateDbaTamper = async () => {
    setTamperLoading(true);
    await apiFetch("/demo/simulate-dba-tamper", { method: "POST" });
    setChainBlocks(await buildHashChain(412));
    setTamperActive(true);
    setSqlLog(
      "UPDATE ledger_entries SET amount_paisa = 1000000 WHERE seq_no = 412; -- Altered Sita Tamang's NPR 1,00,000.00 -> NPR 10,000.00 directly in DB"
    );
    setTamperLoading(false);
  };

  const handleResetTamper = async () => {
    setTamperLoading(true);
    await apiFetch("/demo/reset", { method: "POST" });
    setChainBlocks(await buildHashChain());
    setTamperActive(false);
    setSqlLog(null);
    setTamperLoading(false);
  };

  const verdictLabel = (action: VerdictAction) => {
    if (action === "FREEZE_ACCOUNT") {
      return t("⚠ खाता रोक्का (FREEZE)", "⚠ ACCOUNT FROZEN");
    }
    if (action === "ESCALATE_NCRA") {
      return t("▲ NCRA मा पठाइयो", "▲ ESCALATED TO NCRA");
    }
    return t("✓ सफा प्रमाणित", "✓ CLEARED");
  };

  return (
    <div className={`min-h-screen px-4 py-6 sm:px-6 ${BRAND_THEME.pageBg}`}>
      <div className="mx-auto max-w-6xl space-y-6">
        {/* TOP HEADER + PRINT / CSV AUDIT LOG BAR */}
        <section
          className={`rounded-3xl border-2 border-[#C09840] p-6 text-white shadow-md ${BRAND_THEME.heroGradient}`}
        >
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
            <div>
              <p className="text-xs font-extrabold tracking-wide text-[#E5D3A3] uppercase">
                {lang === "ne" ? coop.name_ne : coop.name_en} • ASC AUDIT PORTAL
              </p>
              <h1 className="mt-1 text-2xl font-extrabold text-white">
                {t(
                  "लेखा सुपरीवेक्षण कार्यकक्ष (पूर्ण सहकारी अडिट)",
                  "Full Cooperative Audit Workbench"
                )}
              </h1>
              <p className="mt-0.5 text-sm font-semibold text-[#E5D3A3]">
                {t(
                  "सबै सदस्य, सबै कारोबार, Isolation Forest र Collusion Graph जोखिम जाँच, र प्रिन्ट हुने अडिट लग",
                  "Every member, every transaction, Isolation Forest + Collusion Graph risk signals & printable audit logs"
                )}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setActiveTab("tamper")}
              className={`flex items-center gap-2.5 self-start rounded-2xl border-2 px-4 py-3 text-left transition lg:self-auto ${
                tamperActive
                  ? `${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder} ${FINANCE_THEME.debtText}`
                  : `${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder} ${FINANCE_THEME.incomeText}`
              }`}
            >
              {tamperActive ? (
                <ShieldAlert className="h-6 w-6 shrink-0" />
              ) : (
                <ShieldCheck className="h-6 w-6 shrink-0" />
              )}
              <div>
                <p className="text-xs font-extrabold uppercase">
                  {tamperActive
                    ? t("⚠ लेजर छेडछाड!", "⚠ LEDGER TAMPERED")
                    : t("✓ लेजर सुरक्षित", "✓ LEDGER INTACT")}
                </p>
                <p className="text-[11px] font-bold text-neutral-800">
                  {tamperActive
                    ? t("Seq #४१२ भङ्ग", "Broken at Seq #412")
                    : t("SHA-256 प्रमाणित", "SHA-256 verified")}
                </p>
              </div>
            </button>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2.5 border-t border-[#C09840]/40 pt-4">
            <div className="inline-flex items-center rounded-xl border-2 border-[#C09840] bg-[#0C2641] p-1 text-xs font-extrabold">
              <span className="px-2 text-[#E5D3A3]">
                {t("रिपोर्ट भाषा:", "Report:")}
              </span>
              <button
                type="button"
                onClick={() => setReportLang("ne")}
                className={`rounded-lg px-2.5 py-1 transition ${
                  reportLang === "ne"
                    ? "bg-[#C09840] text-[#0C2641]"
                    : "text-white hover:bg-[#1F3D61]"
                }`}
              >
                नेपाली
              </button>
              <button
                type="button"
                onClick={() => setReportLang("en")}
                className={`rounded-lg px-2.5 py-1 transition ${
                  reportLang === "en"
                    ? "bg-[#C09840] text-[#0C2641]"
                    : "text-white hover:bg-[#1F3D61]"
                }`}
              >
                English
              </button>
            </div>

            <button
              type="button"
              onClick={handleExportFullCsv}
              className="inline-flex items-center gap-1.5 rounded-xl border-2 border-[#C09840] bg-[#0C2641]/70 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-[#1F3D61]"
            >
              <Download className="h-4 w-4 text-[#C09840]" />
              {t("पूर्ण अडिट CSV डाउनलोड", "Export Full Audit CSV")}
            </button>

            <button
              type="button"
              onClick={handlePrintFullAudit}
              className="inline-flex items-center gap-1.5 rounded-xl border-2 border-[#C09840] bg-[#C09840] px-4 py-2 text-xs font-extrabold text-[#0C2641] hover:bg-[#D4AE56]"
            >
              <Printer className="h-4 w-4" />
              {t(
                "पूर्ण अडिट लग प्रिन्ट / PDF",
                "Print / PDF Full Audit Log"
              )}
            </button>
          </div>
        </section>

        {/* 5 FULL-COOPERATIVE KPI CARDS */}
        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div
            className={`rounded-2xl border-2 p-4 ${
              auditModel.coopScore.tier === "LOW"
                ? `${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`
                : auditModel.coopScore.tier === "MEDIUM"
                ? `${FINANCE_THEME.warningBg} ${FINANCE_THEME.warningBorder}`
                : `${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`
            }`}
          >
            <p className="text-xs font-extrabold text-[#0C2641]">
              {t("सहकारी जोखिम सम्भावना", "Overall Risk Signal")}
            </p>
            <p
              className={`mt-1.5 text-2xl font-extrabold ${
                auditModel.coopScore.tier === "LOW"
                  ? "text-[#14532D]"
                  : auditModel.coopScore.tier === "MEDIUM"
                  ? "text-[#0C2641]"
                  : "text-[#991B1B]"
              }`}
            >
              {localizeDigits(
                auditModel.coopScore.coop_fraud_probability.toFixed(1),
                lang
              )}
              %
            </p>
            <p className="mt-0.5 text-[11px] font-bold text-neutral-700">
              {riskTierLabel(auditModel.coopScore.tier, lang)} • IF{" "}
              {localizeDigits(auditModel.coopScore.avg_isolation_score, lang)}
            </p>
          </div>

          <div className="rounded-2xl border-2 border-[#1F3D61]/30 bg-white p-4">
            <p className="text-xs font-extrabold text-[#0C2641]">
              {t("कुल दर्ता सदस्यहरू", "Audited Members")}
            </p>
            <p className="mt-1.5 text-2xl font-extrabold text-[#0C2641]">
              {localizeDigits(members.length, lang)}
            </p>
            <p className="mt-0.5 text-[11px] font-bold text-[#991B1B]">
              {localizeDigits(auditModel.coopScore.high_risk_member_count, lang)}{" "}
              {t("उच्च जोखिम", "high risk")}
            </p>
          </div>

          <div className="rounded-2xl border-2 border-[#1F3D61]/30 bg-white p-4">
            <p className="text-xs font-extrabold text-[#0C2641]">
              {t("सबै कारोबारहरू", "Audited Transactions")}
            </p>
            <p className="mt-1.5 text-2xl font-extrabold text-[#0C2641]">
              {localizeDigits(liveTxs.length, lang)}
            </p>
            <p className="mt-0.5 text-[11px] font-bold text-[#991B1B]">
              {localizeDigits(auditModel.coopScore.high_risk_tx_count, lang)}{" "}
              {t("चिह्नित कारोबार", "flagged")}
            </p>
          </div>

          <div
            className={`rounded-2xl border-2 p-4 ${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`}
          >
            <p className="text-xs font-extrabold text-[#0C2641]">
              {t("सक्रिय बचत / कोष", "Total Deposits (Live)")}
            </p>
            <p className="mt-1.5 whitespace-nowrap text-base font-extrabold text-[#14532D] xl:text-lg">
              {formatNPR(liveStats.depositsPaisa, lang)}
            </p>
            <p className="mt-0.5 text-[11px] font-bold text-neutral-800">
              {t("तरलता:", "Liquidity:")}{" "}
              {localizeDigits(liveStats.liquidityPct, lang)}%
            </p>
          </div>

          <div className="rounded-2xl border-2 border-[#C09840] bg-gradient-to-br from-[#FDF8EC] to-white p-4">
            <p className="text-xs font-extrabold text-[#0C2641]">
              {t("मिलेमतो ग्राफ जडान", "Collusion Graph Links")}
            </p>
            <p className="mt-1.5 text-2xl font-extrabold text-[#0C2641]">
              {localizeDigits(auditModel.coopScore.collusion_edge_count, lang)}
            </p>
            <p className="mt-0.5 text-[11px] font-bold text-neutral-700">
              {localizeDigits(
                auditModel.coopScore.collusion_cluster_count,
                lang
              )}{" "}
              {t("सञ्जाल समूह", "connected group(s)")}
            </p>
          </div>
        </section>

        {/* STATUTORY AUDIT COMPLIANCE CHECKLIST */}
        <section className="rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-5 shadow-xs">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-extrabold text-[#0C2641]">
              <FileCheck2 className="h-4 w-4 text-[#C09840]" />
              {t(
                "सहकारी कानुनी अनुपालन जाँचसूची (Statutory Audit Checklist)",
                "Statutory Compliance Checklist (Cooperatives Act 2017)"
              )}
            </h2>
            <span className="text-[11px] font-semibold text-neutral-600">
              {t(
                "Isolation Forest + Collusion Graph — जोखिम प्रतिशत अनुमानित सङ्केत मात्र हो, कानुनी प्रमाण होइन",
                "Isolation Forest + Collusion Graph — risk % is a screening signal, not legal proof"
              )}
            </span>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            {complianceChecks.map((c, idx) => (
              <div
                key={idx}
                className={`rounded-2xl border-2 p-3 text-xs ${
                  c.pass
                    ? "border-[#15803D] bg-[#ECFDF5]"
                    : "border-[#B91C1C] bg-[#FEF2F2]"
                }`}
              >
                <p
                  className={`font-extrabold ${
                    c.pass ? "text-[#14532D]" : "text-[#991B1B]"
                  }`}
                >
                  {c.pass ? "✓ " : "⚠ "}
                  {lang === "ne" ? c.label_ne : c.label_en}
                </p>
                <p className="mt-1 font-semibold text-neutral-800">
                  {lang === "ne" ? c.detail_ne : c.detail_en}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* TABS */}
        <div className="flex flex-wrap gap-2 border-b-2 border-[#1F3D61]/25 pb-2">
          {[
            {
              key: "alerts",
              label: t("अलर्ट र निर्णयहरू", "Alerts & Verdicts"),
              icon: Scale,
            },
            {
              key: "members",
              label: t(
                `सबै सदस्य अडिट (${localizeDigits(members.length, lang)})`,
                `All Members (${members.length})`
              ),
              icon: Users,
            },
            {
              key: "transactions",
              label: t(
                `पूर्ण कारोबार लग (${localizeDigits(liveTxs.length, lang)})`,
                `All Transactions (${liveTxs.length})`
              ),
              icon: History,
            },
            {
              key: "graph",
              label: t("मिलेमतो ग्राफ र Benford", "Collusion Graph & Digits"),
              icon: Network,
            },
            {
              key: "tamper",
              label: t("डाटाबेस छेडछाड जाँच", "DB Tamper Check"),
              icon: Database,
            },
          ].map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key as AuditorTab)}
                className={`flex items-center gap-2 rounded-xl border-2 px-4 py-2.5 text-sm font-extrabold transition ${
                  isActive
                    ? "border-[#C09840] bg-gradient-to-r from-[#0C2641] to-[#1F3D61] text-white"
                    : "border-[#1F3D61]/30 bg-white text-[#0C2641] hover:border-[#C09840]"
                }`}
              >
                <Icon
                  className={`h-4 w-4 ${
                    isActive ? "text-[#C09840]" : "text-[#1F3D61]"
                  }`}
                />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* TAB 1: ALERTS & SEALED VERDICTS (NO Z-SCORE) */}
        {activeTab === "alerts" && (
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-5">
              <div className="space-y-2.5">
                <h2 className="flex items-center gap-1.5 text-xs font-extrabold tracking-wide text-[#991B1B] uppercase">
                  <Flame className="h-4 w-4" />
                  {t("तत्काल जाँच (Immediate)", "Urgent Audit Cases")}
                </h2>
                {immediateAlerts.map((item) => {
                  const isSelected = selectedAlert?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedAlertId(item.id)}
                      className={`w-full rounded-2xl border-2 p-4 text-left transition ${
                        isSelected
                          ? "border-[#0C2641] bg-white shadow-sm ring-2 ring-[#C09840]"
                          : "border-[#B91C1C]/60 bg-[#FEF2F2]/70 hover:bg-white"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-extrabold text-[#991B1B]">
                          ⚠ {localizeDigits(item.id, lang)} •{" "}
                          {localizeDigits(item.fraud_probability.toFixed(0), lang)}%
                        </span>
                        {item.verdict ? (
                          <span className="rounded-full border border-[#15803D] bg-[#ECFDF5] px-2 py-0.5 text-[10px] font-extrabold text-[#14532D]">
                            ✓ {t("निर्णय सिल", "SEALED")}
                          </span>
                        ) : (
                          <span className="rounded-full border border-[#B91C1C] bg-white px-2 py-0.5 text-[10px] font-extrabold text-[#991B1B]">
                            {t("बाँकी", "OPEN")}
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 text-sm font-extrabold text-[#0C2641]">
                        {lang === "ne" ? item.title_ne : item.title_en}
                      </p>
                      <div className="mt-2 flex items-center justify-between text-xs font-bold text-neutral-700">
                        <span>{item.member_name}</span>
                        <span className="text-[#991B1B]">
                          {formatNPR(item.amount_paisa, lang)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="space-y-2.5 pt-2">
                <h2 className="flex items-center gap-1.5 text-xs font-extrabold tracking-wide text-[#0C2641] uppercase">
                  <Clock className="h-4 w-4 text-[#C09840]" />
                  {t("साप्ताहिक समीक्षा (Weekly)", "Weekly Review Cases")}
                </h2>
                {weeklyAlerts.map((item) => {
                  const isSelected = selectedAlert?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedAlertId(item.id)}
                      className={`w-full rounded-2xl border-2 p-4 text-left transition ${
                        isSelected
                          ? "border-[#0C2641] bg-white shadow-sm ring-2 ring-[#C09840]"
                          : "border-[#C09840] bg-[#FDF8EC] hover:bg-white"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-extrabold text-[#0C2641]">
                          ▲ {localizeDigits(item.id, lang)} •{" "}
                          {localizeDigits(item.fraud_probability.toFixed(0), lang)}%
                        </span>
                        <span className="rounded-full border border-[#C09840] bg-white px-2 py-0.5 text-[10px] font-extrabold text-[#0C2641]">
                          {item.verdict
                            ? t("निर्णय सिल", "SEALED")
                            : t("समीक्षा", "REVIEW")}
                        </span>
                      </div>
                      <p className="mt-1.5 text-sm font-extrabold text-[#0C2641]">
                        {lang === "ne" ? item.title_ne : item.title_en}
                      </p>
                      <div className="mt-2 flex items-center justify-between text-xs font-bold text-neutral-700">
                        <span>{item.member_name}</span>
                        <span>{formatNPR(item.amount_paisa, lang)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedAlert && (
              <div className="rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs lg:col-span-7">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-neutral-200 pb-4">
                  <div>
                    <span className="inline-block rounded-full border-2 border-[#B91C1C] bg-[#FEF2F2] px-3 py-0.5 font-mono text-xs font-extrabold text-[#991B1B]">
                      {localizeDigits(selectedAlert.id, lang)} •{" "}
                      {localizeDigits(selectedAlert.created_at, lang)}
                    </span>
                    <h2 className="mt-2 text-xl font-extrabold text-[#0C2641]">
                      {lang === "ne"
                        ? selectedAlert.title_ne
                        : selectedAlert.title_en}
                    </h2>
                    <p className="mt-1 text-xs font-bold text-neutral-700">
                      {t("कानुनी आधार:", "Rule Reference:")}{" "}
                      <strong className="text-[#991B1B]">
                        {selectedAlert.law_citation}
                      </strong>
                    </p>
                  </div>

                  <div className="rounded-2xl border-2 border-[#B91C1C] bg-[#FEF2F2] px-4 py-2.5 text-right">
                    <p className="text-[11px] font-bold text-neutral-800">
                      {t("चिह्नित रकम", "Flagged Amount")}
                    </p>
                    <p className="text-lg font-extrabold text-[#991B1B]">
                      {formatNPR(selectedAlert.amount_paisa, lang)}
                    </p>
                  </div>
                </div>

                {/* Fraud Probability Bar + Collusion Link Count */}
                <div className="mt-5 grid gap-3 sm:grid-cols-2">
                  <div className="rounded-2xl border-2 border-[#1F3D61]/20 bg-[#F8FAFC] p-4">
                    <div className="flex items-center justify-between text-xs font-extrabold text-[#0C2641]">
                      <span>{t("जोखिम सम्भावना (IF + Graph)", "Anomaly Risk Probability")}</span>
                      <span className="text-[#991B1B]">
                        {localizeDigits(
                          selectedAlert.fraud_probability.toFixed(1),
                          lang
                        )}
                        %
                      </span>
                    </div>
                    <div className="mt-2 h-3 w-full overflow-hidden rounded-full border border-[#1F3D61]/40 bg-white">
                      <div
                        className={`h-full ${
                          selectedAlert.fraud_probability >= 75
                            ? "bg-[#991B1B]"
                            : "bg-[#C09840]"
                        }`}
                        style={{
                          width: `${Math.min(100, selectedAlert.fraud_probability)}%`,
                        }}
                      />
                    </div>
                  </div>

                  <div className="rounded-2xl border-2 border-[#C09840] bg-[#FDF8EC] p-4">
                    <p className="text-xs font-extrabold text-[#0C2641]">
                      {t("मिलेमतो ग्राफ जडान", "Collusion Graph Links")}
                    </p>
                    <p className="mt-1 text-xl font-extrabold text-[#0C2641]">
                      {localizeDigits(selectedAlert.collusion_links_count, lang)}{" "}
                      {t("सम्बन्धित खाता", "linked account(s)")}
                    </p>
                  </div>
                </div>

                <ul className="mt-5 space-y-2">
                  {(lang === "ne"
                    ? selectedAlert.factors_ne
                    : selectedAlert.factors_en
                  ).map((factor, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2.5 rounded-xl border border-[#1F3D61]/25 bg-[#F8FAFC] px-3.5 py-2.5 text-sm font-bold text-[#0C2641]"
                    >
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#991B1B]" />
                      <span>{factor}</span>
                    </li>
                  ))}
                </ul>

                <div className="mt-6 border-t-2 border-neutral-200 pt-5">
                  {selectedAlert.verdict ? (
                    <div
                      className={`rounded-2xl border-2 p-4 ${
                        selectedAlert.verdict.action === "APPROVE_CLEAN"
                          ? `${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`
                          : `${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="flex items-center gap-2 text-sm font-extrabold text-[#0C2641]">
                          <Lock className="h-4 w-4" />
                          {verdictLabel(selectedAlert.verdict.action)}
                        </p>
                        <span className="text-xs font-bold text-neutral-700">
                          {localizeDigits(selectedAlert.verdict.sealed_at, lang)}
                        </span>
                      </div>
                      <p className="mt-2 text-sm font-bold text-neutral-800">
                        {selectedAlert.verdict.note}
                      </p>
                      <p className="mt-2 break-all font-mono text-[11px] font-bold text-neutral-700">
                        SHA-256: {selectedAlert.verdict.sealed_hash}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <label className="block text-sm font-extrabold text-[#0C2641]">
                        {t("अडिटरको निर्णय टिप्पणी", "Auditor Note")}
                      </label>
                      <textarea
                        rows={2}
                        value={verdictNote}
                        onChange={(e) => setVerdictNote(e.target.value)}
                        placeholder={t(
                          "निर्णयको कारण सरल भाषामा लेख्नुहोस्...",
                          "Write a clear reason for this audit decision..."
                        )}
                        className="w-full rounded-xl border-2 border-[#1F3D61]/40 bg-white p-3 text-sm font-semibold text-[#0C2641]"
                      />
                      <div className="grid gap-2.5 sm:grid-cols-3">
                        <button
                          type="button"
                          disabled={sealingVerdict}
                          onClick={() => handleSealVerdict("FREEZE_ACCOUNT")}
                          className="rounded-xl border-2 border-[#0C2641] bg-[#991B1B] px-3 py-3 text-xs font-extrabold text-white hover:bg-[#7F1D1D] disabled:opacity-50"
                        >
                          ⚠ {t("खाता रोक्का", "Freeze Account")}
                        </button>
                        <button
                          type="button"
                          disabled={sealingVerdict}
                          onClick={() => handleSealVerdict("ESCALATE_NCRA")}
                          className="rounded-xl border-2 border-[#C09840] bg-[#FDF8EC] px-3 py-3 text-xs font-extrabold text-[#0C2641] hover:bg-[#F5E6C4] disabled:opacity-50"
                        >
                          ▲ {t("NCRA मा पठाउनुहोस्", "Escalate to NCRA")}
                        </button>
                        <button
                          type="button"
                          disabled={sealingVerdict}
                          onClick={() => handleSealVerdict("APPROVE_CLEAN")}
                          className="rounded-xl border-2 border-[#15803D] bg-[#ECFDF5] px-3 py-3 text-xs font-extrabold text-[#14532D] hover:bg-emerald-100 disabled:opacity-50"
                        >
                          ✓ {t("सफा प्रमाणित", "Mark Cleared")}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: EVERY MEMBER + EXPANDABLE TRANSACTIONS + PRINT MEMBER AUDIT */}
        {activeTab === "members" && (
          <section className="space-y-4 rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-extrabold text-[#0C2641]">
                  {t(
                    "सहकारीका सबै सदस्यहरूको लेखापरीक्षण सूची",
                    "Complete Member Audit Directory"
                  )}
                </h2>
                <p className="text-xs font-semibold text-neutral-700">
                  {t(
                    `कुल सदस्य बचत: ${formatNPR(totalMemberSavingsPaisa, lang)} • कुल ऋण: ${formatNPR(totalMemberDebtPaisa, lang)}`,
                    `Combined Member Savings: ${formatNPR(totalMemberSavingsPaisa, lang)} • Active Debt: ${formatNPR(totalMemberDebtPaisa, lang)}`
                  )}
                </p>
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#1F3D61]" />
                <input
                  type="text"
                  value={memberSearch}
                  onChange={(e) => setMemberSearch(e.target.value)}
                  placeholder={t("नाम, ID वा फोन खोज्नुहोस्...", "Search name, ID, phone...")}
                  className="rounded-xl border-2 border-[#1F3D61]/40 bg-[#F8FAFC] py-2 pr-3 pl-9 text-sm font-semibold text-[#0C2641]"
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b-2 border-[#1F3D61] bg-[#EEF3F9] text-xs font-extrabold text-[#0C2641] uppercase">
                  <tr>
                    <th className="px-3 py-2.5">{t("सदस्य", "Member")}</th>
                    <th className="px-3 py-2.5 text-right">{t("बचत", "Savings")}</th>
                    <th className="px-3 py-2.5 text-right">{t("ऋण", "Debt")}</th>
                    <th className="px-3 py-2.5 text-center">{t("कारोबार", "Tx")}</th>
                    <th className="px-3 py-2.5 text-center">{t("जडान", "Links")}</th>
                    <th className="px-3 py-2.5 text-center">{t("जोखिम %", "Risk %")}</th>
                    <th className="px-3 py-2.5 text-right">{t("कार्य", "Actions")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {filteredMembers.map((m) => {
                    const sc = auditModel.memberScores.get(m.member_id)!;
                    const isOpen = expandedMemberId === m.member_id;
                    const memberTxs = liveTxs.filter(
                      (tx) => tx.member_id.toUpperCase() === m.member_id.toUpperCase()
                    );
                    return (
                      <Fragment key={m.member_id}>
                        <tr className={isOpen ? "bg-[#FDF8EC]/60" : "hover:bg-[#F8FAFC]"}>
                          <td className="px-3 py-3">
                            <p className="font-extrabold text-[#0C2641]">
                              {lang === "ne" ? m.name_ne : m.name_en}
                            </p>
                            <p className="font-mono text-xs text-neutral-600">
                              {localizeDigits(m.member_id, lang)} •{" "}
                              {localizeDigits(m.phone, lang)} • {m.role}
                            </p>
                          </td>
                          <td className="px-3 py-3 text-right font-extrabold text-[#14532D]">
                            + {formatNPR(sc.live_savings_paisa, lang)}
                          </td>
                          <td
                            className={`px-3 py-3 text-right font-extrabold ${
                              sc.live_debt_paisa > 0
                                ? "text-[#991B1B]"
                                : "text-neutral-600"
                            }`}
                          >
                            {sc.live_debt_paisa > 0 ? "- " : ""}
                            {formatNPR(sc.live_debt_paisa, lang)}
                          </td>
                          <td className="px-3 py-3 text-center font-bold text-[#0C2641]">
                            {localizeDigits(sc.tx_count, lang)}
                          </td>
                          <td className="px-3 py-3 text-center font-bold text-[#0C2641]">
                            {localizeDigits(sc.collusion_degree, lang)}
                          </td>
                          <td className="px-3 py-3 text-center">
                            <span
                              className={`inline-block rounded-full border-2 px-2.5 py-0.5 text-xs font-extrabold ${tierBadgeClass(
                                sc.tier
                              )}`}
                            >
                              {localizeDigits(sc.fraud_probability.toFixed(1), lang)}%
                            </span>
                          </td>
                          <td className="px-3 py-3 text-right">
                            <div className="inline-flex gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedMemberId(isOpen ? null : m.member_id)
                                }
                                className="inline-flex items-center gap-1 rounded-lg border-2 border-[#1F3D61] bg-white px-2.5 py-1 text-xs font-extrabold text-[#0C2641]"
                              >
                                {isOpen ? (
                                  <ChevronUp className="h-3.5 w-3.5" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5" />
                                )}
                                {t("हेर्नुहोस्", "View")}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openPrintableMemberAuditReport(
                                    coop,
                                    m,
                                    sc,
                                    memberTxs,
                                    auditModel.txScores,
                                    reportLang
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded-lg border-2 border-[#C09840] bg-[#0C2641] px-2.5 py-1 text-xs font-extrabold text-white"
                              >
                                <Printer className="h-3.5 w-3.5 text-[#C09840]" />
                                {t("प्रिन्ट", "Print")}
                              </button>
                            </div>
                          </td>
                        </tr>

                        {isOpen && (
                          <tr className="bg-[#F8FAFC]">
                            <td colSpan={7} className="p-4">
                              <div className="space-y-3">
                                <div className="flex flex-wrap gap-2 text-xs font-bold">
                                  <span className="rounded-lg border border-[#1F3D61]/30 bg-white px-2.5 py-1">
                                    IF Score:{" "}
                                    {localizeDigits(sc.isolation_score, lang)}
                                  </span>
                                  <span className="rounded-lg border border-[#C09840] bg-[#FDF8EC] px-2.5 py-1">
                                    {t("जडान खाता:", "Linked:")}{" "}
                                    {sc.collusion_links.length > 0
                                      ? sc.collusion_links.join(", ")
                                      : "—"}
                                  </span>
                                  {sc.factors.map((f, i) => (
                                    <span
                                      key={i}
                                      className="rounded-lg border border-neutral-300 bg-white px-2.5 py-1"
                                    >
                                      {lang === "ne" ? f.label_ne : f.label_en}
                                    </span>
                                  ))}
                                </div>

                                {memberTxs.length === 0 ? (
                                  <p className="text-xs font-semibold text-neutral-600">
                                    {t(
                                      "यो सदस्यको कुनै कारोबार छैन।",
                                      "No transactions recorded for this member yet."
                                    )}
                                  </p>
                                ) : (
                                  <div className="overflow-x-auto rounded-xl border border-[#1F3D61]/25 bg-white">
                                    <table className="w-full text-left text-xs">
                                      <thead className="bg-[#EEF3F9] font-extrabold text-[#0C2641]">
                                        <tr>
                                          <th className="px-3 py-2">{t("रसिद / समय", "Tx / Time")}</th>
                                          <th className="px-3 py-2">{t("विवरण", "Purpose")}</th>
                                          <th className="px-3 py-2">{t("माध्यम", "Channel")}</th>
                                          <th className="px-3 py-2 text-right">{t("रकम", "Amount")}</th>
                                          <th className="px-3 py-2 text-center">{t("जोखिम %", "Risk %")}</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-neutral-200">
                                        {memberTxs.map((tx) => {
                                          const tsc = auditModel.txScores.get(tx.id);
                                          const isIn =
                                            tx.transaction_type === "DEPOSIT" ||
                                            tx.transaction_type === "LOAN_REPAYMENT";
                                          return (
                                            <tr key={tx.id}>
                                              <td className="px-3 py-2 font-mono font-bold">
                                                {localizeDigits(tx.id, lang)} •{" "}
                                                {localizeDigits(tx.timestamp, lang)}
                                              </td>
                                              <td className="px-3 py-2 font-bold">
                                                {tx.purpose}
                                              </td>
                                              <td className="px-3 py-2">
                                                {tx.payment_channel}
                                              </td>
                                              <td
                                                className={`px-3 py-2 text-right font-extrabold ${
                                                  isIn
                                                    ? "text-[#14532D]"
                                                    : "text-[#991B1B]"
                                                }`}
                                              >
                                                {isIn ? "+" : "-"}{" "}
                                                {formatNPR(tx.amount_paisa, lang)}
                                              </td>
                                              <td className="px-3 py-2 text-center font-extrabold">
                                                {tsc
                                                  ? `${localizeDigits(
                                                      tsc.fraud_probability.toFixed(1),
                                                      lang
                                                    )}%`
                                                  : "—"}
                                              </td>
                                            </tr>
                                          );
                                        })}
                                      </tbody>
                                    </table>
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* TAB 3: EVERY TRANSACTION IN THE COOPERATIVE */}
        {activeTab === "transactions" && (
          <section className="space-y-4 rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-extrabold text-[#0C2641]">
                {t(
                  "सबै कारोबारहरूको पूर्ण लेखापरीक्षण लग",
                  "Full Cooperative Transaction Audit Log"
                )}
              </h2>
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={txSearch}
                  onChange={(e) => setTxSearch(e.target.value)}
                  placeholder={t("रसिद, सदस्य वा Ref...", "Search tx, member, ref...")}
                  className="rounded-xl border-2 border-[#1F3D61]/40 bg-[#F8FAFC] px-3 py-2 text-sm font-semibold text-[#0C2641]"
                />
                <select
                  value={txRiskFilter}
                  onChange={(e) =>
                    setTxRiskFilter(e.target.value as "ALL" | RiskTier)
                  }
                  className="rounded-xl border-2 border-[#1F3D61]/40 bg-white px-3 py-2 text-sm font-bold text-[#0C2641]"
                >
                  <option value="ALL">{t("सबै स्तर", "All Risk Levels")}</option>
                  <option value="LOW">{t("सुरक्षित (Low)", "Low Risk")}</option>
                  <option value="MEDIUM">{t("समीक्षा (Medium)", "Watch")}</option>
                  <option value="HIGH">{t("उच्च (High)", "High Risk")}</option>
                  <option value="CRITICAL">{t("तत्काल जाँच (Critical)", "Urgent Check")}</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b-2 border-[#1F3D61] bg-[#EEF3F9] text-xs font-extrabold text-[#0C2641] uppercase">
                  <tr>
                    <th className="px-3 py-2.5">{t("रसिद / भौचर", "ID / Ref")}</th>
                    <th className="px-3 py-2.5">{t("सदस्य / विवरण", "Member / Purpose")}</th>
                    <th className="px-3 py-2.5">{t("माध्यम", "Channel")}</th>
                    <th className="px-3 py-2.5 text-right">{t("रकम", "Amount")}</th>
                    <th className="px-3 py-2.5 text-center">{t("जडान", "Links")}</th>
                    <th className="px-3 py-2.5 text-center">{t("जोखिम %", "Risk %")}</th>
                    <th className="px-3 py-2.5">{t("सरल कारण", "Audit Note")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {filteredTxs.map((tx) => {
                    const sc = auditModel.txScores.get(tx.id)!;
                    const isIn =
                      tx.transaction_type === "DEPOSIT" ||
                      tx.transaction_type === "LOAN_REPAYMENT";
                    return (
                      <tr key={tx.id} className="hover:bg-[#F8FAFC]">
                        <td className="px-3 py-3 font-mono text-xs font-bold text-[#0C2641]">
                          {localizeDigits(tx.id, lang)}
                          <span className="block text-[11px] text-neutral-600">
                            {localizeDigits(tx.reference_no, lang)} •{" "}
                            {localizeDigits(tx.timestamp, lang)}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <p className="font-extrabold text-[#0C2641]">
                            {tx.member_name} ({localizeDigits(tx.member_id, lang)})
                          </p>
                          <p className="text-xs font-semibold text-neutral-700">
                            {tx.purpose}
                          </p>
                        </td>
                        <td className="px-3 py-3 text-xs font-bold text-neutral-700">
                          {tx.payment_channel}
                        </td>
                        <td
                          className={`px-3 py-3 text-right font-extrabold whitespace-nowrap ${
                            isIn ? "text-[#14532D]" : "text-[#991B1B]"
                          }`}
                        >
                          {isIn ? "+" : "-"} {formatNPR(tx.amount_paisa, lang)}
                        </td>
                        <td className="px-3 py-3 text-center font-bold text-[#0C2641]">
                          {localizeDigits(sc.collusion_links, lang)}
                        </td>
                        <td className="px-3 py-3 text-center">
                          <span
                            className={`inline-block rounded-full border-2 px-2.5 py-0.5 text-xs font-extrabold ${tierBadgeClass(
                              sc.tier
                            )}`}
                          >
                            {localizeDigits(sc.fraud_probability.toFixed(1), lang)}%
                          </span>
                        </td>
                        <td className="px-3 py-3 text-xs font-semibold text-neutral-800">
                          {lang === "ne" ? sc.simple_note_ne : sc.simple_note_en}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* TAB 4: COLLUSION GRAPH + BENFORD DIGIT CHECK */}
        {activeTab === "graph" && (
          <div className="space-y-6">
            <CollusionGraph externalGraph={externalGraph} />

            <div className="grid gap-6 lg:grid-cols-2">
              <div className="rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs">
                <h3 className="mb-3 text-base font-extrabold text-[#0C2641]">
                  {t(
                    "लाइभ पत्ता लागेका जडान सम्बन्धहरू",
                    "Detected Connection Links (Live Ledger)"
                  )}
                </h3>
                {auditModel.collusionSignals.edges.length === 0 ? (
                  <p className="text-sm font-semibold text-neutral-700">
                    {t("कुनै जडान सम्बन्ध छैन।", "No guarantor links recorded yet.")}
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {auditModel.collusionSignals.edges.map((e, i) => (
                      <div
                        key={i}
                        className={`rounded-2xl border-2 p-3 text-xs font-bold ${
                          e.risk_pts >= 20
                            ? "border-[#B91C1C] bg-[#FEF2F2] text-[#991B1B]"
                            : "border-[#15803D] bg-[#ECFDF5] text-[#14532D]"
                        }`}
                      >
                        <p className="font-extrabold">
                          {localizeDigits(e.from_id, lang)} ↔{" "}
                          {localizeDigits(e.to_id, lang)} ({localizeDigits(e.tx_id, lang)})
                        </p>
                        <p className="mt-0.5 text-neutral-800">
                          {lang === "ne" ? e.risk_label_ne : e.risk_label_en}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs">
                <h3 className="text-base font-extrabold text-[#0C2641]">
                  {t(
                    "रकम पहिलो अङ्क जाँच (Benford's Law)",
                    "First-Digit Pattern Check (Benford's Law)"
                  )}
                </h3>
                <p className="mt-1 text-xs font-semibold text-neutral-700">
                  {auditModel.coopScore.benford_active
                    ? t(
                        `औसत फरक: ${localizeDigits(auditModel.coopScore.benford_mad_pct, lang)}%`,
                        `Mean deviation: ${auditModel.coopScore.benford_mad_pct}%`
                      )
                    : t(
                        "सही जाँचको लागि कम्तीमा १० वटा कारोबार आवश्यक छ।",
                        "Needs at least 10 transactions for a meaningful pattern check."
                      )}
                </p>
                <div className="mt-4 space-y-2">
                  {auditModel.coopScore.benford_stats.map((b) => (
                    <div key={b.digit} className="flex items-center gap-2 text-xs">
                      <span className="w-5 font-mono font-extrabold text-[#0C2641]">
                        {localizeDigits(b.digit, lang)}
                      </span>
                      <div className="h-3 flex-1 overflow-hidden rounded-full bg-neutral-200">
                        <div
                          className="h-full bg-[#1F3D61]"
                          style={{
                            width: `${Math.min(100, b.observed_pct * 2)}%`,
                          }}
                        />
                      </div>
                      <span className="w-24 text-right font-mono font-bold text-neutral-700">
                        {localizeDigits(b.observed_pct.toFixed(0), lang)}% (
                        {localizeDigits(b.expected_pct.toFixed(0), lang)}%)
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: LIVE DBA TAMPER SIMULATOR */}
        {activeTab === "tamper" && (
          <div className="space-y-6">
            <div
              className={`rounded-3xl border-2 p-6 shadow-xs ${
                tamperActive
                  ? `${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`
                  : `${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`
              }`}
            >
              <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
                <div className="flex items-start gap-3">
                  {tamperActive ? (
                    <ShieldAlert className="mt-0.5 h-8 w-8 shrink-0 text-[#991B1B]" />
                  ) : (
                    <ShieldCheck className="mt-0.5 h-8 w-8 shrink-0 text-[#14532D]" />
                  )}
                  <div>
                    <h2
                      className={`text-xl font-extrabold ${
                        tamperActive ? "text-[#991B1B]" : "text-[#14532D]"
                      }`}
                    >
                      {tamperActive
                        ? t(
                            "⚠ छेडछाड पत्ता लाग्यो — ह्यास-चेन भङ्ग भयो!",
                            "⚠ TAMPER DETECTED — HASH CHAIN BROKEN"
                          )
                        : t(
                            "✓ सम्पूर्ण लेजर सुरक्षित छ",
                            "✓ FULL LEDGER CHAIN VERIFIED"
                          )}
                    </h2>
                    <p className="mt-1 text-sm font-bold text-neutral-800">
                      {tamperActive
                        ? t(
                            "Seq #४१२ मा सिधै डाटाबेस परिवर्तन गरिएको भेटियो — यसपछिका सबै ब्लक अमान्य भए।",
                            "Direct DB edit pinpointed at Seq #412; later blocks failed verification."
                          )
                        : t(
                            "कसैले पछाडिको मितिमा रकम घटाउन खोजे कसरी तुरुन्त पत्ता लाग्छ भनी परीक्षण गर्नुहोस्।",
                            "Test how unauthorized back-dated DB edits are immediately caught."
                          )}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    disabled={tamperLoading || tamperActive}
                    onClick={handleSimulateDbaTamper}
                    className="flex items-center gap-2 rounded-xl border-2 border-[#0C2641] bg-[#991B1B] px-5 py-3 text-sm font-extrabold text-white hover:bg-[#7F1D1D] disabled:opacity-45"
                  >
                    <Terminal className="h-4 w-4" />
                    {t("⚠ नक्कली छेडछाड परीक्षण", "⚠ Simulate DBA Tamper")}
                  </button>
                  <button
                    type="button"
                    disabled={tamperLoading}
                    onClick={handleResetTamper}
                    className="flex items-center gap-2 rounded-xl border-2 border-[#0C2641] bg-white px-4 py-3 text-sm font-extrabold text-[#0C2641] hover:bg-[#EEF3F9]"
                  >
                    <RotateCcw className="h-4 w-4" />
                    {t("रिसेट", "Reset")}
                  </button>
                </div>
              </div>

              {sqlLog && (
                <div className="mt-4 rounded-2xl border-2 border-[#C09840] bg-[#0C2641] p-4 font-mono text-xs font-bold text-red-300">
                  {sqlLog}
                </div>
              )}
            </div>

            <div className="overflow-hidden rounded-3xl border-2 border-[#1F3D61]/30 bg-white shadow-xs">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b-2 border-[#1F3D61] bg-[#EEF3F9] text-xs font-extrabold text-[#0C2641] uppercase">
                    <tr>
                      <th className="px-4 py-3">Seq #</th>
                      <th className="px-4 py-3">{t("रसिद / सदस्य", "Tx / Member")}</th>
                      <th className="px-4 py-3">{t("सिल रकम", "Sealed")}</th>
                      <th className="px-4 py-3">{t("हालको DB", "Live DB")}</th>
                      <th className="px-4 py-3">SHA-256</th>
                      <th className="px-4 py-3">{t("स्थिति", "Status")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    {chainBlocks.map((b) => {
                      const isClean = b.status === "VERIFIED";
                      const isDirect = b.status === "TAMPERED";
                      return (
                        <tr
                          key={b.seq_no}
                          className={
                            isDirect
                              ? "bg-[#FEF2F2]"
                              : !isClean
                              ? "bg-[#FDF8EC]"
                              : "bg-white"
                          }
                        >
                          <td className="px-4 py-3 font-mono font-extrabold">
                            #{localizeDigits(b.seq_no, lang)}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs font-bold">
                            {localizeDigits(b.tx_id, lang)} ({localizeDigits(b.member_id, lang)})
                          </td>
                          <td className="px-4 py-3 font-extrabold text-[#14532D]">
                            {formatNPR(b.recorded_amount_paisa, lang)}
                          </td>
                          <td
                            className={`px-4 py-3 font-extrabold ${
                              isDirect ? "text-[#991B1B]" : "text-[#0C2641]"
                            }`}
                          >
                            {formatNPR(b.actual_db_amount_paisa, lang)}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px]">
                            <p>{b.stored_hash.slice(0, 14)}...</p>
                            <p className={isClean ? "text-[#14532D]" : "text-[#991B1B]"}>
                              {b.recomputed_hash.slice(0, 14)}...
                            </p>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full border-2 px-2.5 py-0.5 text-xs font-extrabold ${
                                isClean
                                  ? "border-[#15803D] bg-[#ECFDF5] text-[#14532D]"
                                  : isDirect
                                  ? "border-[#B91C1C] bg-[#991B1B] text-white"
                                  : "border-[#C09840] bg-[#FDF8EC] text-[#0C2641]"
                              }`}
                            >
                              {isClean ? (
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              ) : (
                                <AlertTriangle className="h-3.5 w-3.5" />
                              )}
                              {b.status}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
