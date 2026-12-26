"use client";

import { useEffect, useState } from "react";
import {
  Scale,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  Network,
  Database,
  RotateCcw,
  CheckCircle2,
  Gavel,
  Flame,
  Clock,
  Lock,
  Terminal,
  Activity,
} from "lucide-react";
import { apiFetch, AuthSession, formatNPR, getAuth } from "@/lib/api";
import {
  DEFAULT_COOP_SLUG,
  FINANCE_THEME,
  getVerifiedCoop,
} from "@/lib/coops";
import { useLanguage } from "@/lib/i18n";
import { sha256Hex } from "@/lib/webcrypto";
import CollusionGraph, {
  CollusionGraphPayload,
} from "@/components/CollusionGraph";

type AuditorTab = "alerts" | "graph" | "tamper";
type VerdictAction = "FREEZE_ACCOUNT" | "ESCALATE_NCRA" | "APPROVE_CLEAN";

interface AscAlert {
  id: string;
  tier: "IMMEDIATE" | "WEEKLY";
  title_en: string;
  title_ne: string;
  member_id: string;
  member_name: string;
  amount_paisa: number;
  z_score: number;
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
    title_en: "Insider Collusion Ring & Prohibited Board Guarantee",
    title_ne: "सञ्चालक मिलेमतो सञ्जाल र गैरकानुनी कर्जा जमानत",
    member_id: "M0002",
    member_name: "Narayan Shrestha → M0088 / M0091",
    amount_paisa: 117000000, // NPR 11,70,000.00
    z_score: 4.9,
    law_citation: "Cooperatives Act, 2017 — Sec. 46 & Sec. 122(e)",
    factors_en: [
      "Velocity Z-score +4.9σ: 2 linked loans approved within 48 hours",
      "Board Director M0002 linked to both borrowers via shared bank account",
      "Duplicate land parcel collateral detected across M0088 and M0091",
    ],
    factors_ne: [
      "गतिविधि Z-score +4.9σ: ४८ घण्टाभित्र २ सम्बन्धित कर्जा स्वीकृत",
      "सञ्चालक M0002 र दुवै ऋणीको बैंक खाता विवरण मेल खाएको",
      "M0088 र M0091 मा एउटै जग्गाको धितो दोहोर्याएर राखिएको",
    ],
    created_at: "Today, 10:05 NST",
  },
  {
    id: "ASC-2026-902",
    tier: "IMMEDIATE",
    title_en: "Off-Ledger Bank Statement Cash Leak (Nabil Bank Recon)",
    title_ne: "अभिलेख बाहिरको बैंक नगद चुहावट (नबिल बैंक मिलान)",
    member_id: "NABIL-9930",
    member_name: "Unlinked External A/C #4419",
    amount_paisa: 77000000, // NPR 7,70,000.00
    z_score: 4.6,
    law_citation: "NRB AML/CFT Directive & Sec. 73 Reconciliation Rule",
    factors_en: [
      "2 Nabil Bank debits (NPR 4.5L & NPR 3.2L) missing from internal ledger",
      "Outflow Z-score +4.6σ outside normal counter withdrawal hours",
    ],
    factors_ne: [
      "नबिल बैंकबाट झिकिएको रु. ४.५ लाख र रु. ३.२ लाख सहकारी लेजरमा नदेखिएको",
      "सामान्य कार्यालय समय बाहिरको भुक्तानी (Z-score +4.6σ)",
    ],
    created_at: "Today, 09:30 NST",
  },
  {
    id: "ASC-2026-887",
    tier: "WEEKLY",
    title_en: "Structured Cash Deposits Near NPR 5,00,000 Threshold",
    title_ne: "रु. ५,००,००० नगद सीमा नजिक विभाजित नगद जम्मा",
    member_id: "M0042",
    member_name: "Hari Bahadur Thapa",
    amount_paisa: 49500000, // NPR 4,95,000.00
    z_score: 2.9,
    law_citation: "NRB AML/CFT Smurfing / Structuring Watch",
    factors_en: [
      "3 consecutive cash deposits of NPR 4.90L–4.95L just below NPR 5L cap",
      "Weekly behavioral Z-score +2.9σ — requires source-of-funds KYC note",
    ],
    factors_ne: [
      "रु. ५ लाखको सीमाभन्दा ठीक तल लगातार ३ पटक नगद जम्मा (रु. ४.९०–४.९५ लाख)",
      "साप्ताहिक व्यवहार Z-score +2.9σ — आयस्रोत KYC स्पष्टीकरण आवश्यक",
    ],
    created_at: "2 days ago",
  },
];

