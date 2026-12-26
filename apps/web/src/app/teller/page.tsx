"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  Landmark,
  CheckCircle2,
  UserCheck,
  UserX,
  ArrowUpRight,
  ArrowDownRight,
  ShieldCheck,
  Printer,
  QrCode,
  Lock,
} from "lucide-react";
import {
  apiFetch,
  AuthSession,
  FlaggedField,
  formatNPR,
  getAuth,
} from "@/lib/api";
import {
  DEFAULT_COOP_SLUG,
  FINANCE_THEME,
  getVerifiedCoop,
} from "@/lib/coops";
import { useLanguage } from "@/lib/i18n";
import {
  computeCoopLiveStats,
  computeMemberLiveBalances,
  getAllVerifiedMembers,
  getLiveTransactions,
  getVerifiedMember,
  isDuplicateReference,
  LiveTransaction,
  PaymentChannel,
  subscribeLiveLedger,
} from "@/lib/liveStore";
import DeviationTable from "@/components/DeviationTable";

type CounterTxType = "DEPOSIT" | "WITHDRAWAL";

export default function TellerCounterPage() {
  const { lang, t } = useLanguage();
  const [session, setSession] = useState<AuthSession | null>(null);
  const [ledgerTxs, setLedgerTxs] = useState<LiveTransaction[]>([]);

  // Counter Form State (Deposits & Withdrawals Only — No Loan Approvals)
  const [txType, setTxType] = useState<CounterTxType>("DEPOSIT");
  const [memberId, setMemberId] = useState("M0014");
  const [channel, setChannel] = useState<PaymentChannel>("CASH");
  const [amountNPR, setAmountNPR] = useState("15000");
  const [referenceNo, setReferenceNo] = useState("CASH-VCH-4102");
  const [purpose, setPurpose] = useState("Counter Cash Deposit");

  const [submitting, setSubmitting] = useState(false);
  const [flaggedFields, setFlaggedFields] = useState<FlaggedField[]>([]);
  const [blockMessage, setBlockMessage] = useState("");
  const [lastReceipt] = useState<LiveTransaction | null>(null);

  useEffect(() => {
    setSession(getAuth());
    const sync = () => setLedgerTxs(getLiveTransactions());
    sync();
    return subscribeLiveLedger(sync);
  }, []);

  const coop =
    getVerifiedCoop(session?.coop_slug) || getVerifiedCoop(DEFAULT_COOP_SLUG)!;

  const verifiedMembers = getAllVerifiedMembers();
  const matchedMember = getVerifiedMember(memberId);
  const memberLiveBalances = matchedMember
    ? computeMemberLiveBalances(
        matchedMember.member_id,
        matchedMember.base_savings_paisa,
        matchedMember.base_debt_paisa,
        ledgerTxs
      )
    : null;

  const liveStats = computeCoopLiveStats(
    coop.stats.total_deposits_paisa,
    coop.stats.liquidity_pct,
    ledgerTxs
  );

  const amountPaisa = Math.max(
    0,
    Math.round((parseFloat(amountNPR) || 0) * 100)
  );
  const isDuplicateRef = isDuplicateReference(referenceNo, ledgerTxs);
  const isOverdraft =
    txType === "WITHDRAWAL" &&
    memberLiveBalances !== null &&
    amountPaisa > memberLiveBalances.savingsPaisa;

  // Counter-only today's summary
  const counterTxs = ledgerTxs.filter(
    (tx) =>
      tx.transaction_type === "DEPOSIT" || tx.transaction_type === "WITHDRAWAL"
  );
  const totalInflowPaisa = counterTxs
    .filter((tx) => tx.transaction_type === "DEPOSIT")
    .reduce((sum, tx) => sum + tx.amount_paisa, 0);
  const totalOutflowPaisa = counterTxs
    .filter((tx) => tx.transaction_type === "WITHDRAWAL")
    .reduce((sum, tx) => sum + tx.amount_paisa, 0);

  const runCounterValidation = (): FlaggedField[] => {
    const flags: FlaggedField[] = [];
    const normalizedId = memberId.trim().toUpperCase();
    const cashLimitPaisa = 50000000; // NPR 5,00,000.00

    if (amountPaisa <= 0) {
      flags.push({
        field: "amount_paisa",
        actual: formatNPR(amountPaisa),
        legal_limit: "> NPR 0.00",
        law_citation: "Counter Integrity Guard — Positive Amount Required",
        message: t(
          "कारोबार रकम शून्यभन्दा बढी हुनुपर्छ।",
          "Amount must be greater than zero."
        ),
      });
    }

    if (!matchedMember) {
      flags.push({
        field: "member_id",
        actual: normalizedId || "(Empty)",
        legal_limit: t("दर्ता भएको सक्रिय सदस्य नं.", "Verified Active Member ID"),
        law_citation: "KYC Member Registry Gate (HTTP 404 / 422)",
        message: t(
          `"${normalizedId}" प्रमाणित सदस्य सूचीमा भेटिएन।`,
          `"${normalizedId}" is not a verified member in this cooperative.`
        ),
      });
    }

    if (
      txType === "WITHDRAWAL" &&
      matchedMember &&
      memberLiveBalances &&
      amountPaisa > memberLiveBalances.savingsPaisa
    ) {
      flags.push({
        field: "withdrawal_amount_paisa",
        actual: formatNPR(amountPaisa),
        legal_limit: `${formatNPR(memberLiveBalances.savingsPaisa)} (${t(
          "उपलब्ध बचत",
          "Available"
        )})`,
        law_citation: "Member Overdraft Block — Insufficient Savings",
        message: t(
          `${matchedMember.name_ne} को खातामा पर्याप्त बचत छैन।`,
          `${matchedMember.name_en} does not have enough savings for this withdrawal.`
        ),
      });
    }

    if (isDuplicateRef) {
      flags.push({
        field: "reference_no",
        actual: referenceNo.trim().toUpperCase(),
        legal_limit: t("अद्वितीय भौचर नं.", "Unique Voucher / Ref No."),
        law_citation: "Double-Entry Idempotency Guard (HTTP 409 Conflict)",
        message: t(
          "यो भौचर नम्बर पहिले नै दर्ता भइसकेको छ।",
          "This voucher / bank reference number has already been posted."
        ),
      });
    }

    if (channel === "CASH" && amountPaisa > cashLimitPaisa) {
      flags.push({
        field: "cash_amount_paisa",
        actual: formatNPR(amountPaisa),
        legal_limit: formatNPR(cashLimitPaisa),
        law_citation: "NRB AML/CFT Cash Threshold Directive",
        message: t(
          "रु. ५,००,००० भन्दा माथिको कारोबार नगद काउन्टरमा गर्न पाइँदैन।",
          "Cash counter transactions above NPR 5,00,000 must use Bank Transfer or ConnectIPS."
        ),
      });
    }

    if (txType === "WITHDRAWAL") {
      const nextDeposits = Math.max(1, liveStats.depositsPaisa - amountPaisa);
      const nextReserve = liveStats.liquidReservePaisa - amountPaisa;
      const nextLiqPct = (nextReserve / nextDeposits) * 100;
      if (nextLiqPct < 15.0) {
        flags.push({
          field: "post_tx_liquidity_pct",
          actual: `${nextLiqPct.toFixed(2)}%`,
          legal_limit: "Min 15.0%",
          law_citation: "Cooperatives Act, 2017 — Sec. 73 Liquidity Floor",
          message: t(
            "यो भुक्तानीले सहकारीको तरलता १५% भन्दा तल झार्नेछ — प्रबन्धकको स्वीकृति आवश्यक।",
            "Outflow would breach the 15% statutory liquidity floor."
          ),
        });
      }
    }

    return flags;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFlaggedFields([]);
    setBlockMessage("");

    const localFlags = runCounterValidation();
    if (localFlags.length > 0) {
      setFlaggedFields(localFlags);
      setBlockMessage(
        t(
          `${localFlags.length} वटा नियम उल्लंघन भेटियो — काउन्टर कारोबार रोकियो।`,
          `${localFlags.length} counter/statutory violation(s) caught — blocked before commit.`
        )
      );
      setSubmitting(false);
      return;
    }

    const member = matchedMember!;
    const cleanRef = referenceNo.trim().toUpperCase();
    const memberLookup = await apiFetch<{ member_id: string }>(
      `/member/lookup?phone=${encodeURIComponent(member.phone)}`
    );
    if (!memberLookup.ok || !memberLookup.data?.member_id) {
      setBlockMessage(memberLookup.error || "Member could not be resolved by the backend.");
      setSubmitting(false);
      return;
    }

    const payload = {
      coop_slug: coop.slug,
      member_id: memberLookup.data.member_id,
      member_name: member.name_en,
      transaction_type: txType,
      payment_channel: channel,
      amount_paisa: amountPaisa,
      reference_no: cleanRef,
      purpose: purpose.trim(),
      guarantor_role: "NONE" as const,
    };

    const res = await apiFetch<{ transaction_id?: string }>(
      "/transactions/validate",
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    );

    if (res.isHardBlock && res.flaggedFields?.length) {
      setFlaggedFields(res.flaggedFields);
      setBlockMessage(res.error || "Blocked by EMMA Statutory Gate.");
      setSubmitting(false);
      return;
    }

    if (!res.ok) {
      setBlockMessage(res.error || "Transaction validation failed. No ledger entry was created.");
      setSubmitting(false);
      return;
    }

    const draft = await apiFetch<{ draft_id: string; status: string }>("/transactions/drafts", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (!draft.ok || !draft.data?.draft_id) {
      setBlockMessage(draft.error || "Draft could not be submitted. No ledger entry was created.");
      setSubmitting(false);
      return;
    }
    setBlockMessage(`Transaction submitted for independent manager approval (Draft ${draft.data.draft_id}). No receipt or ledger posting is issued until approval.`);
    setReferenceNo(`${channel === "CASH" ? "CASH-VCH" : "NABIL-2026"}-${Math.floor(1000 + Math.random() * 9000)}`);
    setSubmitting(false);
  };

  return (
    <div className="min-h-screen bg-[#F5F5F0] px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-6xl space-y-6">
        {/* TOP TELLER COUNTER HEADER */}
        <section className="flex flex-col justify-between gap-4 rounded-3xl border-2 border-neutral-300 bg-white p-6 shadow-xs md:flex-row md:items-center">
          <div>
            <p className="text-xs font-extrabold tracking-wide text-[#0E7490] uppercase">
              {lang === "ne" ? coop.name_ne : coop.name_en} • TELLER COUNTER
            </p>
            <h1 className="mt-1 text-2xl font-extrabold text-[#111111]">
              {t(
                "टेलर नगद काउन्टर (बचत र भुक्तानी मात्र)",
                "Teller Cash Counter (Deposits & Withdrawals)"
              )}
            </h1>
            <p className="mt-0.5 text-sm font-semibold text-neutral-700">
              {t(
                "Maker-Checker सुरक्षा: कर्जा स्वीकृति, बैंक मिलान र दिन-अन्त्य क्लोज प्रबन्धकको लागि मात्र सुरक्षित छ।",
                "Maker-Checker separation: Loan approvals, bank recon & day-end close are restricted to Manager."
              )}
            </p>
          </div>

          <div className="inline-flex items-center gap-2 rounded-2xl border-2 border-[#0E7490] bg-[#ECFEFF] px-4 py-3 text-xs font-extrabold text-[#164E63]">
            <Lock className="h-4 w-4 shrink-0" />
            <span>
              {t(
                "टेलर: बिना महर्जन • काउन्टर #१",
                "Teller: Bina Maharjan • Counter #1"
              )}
            </span>
          </div>
        </section>

        {/* 3 COUNTER SHIFT KPIs */}
        <section className="grid gap-4 sm:grid-cols-3">
          <div
            className={`rounded-2xl border-2 p-4 ${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`}
          >
            <p className="text-xs font-extrabold text-[#111111] uppercase">
              + {t("काउन्टर कुल जम्मा (Inflow)", "Shift Deposits (Inflow)")}
            </p>
            <p className="mt-2 text-2xl font-extrabold text-[#14532D]">
              + {formatNPR(totalInflowPaisa)}
            </p>
          </div>

          <div
            className={`rounded-2xl border-2 p-4 ${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`}
          >
            <p className="text-xs font-extrabold text-[#111111] uppercase">
              - {t("काउन्टर कुल भुक्तानी (Outflow)", "Shift Withdrawals (Outflow)")}
            </p>
            <p className="mt-2 text-2xl font-extrabold text-[#991B1B]">
              - {formatNPR(totalOutflowPaisa)}
            </p>
          </div>

          <div className="rounded-2xl border-2 border-neutral-300 bg-white p-4">
            <div className="flex items-center justify-between text-xs font-extrabold text-[#111111] uppercase">
              <span>{t("नगद कारोबार सीमा", "NRB Cash Cap")}</span>
              <Landmark className="h-4 w-4 text-[#14532D]" />
            </div>
            <p className="mt-2 text-2xl font-extrabold text-[#111111]">
              NPR 5,00,000
            </p>
            <p className="mt-0.5 text-xs font-bold text-neutral-700">
              {t("माथि भएमा बैंक / ConnectIPS अनिवार्य", "Above cap requires Bank / ConnectIPS")}
            </p>
          </div>
        </section>

        {/* EMMA DEVIATION TABLE */}
        <DeviationTable
          flaggedFields={flaggedFields}
          summaryMessage={blockMessage}
          onDismiss={() => setFlaggedFields([])}
        />

        <div className="grid gap-6 lg:grid-cols-12">
          {/* LEFT: FAST COUNTER ENTRY FORM */}
          <form
            onSubmit={handleSubmit}
            className="space-y-5 rounded-3xl border-2 border-neutral-300 bg-white p-6 shadow-xs lg:col-span-7"
          >
            {/* Big Color-Blind Safe Toggle: DEPOSIT vs WITHDRAWAL */}
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => {
                  setTxType("DEPOSIT");
                  setPurpose("Counter Cash Deposit");
                  setFlaggedFields([]);
                }}
                className={`flex items-center justify-center gap-2 rounded-2xl border-2 py-3.5 text-base font-extrabold transition ${
                  txType === "DEPOSIT"
                    ? "border-[#111111] bg-[#14532D] text-white"
                    : "border-neutral-300 bg-[#FAFAF8] text-[#111111] hover:border-[#111111]"
                }`}
              >
                <ArrowUpRight className="h-5 w-5" />
                {t("+ बचत जम्मा (Deposit)", "+ Deposit")}
              </button>

              <button
                type="button"
                onClick={() => {
                  setTxType("WITHDRAWAL");
                  setPurpose("Counter Savings Withdrawal");
                  setFlaggedFields([]);
                }}
                className={`flex items-center justify-center gap-2 rounded-2xl border-2 py-3.5 text-base font-extrabold transition ${
                  txType === "WITHDRAWAL"
                    ? "border-[#111111] bg-[#991B1B] text-white"
                    : "border-neutral-300 bg-[#FAFAF8] text-[#111111] hover:border-[#111111]"
                }`}
              >
                <ArrowDownRight className="h-5 w-5" />
                {t("- बचत भुक्तानी (Withdraw)", "- Withdrawal")}
              </button>
            </div>

            <datalist id="teller-members-list">
              {verifiedMembers.map((m) => (
                <option
                  key={m.member_id}
                  value={m.member_id}
                  label={`${m.name_en} (${m.name_ne})`}
                />
              ))}
            </datalist>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-sm font-bold text-[#111111]">
                  {t("सदस्य नं. *", "Member ID *")}
                </label>
                <input
                  type="text"
                  list="teller-members-list"
                  required
                  value={memberId}
                  onChange={(e) => setMemberId(e.target.value.toUpperCase())}
                  className={`w-full rounded-xl border-2 bg-white px-3.5 py-2.5 font-mono text-sm font-extrabold text-[#111111] ${
                    matchedMember ? "border-[#15803D]" : "border-[#B91C1C]"
                  }`}
                />
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-bold text-[#111111]">
                  {t("प्रमाणित सदस्य (स्वतः भरिने)", "Verified Member (Locked)")}
                </label>
                <div
                  className={`flex items-center gap-2 rounded-xl border-2 px-3.5 py-2.5 text-sm font-extrabold ${
                    matchedMember
                      ? "border-[#15803D] bg-[#ECFDF5] text-[#14532D]"
                      : "border-[#B91C1C] bg-[#FEF2F2] text-[#991B1B]"
                  }`}
                >
                  {matchedMember ? (
                    <>
                      <UserCheck className="h-4 w-4 shrink-0" />
                      <span className="truncate">
                        {lang === "ne"
                          ? matchedMember.name_ne
                          : matchedMember.name_en}
                      </span>
                    </>
                  ) : (
                    <>
                      <UserX className="h-4 w-4 shrink-0" />
                      <span>{t("⚠ सदस्य भेटिएन", "⚠ Not Found")}</span>
                    </>
                  )}
                </div>
              </div>

              {/* Member Live Balance Strip */}
              {matchedMember && memberLiveBalances && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border-2 border-neutral-300 bg-[#FAFAF8] px-4 py-2.5 text-xs font-extrabold sm:col-span-2">
                  <span className="text-[#111111]">
                    ✓ {matchedMember.member_id} • {matchedMember.phone}
                  </span>
                  <span className="text-[#14532D]">
                    {t("उपलब्ध बचत:", "Available Savings:")} +{" "}
                    {formatNPR(memberLiveBalances.savingsPaisa)}
                  </span>
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-sm font-bold text-[#111111]">
                  {t("रकम (रुपैयाँ NPR) *", "Amount (NPR) *")}
                </label>
                <input
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  value={amountNPR}
                  onChange={(e) => setAmountNPR(e.target.value)}
                  className={`w-full rounded-xl border-2 bg-white px-3.5 py-2.5 text-base font-extrabold text-[#111111] ${
                    isOverdraft ? "border-[#B91C1C]" : "border-neutral-500"
                  }`}
                />
                {isOverdraft && memberLiveBalances ? (
                  <p className="mt-1 text-xs font-extrabold text-[#991B1B]">
                    ⚠ {t("पर्याप्त बचत छैन!", "Insufficient savings!")} (
                    {formatNPR(memberLiveBalances.savingsPaisa)})
                  </p>
                ) : (
                  <p className="mt-1 text-xs font-bold text-[#14532D]">
                    {formatNPR(amountPaisa)}
                  </p>
                )}
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-bold text-[#111111]">
                  {t("भुक्तानी माध्यम *", "Channel *")}
                </label>
                <select
                  value={channel}
                  onChange={(e) => setChannel(e.target.value as PaymentChannel)}
                  className="w-full rounded-xl border-2 border-neutral-500 bg-white px-3.5 py-2.5 text-sm font-bold text-[#111111]"
                >
                  <option value="CASH">
                    {t("नगद (अधिकतम रु. ५ लाख)", "Cash (Max NPR 5L)")}
                  </option>
                  <option value="BANK_TRANSFER">
                    {t("बैंक ट्रान्सफर", "Bank Transfer")}
                  </option>
                  <option value="CONNECT_IPS">ConnectIPS</option>
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-bold text-[#111111]">
                  {t("भौचर / रसिद नं. *", "Voucher / Ref No. *")}
                </label>
                <input
                  type="text"
                  required
                  value={referenceNo}
                  onChange={(e) => setReferenceNo(e.target.value)}
                  className={`w-full rounded-xl border-2 bg-white px-3.5 py-2.5 font-mono text-sm font-bold text-[#111111] ${
                    isDuplicateRef ? "border-[#B91C1C]" : "border-neutral-500"
                  }`}
                />
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-bold text-[#111111]">
                  {t("कैफियत *", "Remarks *")}
                </label>
                <input
                  type="text"
                  required
                  value={purpose}
                  onChange={(e) => setPurpose(e.target.value)}
                  className="w-full rounded-xl border-2 border-neutral-500 bg-white px-3.5 py-2.5 text-sm font-bold text-[#111111]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className={`flex w-full items-center justify-center gap-2 rounded-xl border-2 border-[#111111] py-3.5 text-base font-extrabold text-white transition disabled:opacity-50 ${
                txType === "DEPOSIT"
                  ? "bg-[#14532D] hover:bg-[#0D3B20]"
                  : "bg-[#991B1B] hover:bg-[#7F1D1D]"
              }`}
            >
              <ShieldCheck className="h-5 w-5" />
              {submitting
                ? t("जाँच हुँदैछ...", "Validating...")
                : txType === "DEPOSIT"
                ? t("बचत जम्मा गरी रसिद निकाल्नुहोस्", "Post Deposit & Issue Receipt")
                : t("भुक्तानी गरी रसिद निकाल्नुहोस्", "Post Withdrawal & Issue Receipt")}
            </button>
          </form>

          {/* RIGHT: INSTANT MEMBER RECEIPT + RECENT COUNTER LOG */}
          <div className="space-y-5 lg:col-span-5">
            {lastReceipt && (
              <div className="rounded-3xl border-2 border-[#15803D] bg-[#ECFDF5] p-5 shadow-xs">
                <div className="flex items-center justify-between border-b-2 border-[#15803D]/30 pb-3">
                  <span className="flex items-center gap-1.5 text-sm font-extrabold text-[#14532D]">
                    <CheckCircle2 className="h-5 w-5" />
                    {t("✓ रसिद जारी भयो", "✓ Receipt Issued")}
                  </span>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1 rounded-lg border-2 border-[#111111] bg-white px-2.5 py-1 text-xs font-extrabold text-[#111111] hover:bg-neutral-100"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    {t("प्रिन्ट", "Print")}
                  </button>
                </div>

                <div className="mt-3 space-y-1.5 text-xs font-bold text-[#111111]">
                  <p className="flex justify-between">
                    <span>{t("रसिद नं.:", "Receipt ID:")}</span>
                    <span className="font-mono">{lastReceipt.id}</span>
                  </p>
                  <p className="flex justify-between">
                    <span>{t("सदस्य:", "Member:")}</span>
                    <span>
                      {lastReceipt.member_name} ({lastReceipt.member_id})
                    </span>
                  </p>
                  <p className="flex justify-between">
                    <span>{t("रकम:", "Amount:")}</span>
                    <span
                      className={
                        lastReceipt.transaction_type === "DEPOSIT"
                          ? "text-[#14532D]"
                          : "text-[#991B1B]"
                      }
                    >
                      {lastReceipt.transaction_type === "DEPOSIT" ? "+" : "-"}{" "}
                      {formatNPR(lastReceipt.amount_paisa)}
                    </span>
                  </p>
                  <p className="flex justify-between">
                    <span>{t("भौचर नं.:", "Ref No.:")}</span>
                    <span className="font-mono">{lastReceipt.reference_no}</span>
                  </p>
                </div>

                <Link
                  href="/member"
                  className="mt-3 flex items-center justify-center gap-1.5 rounded-xl border-2 border-[#14532D] bg-white py-2 text-xs font-extrabold text-[#14532D] hover:bg-emerald-50"
                >
                  <QrCode className="h-4 w-4" />
                  {t(
                    "सदस्य पासबुकमा लाइभ अपडेट हेर्नुहोस्",
                    "View Live Update on Member Passbook"
                  )}
                </Link>
              </div>
            )}

            <div className="rounded-3xl border-2 border-neutral-300 bg-white p-5 shadow-xs">
              <h2 className="mb-3 text-base font-extrabold text-[#111111]">
                {t("हालैका काउन्टर कारोबारहरू", "Recent Counter Entries")}
              </h2>
              <div className="max-h-[360px] space-y-2.5 overflow-y-auto pr-1">
                {counterTxs.map((tx) => {
                  const isIn = tx.transaction_type === "DEPOSIT";
                  return (
                    <div
                      key={tx.id}
                      className="flex items-center justify-between gap-2 rounded-2xl border border-neutral-300 bg-[#FAFAF8] px-3.5 py-2.5"
                    >
                      <div>
                        <p className="text-xs font-extrabold text-[#111111]">
                          {tx.member_name} ({tx.member_id})
                        </p>
                        <p className="font-mono text-[11px] font-semibold text-neutral-700">
                          {tx.reference_no} • {tx.timestamp}
                        </p>
                      </div>
                      <span
                        className={`text-sm font-extrabold ${
                          isIn ? "text-[#14532D]" : "text-[#991B1B]"
                        }`}
                      >
                        {isIn ? "+" : "-"} {formatNPR(tx.amount_paisa)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
