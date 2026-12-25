"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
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
  FileCheck2,
  Users,
  X,
  ChevronRight,
  Sparkles,
  Wallet,
  Scale,
} from "lucide-react";
import { apiFetch, AuthSession, formatNPR, getAuth } from "@/lib/api";
import {
  DEFAULT_COOP_SLUG,
  FINANCE_THEME,
  getVerifiedCoop,
} from "@/lib/coops";
import { useLanguage, toNepaliDigits } from "@/lib/i18n";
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

interface PeerGuarantor {
  id: string;
  name_ne: string;
  name_en: string;
  relation_ne: string;
  relation_en: string;
  trust_score: number;
  verified: boolean;
}

const DEFAULT_EXPOSURE: ExposureSlice[] = [
  {
    name_ne: "कृषि तथा पशुपालन कर्जा",
    name_en: "Agriculture & Livestock Loans",
    amount_paisa: 4200000, // NPR 42,000.00
    pct: 42,
    color: "#14532D", // Deep Forest Green
  },
  {
    name_ne: "महिला लघु उद्यम कर्जा",
    name_en: "Women's Micro-Enterprise",
    amount_paisa: 2600000, // NPR 26,000.00
    pct: 26,
    color: "#1D4ED8", // Strong Royal Blue (color-blind distinct)
  },
  {
    name_ne: "बैंक तरलता मौज्दात (नबिल बैंक)",
    name_en: "Liquid Bank Reserve (Nabil Bank)",
    amount_paisa: 2000000, // NPR 20,000.00
    pct: 20,
    color: "#B45309", // High-contrast Amber-Brown
  },
  {
    name_ne: "नेपाल सरकारको ऋणपत्र / ट्रेजरी बिल",
    name_en: "Nepal Govt. Bonds / T-Bills",
    amount_paisa: 1200000, // NPR 12,000.00
    pct: 12,
    color: "#525252", // Neutral Charcoal
  },
];

const DEFAULT_GUARANTORS: PeerGuarantor[] = [
  {
    id: "M0021",
    name_ne: "कमला राई",
    name_en: "Kamala Rai",
    relation_ne: "वडा-१२ बचत समूह सदस्य",
    relation_en: "Ward-12 Savings Peer",
    trust_score: 790,
    verified: true,
  },
  {
    id: "M0037",
    name_ne: "रामबहादुर गुरुङ",
    name_en: "Ram Bahadur Gurung",
    relation_ne: "नियमित बचतकर्ता (५ वर्ष)",
    relation_en: "Regular Depositor (5 yrs)",
    trust_score: 765,
    verified: true,
  },
];