async function buildHashChain(tamperSeqNo?: number): Promise<LedgerChainBlock[]> {
  const baseRows = [
    {
      seq_no: 411,
      batch_date: "2026-12-23",
      tx_id: "TX-2026-0838",
      member_id: "M0021",
      amount: 18000000,
    },
    {
      seq_no: 412,
      batch_date: "2026-12-24",
      tx_id: "TX-2026-0841",
      member_id: "M0014",
      amount: 10000000, // Sita Tamang NPR 1,00,000.00
    },
    {
      seq_no: 413,
      batch_date: "2026-12-25",
      tx_id: "TX-2026-0842",
      member_id: "M0031",
      amount: 35000000,
    },
    {
      seq_no: 414,
      batch_date: "2026-12-25",
      tx_id: "TX-2026-0845",
      member_id: "M0037",
      amount: 24000000,
    },
  ];

  // 1. Compute original sealed chain
  let prevSealed = "0000000000000000000000000000000000000000000000000000000000000000";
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

  // 2. Recompute live chain (with optional Rogue DBA SQL edit on `tamperSeqNo`)
  let prevLive = "0000000000000000000000000000000000000000000000000000000000000000";
  let brokenUpstream = false;
  const blocks: LedgerChainBlock[] = [];

  for (let i = 0; i < baseRows.length; i++) {
    const r = baseRows[i];
    const isDirectlyTampered = tamperSeqNo === r.seq_no;
    // Rogue DBA secretly slashes Sita's NPR 1,00,000 deposit down to NPR 10,000 directly in SQL
    const liveAmount = isDirectlyTampered ? 1000000 : r.amount;

    const recomputed = await sha256Hex(
      `${r.seq_no}|${r.batch_date}|${r.tx_id}|${r.member_id}|${liveAmount}|${prevLive}`
    );

    const status: LedgerChainBlock["status"] = isDirectlyTampered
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

export default function AuditorWorkbenchPage() {
  const { lang, t } = useLanguage();
  const [session, setSession] = useState<AuthSession | null>(null);
  const [activeTab, setActiveTab] = useState<AuditorTab>("alerts");

  // Alerts & Verdict State
  const [alerts, setAlerts] = useState<AscAlert[]>(INITIAL_ALERTS);
  const [selectedAlertId, setSelectedAlertId] = useState<string>("ASC-2026-901");
  const [verdictNote, setVerdictNote] = useState("");
  const [sealingVerdict, setSealingVerdict] = useState(false);

  // External Collusion Graph (if backend API responds)
  const [externalGraph, setExternalGraph] =
    useState<CollusionGraphPayload | null>(null);

  // Live DBA Tamper Simulator State
  const [chainBlocks, setChainBlocks] = useState<LedgerChainBlock[]>([]);
  const [tamperActive, setTamperActive] = useState(false);
  const [tamperLoading, setTamperLoading] = useState(false);
  const [sqlLog, setSqlLog] = useState<string | null>(null);

  useEffect(() => {
    setSession(getAuth());

    // Build initial verified cryptographic hash chain locally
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
            z_score: Number((score <= 1 ? score * 5 : score / 20).toFixed(1)),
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
      if (res.ok && res.data) {
        setExternalGraph(res.data);
      }
    });

    apiFetch<{ status?: string; broken_seq_no?: number }>("/audit/verify").then(
      (res) => {
        if (res.ok && res.data?.status === "TAMPERED") {
          setTamperActive(true);
          buildHashChain(res.data.broken_seq_no || 412).then(setChainBlocks);
        }
      }
    );
  }, []);

  const coop =
    getVerifiedCoop(session?.coop_slug) || getVerifiedCoop(DEFAULT_COOP_SLUG)!;

  const immediateAlerts = alerts.filter((a) => a.tier === "IMMEDIATE");
  const weeklyAlerts = alerts.filter((a) => a.tier === "WEEKLY");
  const selectedAlert =
    alerts.find((a) => a.id === selectedAlertId) || alerts[0];
  const openCount = alerts.filter((a) => !a.verdict).length;
  const sealedCount = alerts.filter((a) => Boolean(a.verdict)).length;

  const handleSealVerdict = async (action: VerdictAction) => {
    if (!selectedAlert) return;
    setSealingVerdict(true);

    const noteText =
      verdictNote.trim() ||
      (action === "FREEZE_ACCOUNT"
        ? "Account frozen pending ASC forensic hearing."
        : action === "ESCALATE_NCRA"
        ? "Escalated to NCRA & Department of Cooperatives with hash proof."
        : "Reviewed supporting KYC documents; cleared by ASC.");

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
          rationale: noteText.length >= 10 ? noteText : `${noteText} (ASC signed)`,
        }),
      }
    );

    const timestamp =
      new Date().toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
      }) + " NST";

    const sealedHash =
      apiRes.data?.sealed_hash ||
      (await sha256Hex(
        `${selectedAlert.id}|${action}|${noteText}|${timestamp}`
      ));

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

    const brokenChain = await buildHashChain(412);
    setChainBlocks(brokenChain);
    setTamperActive(true);
    setSqlLog(
      "UPDATE ledger_entries SET amount_paisa = 1000000 WHERE seq_no = 412; -- Altered Sita Tamang's NPR 1,00,000.00 → NPR 10,000.00 directly in DB!"
    );
    setTamperLoading(false);
  };

  const handleResetTamper = async () => {
    setTamperLoading(true);
    await apiFetch("/demo/reset", { method: "POST" });

    const cleanChain = await buildHashChain();
    setChainBlocks(cleanChain);
    setTamperActive(false);
    setSqlLog(null);
    setTamperLoading(false);
  };

  const verdictLabel = (action: VerdictAction) => {
    if (action === "FREEZE_ACCOUNT") {
      return t("⚠ खाता रोक्का (FREEZE)", "⚠ ACCOUNT FROZEN");
    }
    if (action === "ESCALATE_NCRA") {
      return t("⚠ NCRA मा पठाइयो", "⚠ ESCALATED TO NCRA");
    }
    return t("✓ स्वच्छ प्रमाणित", "✓ CLEARED / APPROVED");
  };

  return (
    <div className="min-h-screen bg-[#F5F5F0] px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-6xl space-y-6">
        {/* TOP HEADER BANNER */}
        <section className="flex flex-col justify-between gap-4 rounded-3xl border-2 border-neutral-300 bg-white p-6 shadow-xs md:flex-row md:items-center">
          <div>
            <p className="text-xs font-extrabold tracking-wide text-[#991B1B] uppercase">
              {lang === "ne" ? coop.name_ne : coop.name_en} • ASC AUDITOR
            </p>
            <h1 className="mt-1 text-2xl font-extrabold text-[#111111]">
              {t(
                "लेखा सुपरीवेक्षण समिति कार्यकक्ष (ASC Workbench)",
                "Audit & Supervision Committee (ASC) Workbench"
              )}
            </h1>
            <p className="mt-0.5 text-sm font-semibold text-neutral-700">
              {t(
                "Z-Score जोखिम मूल्याङ्कन, मिलेमतो सञ्जाल ग्राफ र लाइभ DBA छेडछाड जाँच",
                "Z-Score Anomaly Queue, Interactive Insider Collusion Graph & Live DBA Tamper Detection"
              )}
            </p>
          </div>

          {/* LIVE INTEGRITY STATUS BADGE */}
          <button
            type="button"
            onClick={() => setActiveTab("tamper")}
            className={`flex items-center gap-2.5 rounded-2xl border-2 px-4 py-3 text-left transition ${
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
                  ? t("⚠ लेजर छेडछाड पत्ता लाग्यो!", "⚠ LEDGER TAMPERED!")
                  : t("✓ लेजर ह्यास-चेन सुरक्षित", "✓ LEDGER CHAIN INTACT")}
              </p>
              <p className="text-[11px] font-bold text-neutral-800">
                {tamperActive
                  ? t("Seq #412 (2026-12-24) भङ्ग भयो", "Broken at Seq #412 (2026-12-24)")
                  : t("सबै ब्लक SHA-256 प्रमाणित", "All blocks SHA-256 verified")}
              </p>
            </div>
          </button>
        </section>

        {/* 4 SUMMARY KPI CARDS */}
        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div
            className={`rounded-2xl border-2 p-4 ${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`}
          >
            <div className="flex items-center justify-between text-xs font-extrabold text-[#111111]">
              <span>{t("तत्काल कारबाही (Immediate)", "Immediate Escalations")}</span>
              <Flame className="h-4 w-4 text-[#991B1B]" />
            </div>
            <p className="mt-2 text-2xl font-extrabold text-[#991B1B]">
              ⚠ {immediateAlerts.length}
            </p>
            <p className="mt-1 text-xs font-bold text-neutral-800">
              {t("Z-Score > 4.0σ उच्च जोखिम", "High-risk Z-score > 4.0σ")}
            </p>
          </div>

          <div
            className={`rounded-2xl border-2 p-4 ${FINANCE_THEME.warningBg} ${FINANCE_THEME.warningBorder}`}
          >
            <div className="flex items-center justify-between text-xs font-extrabold text-[#111111]">
              <span>{t("साप्ताहिक समीक्षा (Weekly)", "Weekly Review Queue")}</span>
              <Clock className="h-4 w-4 text-[#78350F]" />
            </div>
            <p className="mt-2 text-2xl font-extrabold text-[#78350F]">
              ▲ {weeklyAlerts.length}
            </p>
            <p className="mt-1 text-xs font-bold text-neutral-800">
              {t("विभाजित नगद र KYC निगरानी", "Structuring & KYC watch")}
            </p>
          </div>

          <div className="rounded-2xl border-2 border-neutral-300 bg-white p-4">
            <div className="flex items-center justify-between text-xs font-extrabold text-[#111111]">
              <span>{t("फैसला बाँकी / सिल भएको", "Open / Sealed Verdicts")}</span>
              <Gavel className="h-4 w-4 text-[#111111]" />
            </div>
            <p className="mt-2 text-2xl font-extrabold text-[#111111]">
              {openCount}{" "}
              <span className="text-sm font-bold text-[#14532D]">
                / ✓ {sealedCount} {t("सिल", "Sealed")}
              </span>
            </p>
            <p className="mt-1 text-xs font-bold text-neutral-700">
              {t("अपरिवर्तनीय लेखा निर्णय लग", "Immutable ASC audit trail")}
            </p>
          </div>

          <div
            className={`rounded-2xl border-2 p-4 ${
              tamperActive
                ? `${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`
                : `${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`
            }`}
          >
            <div className="flex items-center justify-between text-xs font-extrabold text-[#111111]">
              <span>{t("मर्कल / ह्यास चेन स्थिति", "Hash-Chain Integrity")}</span>
              <Database
                className={`h-4 w-4 ${
                  tamperActive ? "text-[#991B1B]" : "text-[#14532D]"
                }`}
              />
            </div>
            <p
              className={`mt-2 text-xl font-extrabold ${
                tamperActive ? "text-[#991B1B]" : "text-[#14532D]"
              }`}
            >
              {tamperActive ? "⚠ TAMPERED" : "✓ 100% VERIFIED"}
            </p>
            <p className="mt-1 text-xs font-bold text-neutral-800">
              {chainBlocks.length} {t("ब्लकहरू जाँच गरियो", "ledger blocks audited")}
            </p>
          </div>
        </section>

        {/* TAB NAVIGATION */}
        <div className="flex flex-wrap gap-2 border-b-2 border-neutral-300 pb-2">
          {[
            {
              key: "alerts",
              label: t("जोखिम अलर्ट र फैसला (Z-Score)", "Alert Queue & Verdicts"),
              icon: Scale,
            },
            {
              key: "graph",
              label: t("मिलेमतो सञ्जाल ग्राफ", "Collusion Graph (React Flow)"),
              icon: Network,
            },
            {
              key: "tamper",
              label: t(
                "लाइभ DBA छेडछाड सिमुलेटर",
                "Live DBA Tamper Simulator"
              ),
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
                    ? "border-[#111111] bg-[#111111] text-white"
                    : "border-neutral-300 bg-white text-[#111111] hover:border-[#111111]"
                }`}
              >
                <Icon className="h-4 w-4" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* ============================================================
            TAB 1: ALERT TRIAGE QUEUE & VERDICT SEALING
            ============================================================ */}
        {activeTab === "alerts" && (
          <div className="grid gap-6 lg:grid-cols-12">
            {/* LEFT: IMMEDIATE + WEEKLY LIST */}
            <div className="space-y-4 lg:col-span-5">
              <div className="space-y-2.5">
                <h2 className="flex items-center gap-1.5 text-xs font-extrabold tracking-wide text-[#991B1B] uppercase">
                  <Flame className="h-4 w-4" />
                  {t(
                    "तत्काल लेखा अलर्टहरू (Immediate)",
                    "Immediate Critical Escalations"
                  )}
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
                          ? "border-[#111111] bg-white shadow-sm ring-2 ring-[#111111]/15"
                          : "border-[#B91C1C]/60 bg-[#FEF2F2]/70 hover:border-[#991B1B] hover:bg-white"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-extrabold text-[#991B1B]">
                          ⚠ {item.id} • Z +{item.z_score}σ
                        </span>
                        {item.verdict ? (
                          <span className="rounded-full border border-[#15803D] bg-[#ECFDF5] px-2 py-0.5 text-[10px] font-extrabold text-[#14532D]">
                            ✓ {t("सिल भयो", "SEALED")}
                          </span>
                        ) : (
                          <span className="rounded-full border border-[#B91C1C] bg-white px-2 py-0.5 text-[10px] font-extrabold text-[#991B1B]">
                            {t("बाँकी", "OPEN")}
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 text-sm font-extrabold text-[#111111]">
                        {lang === "ne" ? item.title_ne : item.title_en}
                      </p>
                      <div className="mt-2 flex items-center justify-between text-xs font-bold text-neutral-700">
                        <span>{item.member_name}</span>
                        <span className="text-[#991B1B]">
                          - {formatNPR(item.amount_paisa)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="space-y-2.5 pt-2">
                <h2 className="flex items-center gap-1.5 text-xs font-extrabold tracking-wide text-[#78350F] uppercase">
                  <Clock className="h-4 w-4" />
                  {t(
                    "साप्ताहिक निगरानी सूची (Weekly)",
                    "Weekly Review Queue"
                  )}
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
                          ? "border-[#111111] bg-white shadow-sm ring-2 ring-[#111111]/15"
                          : "border-[#B45309]/60 bg-[#FFFBEB]/80 hover:border-[#B45309] hover:bg-white"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-extrabold text-[#78350F]">
                          ▲ {item.id} • Z +{item.z_score}σ
                        </span>
                        {item.verdict ? (
                          <span className="rounded-full border border-[#15803D] bg-[#ECFDF5] px-2 py-0.5 text-[10px] font-extrabold text-[#14532D]">
                            ✓ {t("सिल भयो", "SEALED")}
                          </span>
                        ) : (
                          <span className="rounded-full border border-[#B45309] bg-white px-2 py-0.5 text-[10px] font-extrabold text-[#78350F]">
                            {t("समीक्षा", "REVIEW")}
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 text-sm font-extrabold text-[#111111]">
                        {lang === "ne" ? item.title_ne : item.title_en}
                      </p>
                      <div className="mt-2 flex items-center justify-between text-xs font-bold text-neutral-700">
                        <span>{item.member_name}</span>
                        <span>{formatNPR(item.amount_paisa)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* RIGHT: SELECTED ALERT FORENSIC DETAIL & VERDICT FORM */}
            {selectedAlert && (
              <div className="rounded-3xl border-2 border-neutral-300 bg-white p-6 shadow-xs lg:col-span-7">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-neutral-200 pb-4">
                  <div>
                    <span
                      className={`inline-block rounded-full border-2 px-3 py-0.5 font-mono text-xs font-extrabold ${
                        selectedAlert.tier === "IMMEDIATE"
                          ? `${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder} ${FINANCE_THEME.debtText}`
                          : `${FINANCE_THEME.warningBg} ${FINANCE_THEME.warningBorder} ${FINANCE_THEME.warningText}`
                      }`}
                    >
                      {selectedAlert.tier === "IMMEDIATE" ? "⚠ " : "▲ "}
                      {selectedAlert.id} • {selectedAlert.created_at}
                    </span>
                    <h2 className="mt-2 text-xl font-extrabold text-[#111111]">
                      {lang === "ne"
                        ? selectedAlert.title_ne
                        : selectedAlert.title_en}
                    </h2>
                    <p className="mt-1 text-xs font-bold text-neutral-700">
                      {t("कानुनी आधार:", "Statutory Reference:")}{" "}
                      <strong className="text-[#991B1B]">
                        {selectedAlert.law_citation}
                      </strong>
                    </p>
                  </div>

                  <div className="rounded-2xl border-2 border-[#B91C1C] bg-[#FEF2F2] px-4 py-2.5 text-right">
                    <p className="text-[11px] font-bold text-neutral-800">
                      {t("जोखिम रकम", "Flagged Amount")}
                    </p>
                    <p className="text-lg font-extrabold text-[#991B1B]">
                      {formatNPR(selectedAlert.amount_paisa)}
                    </p>
                  </div>
                </div>

                {/* Z-Score Meter */}
                <div className="mt-5 rounded-2xl border-2 border-neutral-200 bg-[#FAFAF8] p-4">
                  <div className="flex items-center justify-between text-sm font-extrabold text-[#111111]">
                    <span className="flex items-center gap-1.5">
                      <Activity className="h-4 w-4 text-[#991B1B]" />
                      {t(
                        "सांख्यिकीय विसंगति स्कोर (Z-Score)",
                        "Statistical Deviation Score (Z-Score)"
                      )}
                    </span>
                    <span className="text-[#991B1B]">
                      +{selectedAlert.z_score.toFixed(1)}σ (
                      {selectedAlert.z_score >= 4
                        ? t("अति उच्च", "Critical")
                        : t("मध्यम", "Elevated")}
                      )
                    </span>
                  </div>
                  <div className="mt-2 h-3 w-full overflow-hidden rounded-full border border-neutral-400 bg-white">
                    <div
                      className={`h-full ${
                        selectedAlert.z_score >= 4
                          ? "bg-[#991B1B]"
                          : "bg-[#B45309]"
                      }`}
                      style={{
                        width: `${Math.min(100, (selectedAlert.z_score / 5.5) * 100)}%`,
                      }}
                    />
                  </div>
                </div>

                {/* Forensic Factor Bullets */}
                <div className="mt-5">
                  <p className="mb-2.5 text-xs font-extrabold tracking-wide text-[#111111] uppercase">
                    {t(
                      "अलर्ट उत्पन्न हुनुका प्रमाणित कारणहरू",
                      "Deterministic Risk Factors Detected"
                    )}
                  </p>
                  <ul className="space-y-2">
                    {(lang === "ne"
                      ? selectedAlert.factors_ne
                      : selectedAlert.factors_en
                    ).map((factor, idx) => (
                      <li
                        key={idx}
                        className="flex items-start gap-2.5 rounded-xl border border-neutral-300 bg-[#FAFAF8] px-3.5 py-2.5 text-sm font-bold text-[#111111]"
                      >
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#991B1B]" />
                        <span>{factor}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Verdict Section */}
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
                        <p className="flex items-center gap-2 text-sm font-extrabold text-[#111111]">
                          <Lock className="h-4 w-4" />
                          {verdictLabel(selectedAlert.verdict.action)}
                        </p>
                        <span className="text-xs font-bold text-neutral-700">
                          {selectedAlert.verdict.sealed_at}
                        </span>
                      </div>
                      <p className="mt-2 text-sm font-bold text-neutral-800">
                        {selectedAlert.verdict.note}
                      </p>
                      <p className="mt-2 break-all font-mono text-[11px] font-bold text-neutral-700">
                        SHA-256 Verdict Seal: {selectedAlert.verdict.sealed_hash}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <label className="block text-sm font-extrabold text-[#111111]">
                        {t(
                          "ASC लेखा सुपरीवेक्षण निर्णय टिप्पणी",
                          "ASC Auditor Forensic Note"
                        )}
                      </label>
                      <textarea
                        rows={2}
                        value={verdictNote}
                        onChange={(e) => setVerdictNote(e.target.value)}
                        placeholder={t(
                          "फैसलाको कारण यहाँ लेख्नुहोस् (अपरिवर्तनीय रूपमा SHA-256 सिल हुनेछ)...",
                          "Enter verdict justification (cryptographically sealed to audit log)..."
                        )}
                        className="w-full rounded-xl border-2 border-neutral-400 bg-white p-3 text-sm font-semibold text-[#111111]"
                      />

                      <div className="grid gap-2.5 sm:grid-cols-3">
                        <button
                          type="button"
                          disabled={sealingVerdict}
                          onClick={() => handleSealVerdict("FREEZE_ACCOUNT")}
                          className="rounded-xl border-2 border-[#111111] bg-[#991B1B] px-3 py-3 text-xs font-extrabold text-white transition hover:bg-[#7F1D1D] disabled:opacity-50"
                        >
                          ⚠ {t("खाता रोक्का गर्नुहोस्", "Freeze Account")}
                        </button>

                        <button
                          type="button"
                          disabled={sealingVerdict}
                          onClick={() => handleSealVerdict("ESCALATE_NCRA")}
                          className="rounded-xl border-2 border-[#B45309] bg-[#FFFBEB] px-3 py-3 text-xs font-extrabold text-[#78350F] transition hover:bg-amber-100 disabled:opacity-50"
                        >
                          ▲ {t("NCRA मा पठाउनुहोस्", "Escalate to NCRA")}
                        </button>

                        <button
                          type="button"
                          disabled={sealingVerdict}
                          onClick={() => handleSealVerdict("APPROVE_CLEAN")}
                          className="rounded-xl border-2 border-[#15803D] bg-[#ECFDF5] px-3 py-3 text-xs font-extrabold text-[#14532D] transition hover:bg-emerald-100 disabled:opacity-50"
                        >
                          ✓ {t("स्वच्छ भनी स्वीकृत", "Mark Cleared")}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ============================================================
            TAB 2: INTERACTIVE REACT FLOW COLLUSION GRAPH
            ============================================================ */}
        {activeTab === "graph" && (
          <CollusionGraph externalGraph={externalGraph} />
        )}

        {/* ============================================================
            TAB 3: LIVE ROGUE DBA TAMPER SIMULATOR
            ============================================================ */}
        {activeTab === "tamper" && (
          <div className="space-y-6">
            {/* CONTROL PANEL */}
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
                            "⚠ TAMPER DETECTED — CRYPTOGRAPHIC HASH CHAIN BROKEN!"
                          )
                        : t(
                            "✓ सम्पूर्ण लेजर सुरक्षित र प्रमाणित छ (VERIFIED)",
                            "✓ FULL LEDGER INTEGRITY VERIFIED (ZERO TAMPERING)"
                          )}
                    </h2>
                    <p className="mt-1 text-sm font-bold text-neutral-800">
                      {tamperActive
                        ? t(
                            "Seq #412 (2026-12-24) मा सिधै डाटाबेस परिवर्तन गरिएको भेटियो — यसपछिका सबै ब्लक (Seq #413, #414) स्वतः अमान्य भए।",
                            "Direct database alteration pinpointed at Seq #412 (2026-12-24). Every subsequent block (Seq #413, #414) immediately failed chain verification."
                          )
                        : t(
                            "कुनै भ्रष्ट डाटाबेस एडमिन (DBA) ले पछाडिको मितिमा रकम घटाउन खोजे कसरी तुरुन्त समातिन्छ भन्ने प्रत्यक्ष परीक्षण गर्नुहोस्।",
                            "Test how SahakariShield instantly catches a rogue DBA trying to silently alter historical balances directly in PostgreSQL."
                          )}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    disabled={tamperLoading || tamperActive}
                    onClick={handleSimulateDbaTamper}
                    className="flex items-center gap-2 rounded-xl border-2 border-[#111111] bg-[#991B1B] px-5 py-3 text-sm font-extrabold text-white transition hover:bg-[#7F1D1D] disabled:opacity-45"
                  >
                    <Terminal className="h-4 w-4" />
                    {t(
                      "⚠ नक्कली DBA छेडछाड सिमुलेट गर्नुहोस्",
                      "⚠ Simulate Rogue DBA Tamper"
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={tamperLoading}
                    onClick={handleResetTamper}
                    className="flex items-center gap-2 rounded-xl border-2 border-[#111111] bg-white px-4 py-3 text-sm font-extrabold text-[#111111] transition hover:bg-neutral-100 disabled:opacity-50"
                  >
                    <RotateCcw className="h-4 w-4" />
                    {t("१-क्लिक रिसेट", "1-Click Reset Demo")}
                  </button>
                </div>
              </div>

              {sqlLog && (
                <div className="mt-4 rounded-2xl border-2 border-[#111111] bg-[#111111] p-4 font-mono text-xs font-bold text-red-300">
                  <p className="text-[10px] tracking-wider text-neutral-400 uppercase">
                    Simulated Rogue SQL Attack Executed:
                  </p>
                  <p className="mt-1 break-all">{sqlLog}</p>
                </div>
              )}
            </div>

            {/* HASH-CHAINED LEDGER BLOCK INSPECTOR TABLE */}
            <div className="overflow-hidden rounded-3xl border-2 border-neutral-300 bg-white shadow-xs">
              <div className="border-b-2 border-neutral-200 bg-[#FAFAF8] px-5 py-4">
                <h3 className="text-base font-extrabold text-[#111111]">
                  {t(
                    "अपरिवर्तनीय ह्यास-चेन लेजर ब्लक जाँच (SHA-256)",
                    "Append-Only SHA-256 Hash-Chain Verification Log"
                  )}
                </h3>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b-2 border-neutral-300 bg-[#FAFAF8] text-xs font-extrabold text-[#111111] uppercase">
                    <tr>
                      <th className="px-4 py-3">Seq #</th>
                      <th className="px-4 py-3">{t("मिति / सदस्य", "Date / Member")}</th>
                      <th className="px-4 py-3">{t("सिल रकम", "Sealed Amount")}</th>
                      <th className="px-4 py-3">{t("हालको DB रकम", "Live DB Amount")}</th>
                      <th className="px-4 py-3">Stored vs Recomputed SHA-256</th>
                      <th className="px-4 py-3">{t("स्थिति", "Status")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y-2 divide-neutral-200">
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
                              ? "bg-[#FFFBEB]"
                              : "bg-white"
                          }
                        >
                          <td className="px-4 py-3.5 font-mono text-sm font-extrabold text-[#111111]">
                            #{b.seq_no}
                          </td>
                          <td className="px-4 py-3.5">
                            <p className="font-mono text-xs font-extrabold text-[#111111]">
                              {b.tx_id} ({b.member_id})
                            </p>
                            <p className="text-xs font-semibold text-neutral-700">
                              {b.batch_date}
                            </p>
                          </td>
                          <td className="px-4 py-3.5 font-extrabold text-[#14532D]">
                            {formatNPR(b.recorded_amount_paisa)}
                          </td>
                          <td
                            className={`px-4 py-3.5 font-extrabold ${
                              isDirect ? "text-[#991B1B]" : "text-[#111111]"
                            }`}
                          >
                            {isDirect ? "⚠ " : ""}
                            {formatNPR(b.actual_db_amount_paisa)}
                          </td>
                          <td className="px-4 py-3.5 font-mono text-[11px]">
                            <p className="font-bold text-neutral-700">
                              Anchored: {b.stored_hash.slice(0, 18)}...
                            </p>
                            <p
                              className={`mt-0.5 font-extrabold ${
                                isClean ? "text-[#14532D]" : "text-[#991B1B]"
                              }`}
                            >
                              Live Calc: {b.recomputed_hash.slice(0, 18)}...
                            </p>
                          </td>
                          <td className="px-4 py-3.5">
                            {isClean ? (
                              <span className="inline-flex items-center gap-1 rounded-full border-2 border-[#15803D] bg-[#ECFDF5] px-2.5 py-1 text-xs font-extrabold text-[#14532D]">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                VERIFIED
                              </span>
                            ) : isDirect ? (
                              <span className="inline-flex items-center gap-1 rounded-full border-2 border-[#B91C1C] bg-[#991B1B] px-2.5 py-1 text-xs font-extrabold text-white">
                                <ShieldAlert className="h-3.5 w-3.5" />
                                TAMPERED
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full border-2 border-[#B45309] bg-[#FFFBEB] px-2.5 py-1 text-xs font-extrabold text-[#78350F]">
                                <AlertTriangle className="h-3.5 w-3.5" />
                                CHAIN BROKEN
                              </span>
                            )}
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
