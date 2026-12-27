"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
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
  localizeDigits,
  nprToPaisa,
} from "@/lib/api";
import {
  BRAND_THEME,
  DEFAULT_COOP_SLUG,
  FINANCE_THEME,
  getVerifiedCoop,
} from "@/lib/coops";
import { useLanguage } from "@/lib/i18n";
import {
  addLiveTransaction,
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

interface BackendTellerState {
  coop: {
    total_deposits_paisa: number;
    liquid_reserve_paisa: number;
    liquidity_pct: number;
    day_end_closed_date: string | null;
    next_open_business_date: string;
  };
  members: Array<{
    member_id: string;
    member_uuid: string;
    coop_slug: string;
    name_en: string;
    name_ne: string;
    phone: string;
    role: "DEPOSITOR" | "BOARD_DIRECTOR";
    savings_paisa: number;
    debt_paisa: number;
    share_capital_paisa: number;
  }>;
  ledger_entries: LiveTransaction[];
}

export default function TellerCounterPage() {
  const { lang, t } = useLanguage();
  const [session, setSession] = useState<AuthSession | null>(null);
  const [ledgerTxs, setLedgerTxs] = useState<LiveTransaction[]>([]);
  const [backendState, setBackendState] = useState<BackendTellerState | null>(null);

  const [txType, setTxType] = useState<CounterTxType>("DEPOSIT");
  const [memberId, setMemberId] = useState("M0014");
  const [channel, setChannel] = useState<PaymentChannel>("CASH");
  const [amountNPR, setAmountNPR] = useState("15000");
  const [referenceNo, setReferenceNo] = useState("CASH-VCH-4102");
  const [purpose, setPurpose] = useState("Counter Cash Deposit");

  const [submitting, setSubmitting] = useState(false);
  const [flaggedFields, setFlaggedFields] = useState<FlaggedField[]>([]);
  const [blockMessage, setBlockMessage] = useState("");
  const [lastReceipt, setLastReceipt] = useState<LiveTransaction | null>(null);

  const syncBackendState = useCallback(async () => {
    const res = await apiFetch<BackendTellerState>("/transactions/live-state");
    if (res.ok && res.data) {
      setBackendState(res.data);
    }
  }, []);

  useEffect(() => {
    setSession(getAuth());
    const sync = () => {
      setLedgerTxs(getLiveTransactions());
      void syncBackendState();
    };
    sync();
    return subscribeLiveLedger(sync);
  }, [syncBackendState]);

  const coop =
    getVerifiedCoop(session?.coop_slug) || getVerifiedCoop(DEFAULT_COOP_SLUG)!;

  const activeLedgerTxs = backendState ? backendState.ledger_entries : ledgerTxs;
  const verifiedMembers = getAllVerifiedMembers();
  const normalizedIdKey = memberId.trim().toUpperCase();
  const backendMember =
    backendState?.members.find(
      (m) => m.member_id.trim().toUpperCase() === normalizedIdKey
    ) || null;
  const localMatched = getVerifiedMember(memberId);
  const matchedMember = backendMember
    ? {
        member_id: backendMember.member_id,
        coop_slug: backendMember.coop_slug,
        name_en: backendMember.name_en,
        name_ne: localMatched?.name_ne || backendMember.name_ne,
        phone: backendMember.phone || localMatched?.phone || "",
        role: backendMember.role,
        base_savings_paisa: backendMember.savings_paisa,
        base_debt_paisa: backendMember.debt_paisa,
        share_capital_paisa: backendMember.share_capital_paisa,
      }
    : localMatched;

  const memberLiveBalances = matchedMember
    ? backendMember
      ? {
          savingsPaisa: backendMember.savings_paisa,
          debtPaisa: backendMember.debt_paisa,
          memberHistory: activeLedgerTxs.filter(
            (tx) => tx.member_id.trim().toUpperCase() === normalizedIdKey
          ),
        }
      : computeMemberLiveBalances(
          matchedMember.member_id,
          matchedMember.base_savings_paisa,
          matchedMember.base_debt_paisa,
          ledgerTxs
        )
    : null;

  const liveStats = backendState
    ? {
        depositsPaisa: backendState.coop.total_deposits_paisa,
        liquidReservePaisa: backendState.coop.liquid_reserve_paisa,
        liquidityPct: backendState.coop.liquidity_pct,
        newLoansDisbursedPaisa: 0,
      }
    : computeCoopLiveStats(
        coop.stats.total_deposits_paisa,
        coop.stats.liquidity_pct,
        ledgerTxs
      );

  // Exact string-to-paisa integer parser
  const amountPaisa = nprToPaisa(amountNPR);
  const isDuplicateRef = isDuplicateReference(referenceNo, activeLedgerTxs);
  const isOverdraft =
    txType === "WITHDRAWAL" &&
    memberLiveBalances !== null &&
    amountPaisa > memberLiveBalances.savingsPaisa;

  const counterTxs = activeLedgerTxs.filter(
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
    const cashLimitPaisa = 50000000;

    if (amountPaisa <= 0) {
      flags.push({
        field: "amount_paisa",
        actual: formatNPR(amountPaisa, lang),
        legal_limit: `> ${formatNPR(0, lang)}`,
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
        actual: formatNPR(amountPaisa, lang),
        legal_limit: `${formatNPR(memberLiveBalances.savingsPaisa, lang)} (${t(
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
        actual: formatNPR(amountPaisa, lang),
        legal_limit: formatNPR(cashLimitPaisa, lang),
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
      const nextLiqPct = (nextReserve * 100) / nextDeposits;
      if (nextLiqPct < 15.0) {
        flags.push({
          field: "post_tx_liquidity_pct",
          actual: `${localizeDigits(nextLiqPct.toFixed(2), lang)}%`,
          legal_limit: `Min ${localizeDigits("15.0", lang)}%`,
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

  const toBackendUuid = (rawId: string): string | null => {
    const clean = rawId.trim().toUpperCase();
    if (/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/.test(clean)) {
      return clean.toLowerCase();
    }
    const m = clean.match(/^M(\d{4})$/);
    return m ? `bbbb${m[1]}-0000-4000-8000-00000000${m[1]}` : null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFlaggedFields([]);
    setBlockMessage("");

    try {
      const localFlags = runCounterValidation();
      if (localFlags.length > 0) {
        setFlaggedFields(localFlags);
        setBlockMessage(
          t(
            `${localizeDigits(localFlags.length, lang)} वटा नियम उल्लंघन भेटियो — काउन्टर कारोबार रोकियो।`,
            `${localFlags.length} counter/statutory violation(s) caught — blocked before commit.`
          )
        );
        return;
      }

      const member = matchedMember!;
      const cleanRef = referenceNo.trim().toUpperCase();
      const memberUuid =
        backendMember?.member_uuid || toBackendUuid(member.member_id);
      const backendChannel = channel === "CONNECT_IPS" ? "CONNECTIPS" : channel;
      const makerUserId =
        session?.role === "TELLER"
          ? "aaaa0001-0000-4000-8000-000000000001"
          : "aaaa0002-0000-4000-8000-000000000002";

      let committedId: string | undefined;
      if (memberUuid) {
        const apiPayload = {
          member_id: memberUuid,
          entry_type: txType,
          channel: backendChannel,
          amount_paisa: amountPaisa,
          reference_no: cleanRef,
          purpose: purpose.trim(),
          business_date: backendState?.coop.next_open_business_date || undefined,
          guarantor_role: "NONE",
          payload: {
            maker_user_id: makerUserId,
          },
        };
        const res = await apiFetch<{ transaction_id?: string }>(
          "/transactions/validate",
          { method: "POST", body: JSON.stringify(apiPayload) }
        );
        if (res.isHardBlock && res.flaggedFields?.length) {
          setFlaggedFields(res.flaggedFields);
          setBlockMessage(res.error || "Blocked by EMMA Statutory Gate.");
          return;
        }
        if (res.ok) {
          const commitRes = await apiFetch<{ transaction_id?: string }>(
            "/transactions/commit",
            { method: "POST", body: JSON.stringify(apiPayload) }
          );
          if (!commitRes.ok && commitRes.status !== 0 && commitRes.status !== 401) {
            setBlockMessage(commitRes.error || "Counter commit failed.");
            return;
          }
          committedId = commitRes.data?.transaction_id;
        } else if (res.status !== 0 && res.status !== 401) {
          setBlockMessage(res.error || "Counter validation failed.");
          return;
        }
      }

      const newTx: LiveTransaction = {
        id:
          committedId ||
          `RCPT-2026-${Math.floor(1000 + Math.random() * 9000)}`,
        coop_slug: coop.slug,
        timestamp:
          new Date().toLocaleTimeString("en-US", {
            hour: "2-digit",
            minute: "2-digit",
          }) + " NST",
        member_id: member.member_id,
        member_name: member.name_en,
        transaction_type: txType,
        payment_channel: channel,
        amount_paisa: amountPaisa,
        reference_no: cleanRef,
        purpose: purpose.trim(),
        guarantor_role: "NONE",
        status: "COMMITTED",
      };

      const updated = addLiveTransaction(newTx);
      setLedgerTxs(updated);
      await syncBackendState();
      setLastReceipt(newTx);
      setReferenceNo(
        `${channel === "CASH" ? "CASH-VCH" : "NABIL-2026"}-${Math.floor(
          1000 + Math.random() * 9000
        )}`
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={`min-h-screen px-4 py-6 sm:px-6 ${BRAND_THEME.pageBg}`}>
      <div className="mx-auto max-w-6xl space-y-6">
        {/* TOP NAVY & GOLD COUNTER HEADER */}
        <section
          className={`flex flex-col justify-between gap-4 rounded-3xl border-2 border-[#C09840] p-6 text-white shadow-md md:flex-row md:items-center ${BRAND_THEME.heroGradient}`}
        >
          <div>
            <p className="text-xs font-extrabold tracking-wide text-[#E5D3A3] uppercase">
              {lang === "ne" ? coop.name_ne : coop.name_en} • TELLER COUNTER
            </p>
            <h1 className="mt-1 text-2xl font-extrabold text-white">
              {t(
                "टेलर नगद काउन्टर (बचत र भुक्तानी मात्र)",
                "Teller Cash Counter (Deposits & Withdrawals)"
              )}
            </h1>
            <p className="mt-0.5 text-sm font-semibold text-[#E5D3A3]">
              {t(
                "Maker-Checker सुरक्षा: कर्जा स्वीकृति, बैंक मिलान र दिन-अन्त्य क्लोज प्रबन्धकको लागि मात्र सुरक्षित छ।",
                "Maker-Checker separation: Loan approvals, bank recon & day-end close are restricted to Manager."
              )}
            </p>
          </div>

          <div className="inline-flex items-center gap-2 rounded-2xl border-2 border-[#C09840] bg-[#0C2641]/70 px-4 py-3 text-xs font-extrabold text-[#E5D3A3]">
            <Lock className="h-4 w-4 shrink-0 text-[#C09840]" />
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
            <p className="text-xs font-extrabold text-[#0C2641] uppercase">
              + {t("काउन्टर कुल जम्मा (Inflow)", "Shift Deposits (Inflow)")}
            </p>
            <p className="mt-2 text-2xl font-extrabold text-[#14532D]">
              + {formatNPR(totalInflowPaisa, lang)}
            </p>
          </div>

          <div
            className={`rounded-2xl border-2 p-4 ${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`}
          >
            <p className="text-xs font-extrabold text-[#0C2641] uppercase">
              - {t("काउन्टर कुल भुक्तानी (Outflow)", "Shift Withdrawals (Outflow)")}
            </p>
            <p className="mt-2 text-2xl font-extrabold text-[#991B1B]">
              - {formatNPR(totalOutflowPaisa, lang)}
            </p>
          </div>

          <div className="rounded-2xl border-2 border-[#C09840] bg-gradient-to-br from-[#FDF8EC] to-white p-4">
            <div className="flex items-center justify-between text-xs font-extrabold text-[#0C2641] uppercase">
              <span>{t("नगद कारोबार सीमा", "NRB Cash Cap")}</span>
              <Landmark className="h-4 w-4 text-[#C09840]" />
            </div>
            <p className="mt-2 text-2xl font-extrabold text-[#0C2641]">
              {formatNPR(50000000, lang)}
            </p>
            <p className="mt-0.5 text-xs font-bold text-neutral-700">
              {t(
                "माथि भएमा बैंक / ConnectIPS अनिवार्य",
                "Above cap requires Bank / ConnectIPS"
              )}
            </p>
          </div>
        </section>

        <DeviationTable
          flaggedFields={flaggedFields}
          summaryMessage={blockMessage}
          onDismiss={() => {
            setFlaggedFields([]);
            setBlockMessage("");
          }}
        />
        {blockMessage && flaggedFields.length === 0 && (
          <div
            role="alert"
            className={`rounded-2xl border-2 px-4 py-3 text-sm font-extrabold ${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder} ${FINANCE_THEME.debtText}`}
          >
            ⚠ {blockMessage}
          </div>
        )}

        <div className="grid gap-6 lg:grid-cols-12">
          {/* LEFT: FAST COUNTER ENTRY FORM */}
          <form
            onSubmit={handleSubmit}
            className="space-y-5 rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs lg:col-span-7"
          >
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
                    ? "border-[#0C2641] bg-[#14532D] text-white"
                    : "border-[#1F3D61]/30 bg-[#F8FAFC] text-[#0C2641] hover:border-[#15803D]"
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
                    ? "border-[#0C2641] bg-[#991B1B] text-white"
                    : "border-[#1F3D61]/30 bg-[#F8FAFC] text-[#0C2641] hover:border-[#B91C1C]"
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
                <label className="mb-1.5 block text-sm font-bold text-[#0C2641]">
                  {t("सदस्य नं. *", "Member ID *")}
                </label>
                <input
                  type="text"
                  list="teller-members-list"
                  required
                  value={memberId}
                  onChange={(e) => setMemberId(e.target.value.toUpperCase())}
                  className={`w-full rounded-xl border-2 bg-white px-3.5 py-2.5 font-mono text-sm font-extrabold text-[#0C2641] ${
                    matchedMember ? "border-[#15803D]" : "border-[#B91C1C]"
                  }`}
                />
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-bold text-[#0C2641]">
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

              {matchedMember && memberLiveBalances && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border-2 border-[#1F3D61]/25 bg-[#F8FAFC] px-4 py-2.5 text-xs font-extrabold sm:col-span-2">
                  <span className="text-[#0C2641]">
                    ✓ {localizeDigits(matchedMember.member_id, lang)} •{" "}
                    {localizeDigits(matchedMember.phone, lang)}
                  </span>
                  <span className="text-[#14532D]">
                    {t("उपलब्ध बचत:", "Available Savings:")} +{" "}
                    {formatNPR(memberLiveBalances.savingsPaisa, lang)}
                  </span>
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-sm font-bold text-[#0C2641]">
                  {t("रकम (रुपैयाँ NPR) *", "Amount (NPR) *")}
                </label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={amountNPR}
                  onChange={(e) => setAmountNPR(e.target.value)}
                  className={`w-full rounded-xl border-2 bg-white px-3.5 py-2.5 text-base font-extrabold text-[#0C2641] ${
                    isOverdraft ? "border-[#B91C1C]" : "border-[#1F3D61]/50"
                  }`}
                />
                {isOverdraft && memberLiveBalances ? (
                  <p className="mt-1 text-xs font-extrabold text-[#991B1B]">
                    ⚠ {t("पर्याप्त बचत छैन!", "Insufficient savings!")} (
                    {formatNPR(memberLiveBalances.savingsPaisa, lang)})
                  </p>
                ) : (
                  <p className="mt-1 text-xs font-bold text-[#14532D]">
                    {formatNPR(amountPaisa, lang)}
                  </p>
                )}
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-bold text-[#0C2641]">
                  {t("भुक्तानी माध्यम *", "Channel *")}
                </label>
                <select
                  value={channel}
                  onChange={(e) => setChannel(e.target.value as PaymentChannel)}
                  className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-3.5 py-2.5 text-sm font-bold text-[#0C2641]"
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
                <label className="mb-1.5 block text-sm font-bold text-[#0C2641]">
                  {t("भौचर / रसिद नं. *", "Voucher / Ref No. *")}
                </label>
                <input
                  type="text"
                  required
                  value={referenceNo}
                  onChange={(e) => setReferenceNo(e.target.value)}
                  className={`w-full rounded-xl border-2 bg-white px-3.5 py-2.5 font-mono text-sm font-bold text-[#0C2641] ${
                    isDuplicateRef ? "border-[#B91C1C]" : "border-[#1F3D61]/50"
                  }`}
                />
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-bold text-[#0C2641]">
                  {t("कैफियत *", "Remarks *")}
                </label>
                <input
                  type="text"
                  required
                  value={purpose}
                  onChange={(e) => setPurpose(e.target.value)}
                  className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-3.5 py-2.5 text-sm font-bold text-[#0C2641]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className={`flex w-full items-center justify-center gap-2 rounded-xl border-2 border-[#0C2641] py-3.5 text-base font-extrabold text-white transition disabled:opacity-50 ${
                txType === "DEPOSIT"
                  ? "bg-[#14532D] hover:bg-[#0D3B20]"
                  : "bg-[#991B1B] hover:bg-[#7F1D1D]"
              }`}
            >
              <ShieldCheck className="h-5 w-5" />
              {submitting
                ? t("जाँच हुँदैछ...", "Validating...")
                : txType === "DEPOSIT"
                ? t(
                    "बचत जम्मा गरी रसिद निकाल्नुहोस्",
                    "Post Deposit & Issue Receipt"
                  )
                : t(
                    "भुक्तानी गरी रसिद निकाल्नुहोस्",
                    "Post Withdrawal & Issue Receipt"
                  )}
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
                    className="inline-flex items-center gap-1 rounded-lg border-2 border-[#0C2641] bg-white px-2.5 py-1 text-xs font-extrabold text-[#0C2641] hover:bg-[#EEF3F9]"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    {t("प्रिन्ट", "Print")}
                  </button>
                </div>

                <div className="mt-3 space-y-1.5 text-xs font-bold text-[#0C2641]">
                  <p className="flex justify-between">
                    <span>{t("रसिद नं.:", "Receipt ID:")}</span>
                    <span className="font-mono">
                      {localizeDigits(lastReceipt.id, lang)}
                    </span>
                  </p>
                  <p className="flex justify-between">
                    <span>{t("सदस्य:", "Member:")}</span>
                    <span>
                      {lastReceipt.member_name} (
                      {localizeDigits(lastReceipt.member_id, lang)})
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
                      {formatNPR(lastReceipt.amount_paisa, lang)}
                    </span>
                  </p>
                  <p className="flex justify-between">
                    <span>{t("भौचर नं.:", "Ref No.:")}</span>
                    <span className="font-mono">
                      {localizeDigits(lastReceipt.reference_no, lang)}
                    </span>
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

            <div className="rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-5 shadow-xs">
              <h2 className="mb-3 text-base font-extrabold text-[#0C2641]">
                {t("हालैका काउन्टर कारोबारहरू", "Recent Counter Entries")}
              </h2>
              <div className="max-h-[360px] space-y-2.5 overflow-y-auto pr-1">
                {counterTxs.map((tx) => {
                  const isIn = tx.transaction_type === "DEPOSIT";
                  return (
                    <div
                      key={tx.id}
                      className="flex items-center justify-between gap-2 rounded-2xl border border-[#1F3D61]/25 bg-[#F8FAFC] px-3.5 py-2.5"
                    >
                      <div>
                        <p className="text-xs font-extrabold text-[#0C2641]">
                          {tx.member_name} ({localizeDigits(tx.member_id, lang)})
                        </p>
                        <p className="font-mono text-[11px] font-semibold text-neutral-700">
                          {localizeDigits(tx.reference_no, lang)} •{" "}
                          {localizeDigits(tx.timestamp, lang)}
                        </p>
                      </div>
                      <span
                        className={`text-sm font-extrabold ${
                          isIn ? "text-[#14532D]" : "text-[#991B1B]"
                        }`}
                      >
                        {isIn ? "+" : "-"} {formatNPR(tx.amount_paisa, lang)}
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