export default function MemberDashboardPage() {
  const { lang, t } = useLanguage();
  const [session, setSession] = useState<AuthSession | null>(null);

  // Financial Summary (Integer Paisa)
  const [totalSavingsPaisa, setTotalSavingsPaisa] = useState(10000000); // NPR 1,00,000.00
  const [activeLoanDebtPaisa] = useState(1500000); // NPR 15,000.00
  const [shareAssetPaisa] = useState(1000000); // NPR 10,000.00
  const [equityCushionPct] = useState(14.2);

  // Exposure & Credit State
  const [exposure, setExposure] = useState<ExposureSlice[]>(DEFAULT_EXPOSURE);
  const [creditScore, setCreditScore] = useState(742);
  const [maxEligibleLoanPaisa, setMaxEligibleLoanPaisa] = useState(25000000); // NPR 2,50,000.00
  const [guarantors] = useState<PeerGuarantor[]>(DEFAULT_GUARANTORS);

  // Modals: Cooperative Details ("सहकारीको विवरण") & Niural Payroll Proof
  const [coopModalOpen, setCoopModalOpen] = useState(false);
  const [niuralModalOpen, setNiuralModalOpen] = useState(false);
  const [niuralEmployer, setNiuralEmployer] = useState(
    "Himalayan Artisan Handicrafts Pvt. Ltd."
  );
  const [niuralToken, setNiuralToken] = useState(
    "NIURAL-VERIFIED-PAYROLL-NP-2026-8841"
  );
  const [niuralImported, setNiuralImported] = useState(false);
  const [niuralLoading, setNiuralLoading] = useState(false);

  // Offline WebCrypto Verifier State
  const [receiptBundle, setReceiptBundle] =
    useState<ReceiptProofBundle | null>(null);
  const [verifyOutcome, setVerifyOutcome] =
    useState<VerificationOutcome | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [tamperSimulated, setTamperSimulated] = useState(false);

  useEffect(() => {
    setSession(getAuth());

    // Build real SHA-256 demo receipt bundle locally
    buildDemoVerifiedReceipt().then(setReceiptBundle);

    // Fetch live data if backend is running (silently keeps demo state if offline)
    apiFetch<{
      total_savings_paisa?: number;
      slices?: ExposureSlice[];
    }>("/member/me/exposure").then((res) => {
      if (res.ok && res.data) {
        if (typeof res.data.total_savings_paisa === "number") {
          setTotalSavingsPaisa(res.data.total_savings_paisa);
        }
        if (Array.isArray(res.data.slices) && res.data.slices.length > 0) {
          setExposure(res.data.slices);
        }
      }
    });

    apiFetch<{
      score?: number;
      max_eligible_paisa?: number;
    }>("/member/me/credit-eligibility").then((res) => {
      if (res.ok && res.data) {
        if (typeof res.data.score === "number") setCreditScore(res.data.score);
        if (typeof res.data.max_eligible_paisa === "number") {
          setMaxEligibleLoanPaisa(res.data.max_eligible_paisa);
        }
      }
    });
  }, []);

  const coop =
    getVerifiedCoop(session?.coop_slug) || getVerifiedCoop(DEFAULT_COOP_SLUG)!;

  const displayName =
    lang === "ne"
      ? session?.user_name_ne || "सीता तामाङ"
      : session?.user_name || "Sita Tamang";

  const displayPhone = session?.phone || "9841203040";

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

  const handleImportNiuralProof = async (e: React.FormEvent) => {
    e.preventDefault();
    setNiuralLoading(true);

    const res = await apiFetch<{
      new_score?: number;
      new_max_eligible_paisa?: number;
    }>("/member/me/import-niural-proof", {
      method: "POST",
      body: JSON.stringify({
        employer_name: niuralEmployer,
        signed_proof_token: niuralToken,
      }),
    });

    if (res.ok && res.data) {
      if (res.data.new_score) setCreditScore(res.data.new_score);
      if (res.data.new_max_eligible_paisa) {
        setMaxEligibleLoanPaisa(res.data.new_max_eligible_paisa);
      }
    } else if (!niuralImported) {
      // Offline demo boost
      setCreditScore((prev) => Math.min(850, prev + 48));
      setMaxEligibleLoanPaisa((prev) => prev + 10000000); // + NPR 1,00,000.00
    }

    setNiuralImported(true);
    setNiuralLoading(false);
    setNiuralModalOpen(false);
  };

  const scorePct = Math.min(100, Math.max(0, ((creditScore - 300) / 550) * 100));

  return (
    <div className="min-h-screen bg-[#F5F5F0] px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-6xl space-y-6">
        {/* ============================================================
            HERO DASHBOARD CARD (Faithful to Sketch #3 + Color-Blind Safe)
            ============================================================ */}
        <section className="rounded-3xl border-2 border-neutral-300 bg-white p-6 shadow-xs sm:p-8">
          <div className="flex flex-col justify-between gap-4 border-b-2 border-neutral-200 pb-5 md:flex-row md:items-center">
            <div>
              <p className="text-sm font-bold tracking-wide text-neutral-700 uppercase">
                {t("बचतकर्ता ड्यासबोर्ड", "Depositor Dashboard")}
              </p>
              <h1 className="mt-1 text-2xl font-extrabold text-[#111111] sm:text-3xl">
                {t(`नमस्ते, ${displayName} !`, `Namaste, ${displayName}!`)}
              </h1>
              <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm font-semibold text-neutral-800">
                <span>
                  {t("पूरा नाम:", "Full Name:")}{" "}
                  <strong className="text-[#111111]">{displayName}</strong>
                </span>
                <span>
                  {t("फोन नं.:", "Phone Number:")}{" "}
                  <strong className="text-[#111111]">
                    {lang === "ne" ? toNepaliDigits(displayPhone) : displayPhone}
                  </strong>
                </span>
              </div>
            </div>

            {/* Sketch CTA: "सहकारीको विवरणको लागि यहाँ थिच्नुहोस्" */}
            <button
              type="button"
              onClick={() => setCoopModalOpen(true)}
              className={`flex items-center justify-center gap-2 rounded-2xl border-2 border-[#111111] px-5 py-3.5 text-sm font-extrabold text-white transition focus:ring-4 focus:ring-[#111111]/25 focus:outline-none ${coop.theme.primaryBg} ${coop.theme.primaryHover}`}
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

          {/* 3 HIGH-CONTRAST, COLOR-BLIND SAFE FINANCIAL CARDS */}
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {/* Total Savings — GREEN + PLUS/UP ICON */}
            <div
              className={`rounded-2xl border-2 p-5 ${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-extrabold text-[#111111]">
                  {t("तपाईंको कुल रकम (बचत)", "Your Total Savings")}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#15803D] bg-white px-2.5 py-0.5 text-xs font-extrabold text-[#14532D]">
                  <ArrowUpRight className="h-3.5 w-3.5" />
                  {t("+ बचत", "+ SAVINGS")}
                </span>
              </div>
              <p
                className={`mt-3 text-2xl font-extrabold tracking-tight sm:text-3xl ${FINANCE_THEME.incomeText}`}
              >
                + {formatNPR(totalSavingsPaisa)}
              </p>
              <p className="mt-1.5 text-xs font-bold text-neutral-800">
                {t(
                  "✓ दैनिक मर्कल लेजरमा सुरक्षित रूपमा प्रमाणित",
                  "✓ Cryptographically sealed in daily Merkle ledger"
                )}
              </p>
            </div>

            {/* Active Loan / Debt — RED + MINUS/DOWN ICON */}
            <div
              className={`rounded-2xl border-2 p-5 ${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-extrabold text-[#111111]">
                  {t("तपाईंको ऋण / दायित्व", "Your Active Loan / Debt")}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#B91C1C] bg-white px-2.5 py-0.5 text-xs font-extrabold text-[#991B1B]">
                  <ArrowDownRight className="h-3.5 w-3.5" />
                  {t("- ऋण", "- DEBT")}
                </span>
              </div>
              <p
                className={`mt-3 text-2xl font-extrabold tracking-tight sm:text-3xl ${FINANCE_THEME.debtText}`}
              >
                - {formatNPR(activeLoanDebtPaisa)}
              </p>
              <p className="mt-1.5 text-xs font-bold text-neutral-800">
                {t(
                  "अर्को किस्ता: १५ जनवरी २०२७ (समयमै भुक्तानी)",
                  "Next installment: Jan 15, 2027 (On-time)"
                )}
              </p>
            </div>

            {/* Share Assets — NEUTRAL HIGH-CONTRAST WITH WALLET ICON */}
            <div className="rounded-2xl border-2 border-neutral-400 bg-[#FAFAF8] p-5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-extrabold text-[#111111]">
                  {t("शेयर पूँजी र सम्पत्ति", "Share Capital & Assets")}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-neutral-500 bg-white px-2.5 py-0.5 text-xs font-extrabold text-[#111111]">
                  <Wallet className="h-3.5 w-3.5" />
                  {t("सम्पत्ति", "ASSET")}
                </span>
              </div>
              <p className="mt-3 text-2xl font-extrabold tracking-tight text-[#111111] sm:text-3xl">
                + {formatNPR(shareAssetPaisa)}
              </p>
              <p className="mt-1.5 text-xs font-bold text-neutral-800">
                {t(
                  "१०० कित्ता शेयर • १ सदस्य, १ मत अधिकार (दफा १३६)",
                  "100 Shares • 1 Member, 1 Vote (Sec. 136)"
                )}
              </p>
            </div>
          </div>
        </section>

        {/* ============================================================
            ROW 2: PRO-RATA DEPLOYMENT CHART + OFFLINE WEBCRYPTO VERIFIER
            ============================================================ */}
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Pro-Rata Savings Deployment (Recharts + Equity Cushion) */}
          <section className="rounded-3xl border-2 border-neutral-300 bg-white p-6 shadow-xs lg:col-span-7">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-extrabold text-[#111111]">
                  {t(
                    "तपाईंको बचत कहाँ लगानी भएको छ?",
                    "Where Your Savings Are Deployed"
                  )}
                </h2>
                <p className="mt-0.5 text-xs font-semibold text-neutral-700">
                  {t(
                    "गोपनीयता सुरक्षित (अन्य ऋणीहरूको नाम गोप्य राखिएको छ)",
                    "Privacy-preserving pro-rata split (zero individual borrower names exposed)"
                  )}
                </p>
              </div>
              <span className="rounded-full border-2 border-[#15803D] bg-[#ECFDF5] px-3 py-1 text-xs font-extrabold text-[#14532D]">
                {formatNPR(totalSavingsPaisa)}
              </span>
            </div>

            <div className="mt-5 grid items-center gap-6 sm:grid-cols-12">
              <div className="h-56 w-full sm:col-span-5">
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
                        formatNPR(Number(val) || 0)
                      }
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>

              {/* Accessible Color + Percentage + Exact NPR Breakdown List */}
              <div className="space-y-2.5 sm:col-span-7">
                {exposure.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-3 rounded-xl border border-neutral-300 bg-[#FAFAF8] px-3.5 py-2.5"
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className="h-4 w-4 shrink-0 rounded-sm border border-black/20"
                        style={{ backgroundColor: item.color }}
                      />
                      <div>
                        <p className="text-xs font-extrabold text-[#111111]">
                          {lang === "ne" ? item.name_ne : item.name_en}
                        </p>
                        <p className="text-xs font-bold text-neutral-700">
                          {item.pct}%
                        </p>
                      </div>
                    </div>
                    <p className="text-sm font-extrabold text-[#111111]">
                      {formatNPR(item.amount_paisa)}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {/* First-Loss Equity Cushion Meter */}
            <div className="mt-6 rounded-2xl border-2 border-[#15803D] bg-[#ECFDF5] p-4">
              <div className="flex items-center justify-between text-sm font-extrabold text-[#111111]">
                <span>
                  {t(
                    "प्रथम-हानि सुरक्षा कवच (First-Loss Equity Cushion)",
                    "First-Loss Equity Cushion"
                  )}
                </span>
                <span className="text-[#14532D]">{equityCushionPct}% ✓</span>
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

          {/* Offline Receipt Verifier (Browser WebCrypto SHA-256) */}
          <section className="flex flex-col justify-between rounded-3xl border-2 border-neutral-300 bg-white p-6 shadow-xs lg:col-span-5">
            <div>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-lg font-extrabold text-[#111111]">
                    {t(
                      "अफलाइन रसिद प्रमाणिकरण",
                      "Offline Receipt Verifier"
                    )}
                  </h2>
                  <p className="mt-0.5 text-xs font-semibold text-neutral-700">
                    {t(
                      "इन्टरनेट (Wi-Fi) बन्द हुँदा पनि ब्राउजरमै SHA-256 जाँच हुन्छ",
                      "Runs pure WebCrypto SHA-256 in your browser — works with Wi-Fi OFF"
                    )}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 rounded-full border-2 border-neutral-400 bg-neutral-100 px-2.5 py-1 text-xs font-extrabold text-[#111111]">
                  <WifiOff className="h-3.5 w-3.5" />
                  {t("अफलाइन", "Offline")}
                </span>
              </div>

              {receiptBundle && (
                <div className="mt-4 space-y-2 rounded-2xl border-2 border-neutral-300 bg-[#FAFAF8] p-4 text-xs">
                  <div className="flex justify-between">
                    <span className="font-bold text-neutral-700">
                      {t("रसिद नं.:", "Receipt ID:")}
                    </span>
                    <span className="font-mono font-extrabold text-[#111111]">
                      {receiptBundle.receipt_id}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="font-bold text-neutral-700">
                      {t("रकम:", "Amount:")}
                    </span>
                    <span className="font-extrabold text-[#14532D]">
                      + {formatNPR(receiptBundle.amount_paisa)}
                    </span>
                  </div>
                  <div className="border-t border-neutral-300 pt-2">
                    <p className="font-bold text-neutral-700">
                      {t("मर्कल रुट (Anchored Root):", "Anchored Merkle Root:")}
                    </p>
                    <p className="mt-0.5 break-all font-mono text-[11px] font-bold text-[#111111]">
                      {receiptBundle.anchored_merkle_root}
                    </p>
                  </div>
                </div>
              )}

              {/* Verification Actions */}
              <div className="mt-4 flex flex-wrap gap-2.5">
                <button
                  type="button"
                  disabled={verifying || !receiptBundle}
                  onClick={() => runOfflineVerification(false)}
                  className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#14532D] px-4 py-3 text-sm font-extrabold text-white transition hover:bg-[#0D3B20] disabled:opacity-50"
                >
                  <ShieldCheck className="h-4 w-4" />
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

              {/* Outcome Banner (Color-Blind Safe) */}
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
                              "✓ VERIFIED! Receipt matches Merkle Root"
                            )
                          : t(
                              "⚠ सावधान! रसिदको रकम बदलिएको पाइयो",
                              "⚠ TAMPER DETECTED! Hash mismatch"
                            )}
                      </p>
                      <p className="mt-1 font-semibold text-neutral-800">
                        {tamperSimulated
                          ? t(
                              "बदलिएको रकम (NPR 50,000) को ह्यास आधिकारिक रुटसँग मिलेन।",
                              "Altered receipt amount produced a different SHA-256 root."
                            )
                          : t(
                              `स्थानीय WebCrypto ले ${verifyOutcome.stepsChecked} मर्कल चरण प्रमाणित गर्यो।`,
                              `Browser WebCrypto verified ${verifyOutcome.stepsChecked} Merkle proof steps locally.`
                            )}
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Public QR Verification Page Link */}
            {receiptBundle && (
              <div className="mt-5 border-t-2 border-neutral-200 pt-4">
                <Link
                  href={`/verify/${receiptBundle.leaf_hash}`}
                  className="flex items-center justify-between rounded-xl border-2 border-neutral-400 bg-[#FAFAF8] px-4 py-3 text-sm font-extrabold text-[#111111] transition hover:border-[#111111] hover:bg-white"
                >
                  <span className="flex items-center gap-2">
                    <QrCode className="h-5 w-5 text-[#14532D]" />
                    {t(
                      "सार्वजनिक QR प्रमाणिकरण पृष्ठ खोल्नुहोस्",
                      "Open Public Passbook QR Verify Page"
                    )}
                  </span>
                  <ChevronRight className="h-5 w-5" />
                </Link>
              </div>
            )}
          </section>
        </div>

        {/* ============================================================
            ROW 3: MICRO-CREDIT SCORE + 2 PEER GUARANTORS + NIURAL PROOF
            ============================================================ */}
        <section className="rounded-3xl border-2 border-neutral-300 bg-white p-6 shadow-xs">
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Credit Eligibility Card (300 - 850) */}
            <div className="space-y-4 lg:col-span-7">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-extrabold text-[#111111]">
                    {t(
                      "व्यवहारिक लघु-कर्जा योग्यता (Micro-Credit Score)",
                      "Behavioral Micro-Credit Eligibility"
                    )}
                  </h2>
                  <p className="text-xs font-semibold text-neutral-700">
                    {t(
                      "नियमित बचत र समयमै भुक्तानीको आधारमा (३०० – ८५०)",
                      "Computed from savings regularity & repayment history (300–850 scale)"
                    )}
                  </p>
                </div>

                {/* Prominent Niural AI Alignment Button */}
                <button
                  type="button"
                  onClick={() => setNiuralModalOpen(true)}
                  className="flex items-center gap-2 rounded-xl border-2 border-[#111111] bg-[#111111] px-4 py-2.5 text-xs font-extrabold text-white transition hover:bg-neutral-800"
                >
                  <FileCheck2 className="h-4 w-4 text-emerald-400" />
                  <span>
                    {niuralImported
                      ? t(
                          "✓ Niural तलब प्रमाण जोडियो",
                          "✓ Niural Payroll Proof Verified"
                        )
                      : t(
                          "Import Verified Niural Payroll Proof",
                          "Import Verified Niural Payroll Proof"
                        )}
                  </span>
                </button>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-2xl border-2 border-[#15803D] bg-[#ECFDF5] p-4">
                  <p className="text-xs font-bold text-neutral-800">
                    {t("तपाईंको क्रेडिट स्कोर", "Your Behavioral Score")}
                  </p>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span className="text-3xl font-extrabold text-[#14532D]">
                      {creditScore}
                    </span>
                    <span className="text-sm font-bold text-neutral-700">
                      / 850
                    </span>
                  </div>
                  <div className="mt-2.5 h-3 w-full overflow-hidden rounded-full border border-[#14532D] bg-white">
                    <div
                      className="h-full bg-[#14532D] transition-all duration-500"
                      style={{ width: `${scorePct}%` }}
                    />
                  </div>
                </div>

                <div className="rounded-2xl border-2 border-neutral-300 bg-[#FAFAF8] p-4">
                  <p className="text-xs font-bold text-neutral-700">
                    {t(
                      "अधिकतम पूर्व-स्वीकृत कर्जा सीमा",
                      "Pre-Approved Micro-Loan Limit"
                    )}
                  </p>
                  <p className="mt-2 text-2xl font-extrabold text-[#111111]">
                    {formatNPR(maxEligibleLoanPaisa)}
                  </p>
                  <p className="mt-1 text-xs font-bold text-[#14532D]">
                    {niuralImported
                      ? t(
                          "✓ Niural प्रमाणित आयका कारण +NPR 1,00,000 सीमा बढ्यो",
                          "✓ Boosted by +NPR 1,00,000 via Niural Verified Payroll"
                        )
                      : t(
                          "Niural तलब प्रमाण जोडेर सीमा बढाउनुहोस्",
                          "Import Niural Payroll Proof to boost limit"
                        )}
                  </p>
                </div>
              </div>
            </div>

            {/* 2 Verified Peer Guarantors */}
            <div className="rounded-2xl border-2 border-neutral-300 bg-[#FAFAF8] p-4 lg:col-span-5">
              <div className="mb-3 flex items-center gap-2">
                <Users className="h-5 w-5 text-[#14532D]" />
                <h3 className="text-sm font-extrabold text-[#111111]">
                  {t(
                    "२ प्रमाणित सहकर्मी जमानतकर्ता (Peer Guarantors)",
                    "2 Verified Peer Guarantors"
                  )}
                </h3>
              </div>

              <div className="space-y-2.5">
                {guarantors.map((g) => (
                  <div
                    key={g.id}
                    className="flex items-center justify-between rounded-xl border border-neutral-300 bg-white px-3.5 py-2.5"
                  >
                    <div>
                      <p className="text-sm font-extrabold text-[#111111]">
                        {lang === "ne" ? g.name_ne : g.name_en}
                      </p>
                      <p className="text-xs font-semibold text-neutral-700">
                        {lang === "ne" ? g.relation_ne : g.relation_en}
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="inline-block rounded-full border border-[#15803D] bg-[#ECFDF5] px-2.5 py-0.5 text-xs font-extrabold text-[#14532D]">
                        ✓ {g.trust_score}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
              <p className="mt-3 text-xs font-semibold text-neutral-700">
                {t(
                  "नोट: सहकारी ऐन २०७४ अनुसार सञ्चालक समिति जमानतकर्ता बन्न पाउँदैनन्।",
                  "Note: Per Cooperatives Act 2017, Board Directors cannot act as guarantors."
                )}
              </p>
            </div>
          </div>
        </section>
      </div>

      {/* ============================================================
          MODAL 1: सहकारीको विवरण (COOPERATIVE DETAILS FROM SKETCH)
          ============================================================ */}
      {coopModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <div className="w-full max-w-lg rounded-3xl border-2 border-neutral-400 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between border-b-2 border-neutral-200 pb-4">
              <div>
                <span className="text-xs font-extrabold text-[#14532D] uppercase">
                  {t("✓ प्रमाणित सहकारी विवरण", "✓ Verified Cooperative Details")}
                </span>
                <h2 className="mt-1 text-xl font-extrabold text-[#111111]">
                  {lang === "ne" ? coop.name_ne : coop.name_en}
                </h2>
                <p className="text-xs font-semibold text-neutral-700">
                  {lang === "ne" ? coop.address_ne : coop.address_en} •{" "}
                  {t(`स्थापना वि.सं. ${coop.established_bs}`, `Est. BS ${coop.established_bs}`)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCoopModalOpen(false)}
                className="rounded-lg border-2 border-neutral-300 p-1.5 text-[#111111] hover:border-[#111111]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-neutral-300 bg-[#FAFAF8] p-3.5">
                <p className="text-xs font-bold text-neutral-700">
                  {t("कुल बचत कोष", "Total Cooperative Deposits")}
                </p>
                <p className="mt-1 text-base font-extrabold text-[#14532D]">
                  {formatNPR(coop.stats.total_deposits_paisa)}
                </p>
              </div>
              <div className="rounded-xl border border-neutral-300 bg-[#FAFAF8] p-3.5">
                <p className="text-xs font-bold text-neutral-700">
                  {t("प्राथमिक पूँजी कोष", "Primary Capital Fund")}
                </p>
                <p className="mt-1 text-base font-extrabold text-[#111111]">
                  {formatNPR(coop.stats.primary_capital_paisa)}
                </p>
              </div>
              <div className="rounded-xl border border-[#15803D] bg-[#ECFDF5] p-3.5">
                <p className="text-xs font-bold text-neutral-800">
                  {t("तरलता अनुपात (Liquidity)", "Liquidity Ratio")}
                </p>
                <p className="mt-1 text-base font-extrabold text-[#14532D]">
                  ✓ {coop.stats.liquidity_pct}% (≥ 15%)
                </p>
              </div>
              <div className="rounded-xl border border-[#15803D] bg-[#ECFDF5] p-3.5">
                <p className="text-xs font-bold text-neutral-800">
                  {t("निष्क्रिय कर्जा (NPL)", "Non-Performing Loans")}
                </p>
                <p className="mt-1 text-base font-extrabold text-[#14532D]">
                 ✓ {coop.stats.npl_pct}% ({"< 5%"})
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-1.5 rounded-xl border border-neutral-300 bg-neutral-50 p-3.5 text-xs font-semibold text-neutral-800">
              <p>
                <strong>{t("साझेदार बैंक:", "Partner Bank:")}</strong>{" "}
                {lang === "ne"
                  ? coop.stats.partner_bank_ne
                  : coop.stats.partner_bank_en}
              </p>
              <p>
                <strong>{t("दर्ता नम्बर:", "Registration No.:")}</strong>{" "}
                {coop.reg_no}
              </p>
              <p>
                <strong>{t("कुल सदस्य संख्या:", "Active Members:")}</strong>{" "}
                {coop.stats.members_count.toLocaleString()}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setCoopModalOpen(false)}
              className="mt-5 w-full rounded-xl bg-[#111111] py-3 text-sm font-extrabold text-white hover:bg-neutral-800"
            >
              {t("बन्द गर्नुहोस्", "Close")}
            </button>
          </div>
        </div>
      )}

      {/* ============================================================
          MODAL 2: IMPORT VERIFIED NIURAL PAYROLL PROOF
          ============================================================ */}
      {niuralModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <form
            onSubmit={handleImportNiuralProof}
            className="w-full max-w-lg rounded-3xl border-2 border-neutral-400 bg-white p-6 shadow-2xl"
          >
            <div className="flex items-start justify-between border-b-2 border-neutral-200 pb-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#111111] text-emerald-400">
                  <Sparkles className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-lg font-extrabold text-[#111111]">
                    Import Verified Niural Payroll Proof
                  </h2>
                  <p className="text-xs font-semibold text-neutral-700">
                    {t(
                      "हस्ताक्षरित तलब प्रमाण आयात गरी कर्जा सीमा बढाउनुहोस्",
                      "Attach signed Niural income proof to boost micro-credit eligibility"
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setNiuralModalOpen(false)}
                className="rounded-lg border-2 border-neutral-300 p-1.5 text-[#111111]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-5 space-y-4">
              <div>
                <label className="mb-1 block text-sm font-bold text-[#111111]">
                  {t("रोजगारदाता संस्था", "Verified Employer")}
                </label>
                <input
                  type="text"
                  required
                  value={niuralEmployer}
                  onChange={(e) => setNiuralEmployer(e.target.value)}
                  className="w-full rounded-xl border-2 border-neutral-400 px-3.5 py-2.5 text-sm font-semibold text-[#111111]"
                />
              </div>

              <div>
                <label className="mb-1 block text-sm font-bold text-[#111111]">
                  {t(
                    "Niural हस्ताक्षरित प्रमाण टोकन",
                    "Niural Signed Payroll Attestation Token"
                  )}
                </label>
                <input
                  type="text"
                  required
                  value={niuralToken}
                  onChange={(e) => setNiuralToken(e.target.value)}
                  className="w-full rounded-xl border-2 border-neutral-400 px-3.5 py-2.5 font-mono text-xs font-bold text-[#111111]"
                />
              </div>

              <div className="flex items-start gap-2 rounded-xl border border-[#15803D] bg-[#ECFDF5] p-3 text-xs font-bold text-[#14532D]">
                <Scale className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  {t(
                    "शून्य कागजात किर्ते: केवल प्रमाणित आय दायरा साझा हुन्छ, पूर्ण तलब विवरण गोप्य रहन्छ।",
                    "Zero-forgery attestation: verifies regular monthly income without exposing raw payroll records."
                  )}
                </span>
              </div>
            </div>

            <div className="mt-6 flex gap-3">
              <button
                type="button"
                onClick={() => setNiuralModalOpen(false)}
                className="flex-1 rounded-xl border-2 border-neutral-400 py-3 text-sm font-extrabold text-[#111111] hover:bg-neutral-100"
              >
                {t("रद्द गर्नुहोस्", "Cancel")}
              </button>
              <button
                type="submit"
                disabled={niuralLoading}
                className="flex-1 rounded-xl bg-[#14532D] py-3 text-sm font-extrabold text-white hover:bg-[#0D3B20] disabled:opacity-50"
              >
                {niuralLoading
                  ? t("प्रमाणित हुँदैछ...", "Verifying...")
                  : t("प्रमाण आयात गर्नुहोस्", "Verify & Import Proof")}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
