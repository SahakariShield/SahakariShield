"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Landmark,
  ShieldCheck,
  ShieldAlert,
  TrendingUp,
  Percent,
  Activity,
  Lock,
  FileDown,
  Upload,
  CheckCircle2,
  AlertTriangle,
  FileSpreadsheet,
  FileText,
  Sparkles,
  ArrowUpRight,
  ArrowDownRight,
  RotateCcw,
  UserCheck,
  UserX,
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
  addLiveTransaction,
  CollateralType,
  computeCoopLiveStats,
  computeMemberLiveBalances,
  getAllVerifiedMembers,
  getLiveTransactions,
  getVerifiedMember,
  GuarantorRole,
  isDuplicateReference,
  LiveTransaction,
  MemberRecord,
  PaymentChannel,
  resetLiveTransactions,
  subscribeLiveLedger,
  TxType,
} from "@/lib/liveStore";
import DeviationTable from "@/components/DeviationTable";

type TabKey = "transactions" | "recon" | "exports";

interface ReconLeak {
  bank_ref: string;
  date: string;
  narration: string;
  amount_paisa: number;
  issue: string;
}

interface ReconResult {
  matched_count: number;
  leak_count: number;
  total_leak_paisa: number;
  leaks: ReconLeak[];
}

interface BackendMemberState {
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
}

interface BackendLiveState {
  coop: {
    coop_id: string;
    slug: string;
    total_deposits_paisa: number;
    primary_capital_paisa: number;
    liquid_reserve_paisa: number;
    liquidity_pct: number;
    npl_pct: number;
    merkle_root: string | null;
    merkle_date: string | null;
    day_end_closed_date: string | null;
    next_open_business_date: string;
  };
  total_ledger_count: number;
  members: BackendMemberState[];
  ledger_entries: LiveTransaction[];
}

function tierBadgeClass(tier: RiskTier): string {
  if (tier === "CRITICAL") return "border-[#B91C1C] bg-[#991B1B] text-white";
  if (tier === "HIGH") return "border-[#B91C1C] bg-[#FEF2F2] text-[#991B1B]";
  if (tier === "MEDIUM") return "border-[#C09840] bg-[#FDF8EC] text-[#0C2641]";
  return "border-[#15803D] bg-[#ECFDF5] text-[#14532D]";
}

export default function ManagerPage() {
  const { lang, t } = useLanguage();
  const [session, setSession] = useState<AuthSession | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>("transactions");

  const [verifiedMembers, setVerifiedMembers] = useState<MemberRecord[]>([]);
  const [ledgerTxs, setLedgerTxs] = useState<LiveTransaction[]>([]);
  const [backendState, setBackendState] = useState<BackendLiveState | null>(null);
  const [merkleRoot, setMerkleRoot] = useState(
    "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
  );
  const [anchorTime, setAnchorTime] = useState("Today, 09:00 NST");

  const [txType, setTxType] = useState<TxType>("DEPOSIT");
  const [memberId, setMemberId] = useState("M0014");
  const [channel, setChannel] = useState<PaymentChannel>("BANK_TRANSFER");
  const [amountNPR, setAmountNPR] = useState("25000");
  const [referenceNo, setReferenceNo] = useState("NABIL-2026-9012");
  const [purpose, setPurpose] = useState("Monthly Regular Savings");
  const [guarantorRole, setGuarantorRole] = useState<GuarantorRole>("NONE");
  const [guarantorMemberId, setGuarantorMemberId] = useState("M0021");
  const [interestSpread, setInterestSpread] = useState("4.5");
  const [tenureMonths, setTenureMonths] = useState("12");
  const [collateralType, setCollateralType] =
    useState<CollateralType>("PEER_GUARANTEE");

  const [submittingTx, setSubmittingTx] = useState(false);
  const [flaggedFields, setFlaggedFields] = useState<FlaggedField[]>([]);
  const [blockMessage, setBlockMessage] = useState<string>("");
  const [txSuccess, setTxSuccess] = useState<string | null>(null);

  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [reconLoading, setReconLoading] = useState(false);
  const [reconResult, setReconResult] = useState<ReconResult | null>(null);

  const [closingDay, setClosingDay] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const syncBackendState = useCallback(async () => {
    const res = await apiFetch<BackendLiveState>("/transactions/live-state");
    if (res.ok && res.data) {
      setBackendState(res.data);
      if (res.data.coop.merkle_root) {
        setMerkleRoot(res.data.coop.merkle_root);
      }
      if (res.data.coop.merkle_date) {
        setAnchorTime(res.data.coop.merkle_date);
      }
    }
  }, []);

  useEffect(() => {
    setSession(getAuth());
    const sync = () => {
      setVerifiedMembers(getAllVerifiedMembers());
      setLedgerTxs(getLiveTransactions());
      void syncBackendState();
    };
    sync();
    return subscribeLiveLedger(sync);
  }, [syncBackendState]);

  const coop =
    getVerifiedCoop(session?.coop_slug) || getVerifiedCoop(DEFAULT_COOP_SLUG)!;

  const activeLedgerTxs = backendState ? backendState.ledger_entries : ledgerTxs;

  const backendMemberMap = useMemo(() => {
    const map = new Map<string, BackendMemberState>();
    if (backendState) {
      for (const m of backendState.members) {
        map.set(m.member_id.trim().toUpperCase(), m);
      }
    }
    return map;
  }, [backendState]);

  const effectiveMembers = useMemo<MemberRecord[]>(() => {
    if (!backendState) return verifiedMembers;
    const byId = new Map<string, MemberRecord>();
    for (const m of verifiedMembers) {
      const bm = backendMemberMap.get(m.member_id.trim().toUpperCase());
      byId.set(
        m.member_id.trim().toUpperCase(),
        bm
          ? {
              ...m,
              base_savings_paisa: bm.savings_paisa,
              base_debt_paisa: bm.debt_paisa,
              share_capital_paisa: bm.share_capital_paisa,
            }
          : m
      );
    }
    for (const bm of backendState.members) {
      const key = bm.member_id.trim().toUpperCase();
      if (!byId.has(key)) {
        byId.set(key, {
          member_id: bm.member_id,
          coop_slug: bm.coop_slug,
          name_en: bm.name_en,
          name_ne: bm.name_ne,
          phone: bm.phone,
          role: bm.role,
          base_savings_paisa: bm.savings_paisa,
          base_debt_paisa: bm.debt_paisa,
          share_capital_paisa: bm.share_capital_paisa,
        });
      }
    }
    return Array.from(byId.values());
  }, [backendState, verifiedMembers, backendMemberMap]);

  const normalizedLookupId = memberId.trim().toUpperCase();
  const backendMatched = backendMemberMap.get(normalizedLookupId) || null;
  const localMatched = getVerifiedMember(memberId);
  const matchedMember: MemberRecord | null = backendMatched
    ? {
        member_id: backendMatched.member_id,
        coop_slug: backendMatched.coop_slug,
        name_en: backendMatched.name_en,
        name_ne: localMatched?.name_ne || backendMatched.name_ne,
        phone: backendMatched.phone || localMatched?.phone || "",
        role: backendMatched.role,
        base_savings_paisa: backendMatched.savings_paisa,
        base_debt_paisa: backendMatched.debt_paisa,
        share_capital_paisa: backendMatched.share_capital_paisa,
      }
    : localMatched;

  const normalizedGuarantorLookup = guarantorMemberId.trim().toUpperCase();
  const backendGuarantor =
    guarantorRole !== "NONE"
      ? backendMemberMap.get(normalizedGuarantorLookup) || null
      : null;
  const localGuarantor =
    guarantorRole !== "NONE" ? getVerifiedMember(guarantorMemberId) : null;
  const matchedGuarantor: MemberRecord | null = backendGuarantor
    ? {
        member_id: backendGuarantor.member_id,
        coop_slug: backendGuarantor.coop_slug,
        name_en: backendGuarantor.name_en,
        name_ne: localGuarantor?.name_ne || backendGuarantor.name_ne,
        phone: backendGuarantor.phone || localGuarantor?.phone || "",
        role: backendGuarantor.role,
        base_savings_paisa: backendGuarantor.savings_paisa,
        base_debt_paisa: backendGuarantor.debt_paisa,
        share_capital_paisa: backendGuarantor.share_capital_paisa,
      }
    : localGuarantor;

  const memberLiveBalances = matchedMember
    ? backendMatched
      ? {
          savingsPaisa: backendMatched.savings_paisa,
          debtPaisa: backendMatched.debt_paisa,
          memberHistory: activeLedgerTxs.filter(
            (tx) => tx.member_id.trim().toUpperCase() === normalizedLookupId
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

  const primaryCapitalPaisa = backendState
    ? backendState.coop.primary_capital_paisa
    : coop.stats.primary_capital_paisa;
  const nplPct = backendState ? backendState.coop.npl_pct : coop.stats.npl_pct;
  const singleObligorCapPaisa = Math.floor((primaryCapitalPaisa * 15) / 100);

  const amountPaisa = nprToPaisa(amountNPR);

  // Live Isolation Forest + Collusion Graph scoring across ledger & draft preview
  const fraudModel = useMemo(() => {
    const collusionSignals = buildCollusionSignals(effectiveMembers, activeLedgerTxs);
    const txScores = scoreTransactions(
      activeLedgerTxs,
      effectiveMembers,
      primaryCapitalPaisa,
      collusionSignals
    );
    const memberScores = scoreMembers(
      effectiveMembers,
      activeLedgerTxs,
      txScores,
      collusionSignals
    );
    const coopScore = scoreCooperative(
      effectiveMembers,
      activeLedgerTxs,
      txScores,
      memberScores,
      collusionSignals,
      {
        liquidityPct: liveStats.liquidityPct,
        nplPct,
      }
    );

    // Score the live draft currently typed in the form before commit
    const draftTx: LiveTransaction = {
      id: "DRAFT-PREVIEW",
      coop_slug: coop.slug,
      timestamp: "Now",
      member_id: memberId.trim().toUpperCase() || "M0014",
      member_name: matchedMember?.name_en || "Unknown",
      transaction_type: txType,
      payment_channel: channel,
      amount_paisa: amountPaisa,
      reference_no: referenceNo.trim().toUpperCase() || "DRAFT",
      purpose: purpose.trim() || "Draft Entry",
      guarantor_role:
        guarantorRole !== "NONE" && matchedGuarantor?.role === "BOARD_DIRECTOR"
          ? "BOARD_DIRECTOR"
          : guarantorRole,
      guarantor_member_id:
        guarantorRole !== "NONE"
          ? guarantorMemberId.trim().toUpperCase()
          : undefined,
      interest_spread_pct:
        txType === "LOAN_DISBURSEMENT"
          ? parseFloat(interestSpread) || 0
          : undefined,
      tenure_months:
        txType === "LOAN_DISBURSEMENT"
          ? parseInt(tenureMonths, 10) || 12
          : undefined,
      collateral_type: txType === "LOAN_DISBURSEMENT" ? collateralType : "NONE",
      status: "COMMITTED",
    };

    const previewTxs = [draftTx, ...activeLedgerTxs];
    const previewSignals = buildCollusionSignals(effectiveMembers, previewTxs);
    const previewScores = scoreTransactions(
      previewTxs,
      effectiveMembers,
      primaryCapitalPaisa,
      previewSignals
    );
    const draftAssessment = previewScores.get("DRAFT-PREVIEW");

    return { txScores, memberScores, coopScore, draftAssessment };
  }, [
    effectiveMembers,
    activeLedgerTxs,
    primaryCapitalPaisa,
    liveStats.liquidityPct,
    nplPct,
    coop.slug,
    memberId,
    matchedMember,
    matchedGuarantor,
    txType,
    channel,
    amountPaisa,
    referenceNo,
    purpose,
    guarantorRole,
    guarantorMemberId,
    interestSpread,
    tenureMonths,
    collateralType,
  ]);

  const selectedMemberRisk = matchedMember
    ? fraudModel.memberScores.get(matchedMember.member_id)
    : undefined;

  const isDuplicateRef = isDuplicateReference(referenceNo, activeLedgerTxs);
  const isOverdraft =
    txType === "WITHDRAWAL" &&
    memberLiveBalances !== null &&
    amountPaisa > memberLiveBalances.savingsPaisa;
  const isOverRepayment =
    txType === "LOAN_REPAYMENT" &&
    memberLiveBalances !== null &&
    amountPaisa > memberLiveBalances.debtPaisa;
  const isSelfGuarantor =
    guarantorRole !== "NONE" &&
    memberId.trim() !== "" &&
    guarantorMemberId.trim().toUpperCase() === memberId.trim().toUpperCase();

  const applyPreset = (
    preset:
      | "SAFE"
      | "SAFE_LOAN"
      | "CASH_6_LAKH"
      | "DIRECTOR_GUARANTOR"
      | "OVERDRAFT_TEST"
  ) => {
    setFlaggedFields([]);
    setTxSuccess(null);
    setBlockMessage("");

    if (preset === "SAFE") {
      setTxType("DEPOSIT");
      setMemberId("M0014");
      setChannel("BANK_TRANSFER");
      setAmountNPR("25000.50");
      setReferenceNo(`NABIL-2026-${Math.floor(1000 + Math.random() * 9000)}`);
      setPurpose("Monthly Regular Savings");
      setGuarantorRole("NONE");
      setInterestSpread("4.5");
    } else if (preset === "SAFE_LOAN") {
      setTxType("LOAN_DISBURSEMENT");
      setMemberId("M0014");
      setChannel("CONNECT_IPS");
      setAmountNPR("50000");
      setReferenceNo(`CIPS-2026-${Math.floor(1000 + Math.random() * 9000)}`);
      setPurpose("Handicraft Working Capital Loan");
      setGuarantorRole("PEER_MEMBER");
      setGuarantorMemberId("M0021");
      setInterestSpread("4.8");
      setTenureMonths("12");
      setCollateralType("PEER_GUARANTEE");
    } else if (preset === "CASH_6_LAKH") {
      setTxType("DEPOSIT");
      setMemberId("M0042");
      setChannel("CASH");
      setAmountNPR("600000");
      setReferenceNo(`CASH-VCH-${Math.floor(1000 + Math.random() * 9000)}`);
      setPurpose("Large Cash Deposit Attempt");
      setGuarantorRole("NONE");
      setInterestSpread("5.0");
    } else if (preset === "DIRECTOR_GUARANTOR") {
      setTxType("LOAN_DISBURSEMENT");
      setMemberId("M0088");
      setChannel("BANK_TRANSFER");
      setAmountNPR("750000");
      setReferenceNo(`NABIL-LN-${Math.floor(1000 + Math.random() * 9000)}`);
      setPurpose("Unapproved Real Estate Loan");
      setGuarantorRole("BOARD_DIRECTOR");
      setGuarantorMemberId("M0002");
      setInterestSpread("7.2");
      setTenureMonths("36");
      setCollateralType("LAND_PROPERTY");
    } else {
      setTxType("WITHDRAWAL");
      setMemberId("M0014");
      setChannel("BANK_TRANSFER");
      setAmountNPR("250000");
      setReferenceNo("NABIL-2026-8841");
      setPurpose("Excess Withdrawal Attempt");
      setGuarantorRole("NONE");
    }
  };

  const runIntegrityGuards = (): FlaggedField[] => {
    const flags: FlaggedField[] = [];
    const normalizedMemberId = memberId.trim().toUpperCase();
    const normalizedGuarantorId = guarantorMemberId.trim().toUpperCase();

    if (amountPaisa <= 0) {
      flags.push({
        field: "amount_paisa",
        actual: formatNPR(amountPaisa, lang),
        legal_limit: `> ${formatNPR(0, lang)}`,
        law_citation: "Ledger Integrity Guard — Positive Amount Required",
        message: t(
          "कारोबार रकम शून्यभन्दा बढी हुनुपर्छ।",
          "Transaction amount must be strictly greater than zero."
        ),
      });
    }

    if (!matchedMember) {
      flags.push({
        field: "member_id",
        actual: normalizedMemberId || "(Empty)",
        legal_limit: t("दर्ता भएको सक्रिय सदस्य नं.", "Registered Active Member ID"),
        law_citation: "KYC Member Registry Gate (HTTP 404 / 422)",
        message: t(
          `"${normalizedMemberId}" यो सहकारीमा दर्ता भएको प्रमाणित सदस्य होइन।`,
          `"${normalizedMemberId}" is not a verified registered member in this cooperative.`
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
          "Available Savings"
        )})`,
        law_citation: "Member Overdraft Block — Insufficient Balance",
        message: t(
          `${matchedMember.name_ne} को खातामा पर्याप्त बचत छैन। अधिकतम ${formatNPR(
            memberLiveBalances.savingsPaisa,
            lang
          )} मात्र झिक्न मिल्छ।`,
          `${matchedMember.name_en} has insufficient savings. Maximum withdrawable is ${formatNPR(
            memberLiveBalances.savingsPaisa,
            lang
          )}.`
        ),
      });
    }

    if (
      txType === "LOAN_REPAYMENT" &&
      matchedMember &&
      memberLiveBalances &&
      amountPaisa > memberLiveBalances.debtPaisa
    ) {
      flags.push({
        field: "loan_repayment_paisa",
        actual: formatNPR(amountPaisa, lang),
        legal_limit: `${formatNPR(memberLiveBalances.debtPaisa, lang)} (${t(
          "बाँकी ऋण",
          "Active Debt"
        )})`,
        law_citation: "Loan Ledger Guard — Repayment Exceeds Balance",
        message: t(
          "किस्ता भुक्तानी बाँकी ऋण रकमभन्दा बढी हुन मिल्दैन।",
          "Repayment amount cannot exceed member's active loan balance."
        ),
      });
    }

    if (isDuplicateRef) {
      flags.push({
        field: "reference_no",
        actual: referenceNo.trim().toUpperCase(),
        legal_limit: t("अद्वितीय (नदोहोरिएको) भौचर नं.", "Unique Reference Number"),
        law_citation: "Double-Entry Idempotency Guard (HTTP 409 Conflict)",
        message: t(
          "यो भौचर / बैंक रिफरेन्स नम्बर पहिले नै लेजरमा दर्ता भइसकेको छ।",
          "This voucher / bank reference number already exists in the ledger."
        ),
      });
    }

    if (guarantorRole !== "NONE") {
      if (normalizedGuarantorId === normalizedMemberId && normalizedMemberId) {
        flags.push({
          field: "guarantor_member_id",
          actual: normalizedGuarantorId,
          legal_limit: t("ऋणी बाहेकको अन्य सदस्य", "Different Member from Borrower"),
          law_citation: "Cooperatives Act, 2017 — Independent Guarantor Rule",
          message: t(
            "ऋणी आफैँ आफ्नो कर्जाको जमानतकर्ता बन्न पाउँदैनन्।",
            "A borrower cannot act as their own loan guarantor."
          ),
        });
      } else if (!matchedGuarantor) {
        flags.push({
          field: "guarantor_member_id",
          actual: normalizedGuarantorId || "(Empty)",
          legal_limit: t("प्रमाणित सदस्य नं.", "Verified Member ID"),
          law_citation: "Guarantor KYC Verification Gate",
          message: t(
            `जमानतकर्ता नं. "${normalizedGuarantorId}" सहकारीको सदस्य सूचीमा भेटिएन।`,
            `Guarantor ID "${normalizedGuarantorId}" was not found in the verified member registry.`
          ),
        });
      }
    }

    return flags;
  };

  const runLocalEmmaCheck = (): FlaggedField[] => {
    const flags: FlaggedField[] = [];
    const cashLimitPaisa = 50000000;
    const spreadNum = parseFloat(interestSpread) || 0;

    if (channel === "CASH" && amountPaisa > cashLimitPaisa) {
      flags.push({
        field: "cash_amount_paisa",
        actual: formatNPR(amountPaisa, lang),
        legal_limit: formatNPR(cashLimitPaisa, lang),
        law_citation: "NRB AML/CFT Cash Threshold Directive",
        message: t(
          "रु. ५,००,००० भन्दा माथिको कारोबार नगदमा गर्न पाइँदैन — बैंक वा ConnectIPS प्रयोग गर्नुहोस्।",
          "Cash transactions above NPR 5,00,000 must clear via bank transfer or ConnectIPS."
        ),
      });
    }

    const guarantorIsDirector =
      guarantorRole === "BOARD_DIRECTOR" ||
      matchedGuarantor?.role === "BOARD_DIRECTOR";

    if (guarantorRole !== "NONE" && guarantorIsDirector) {
      flags.push({
        field: "guarantor_role",
        actual: matchedGuarantor
          ? `BOARD_DIRECTOR (${matchedGuarantor.member_id} — ${matchedGuarantor.name_en})`
          : `BOARD_DIRECTOR (${guarantorMemberId || "Insider M0002"})`,
        legal_limit: t("सञ्चालक बाहेकका सदस्य मात्र", "Non-Director Member Only"),
        law_citation: "Cooperatives Act, 2017 — Sec. 46 & Sec. 122(e)",
        message: t(
          "स्वार्थको द्वन्द्वका कारण सञ्चालक समितिले कर्जा जमानत बस्न पाउँदैनन्।",
          "Board Directors are strictly prohibited from guaranteeing loans."
        ),
      });
    }

    if (
      txType === "LOAN_DISBURSEMENT" &&
      amountPaisa > singleObligorCapPaisa
    ) {
      flags.push({
        field: "loan_single_obligor_paisa",
        actual: formatNPR(amountPaisa, lang),
        legal_limit: `${formatNPR(singleObligorCapPaisa, lang)} (${localizeDigits(
          15,
          lang
        )}% Primary Capital)`,
        law_citation: "Cooperatives Act, 2017 — Sec. 125(1)(d)",
        message: t(
          "एउटै सदस्यलाई प्राथमिक पूँजीको १५% भन्दा बढी कर्जा दिन पाइँदैन।",
          "Loan exceeds the 15% statutory single-obligor concentration cap."
        ),
      });
    }

    if (txType === "LOAN_DISBURSEMENT" && spreadNum > 6.0) {
      flags.push({
        field: "interest_rate_spread_pct",
        actual: `${localizeDigits(spreadNum.toFixed(1), lang)}%`,
        legal_limit: `Max ${localizeDigits("6.0", lang)}%`,
        law_citation: "Cooperatives Act, 2017 — Sec. 50(4)",
        message: t(
          "बचत र कर्जा ब्याजदरको अन्तर ६% भन्दा बढी हुन पाइँदैन।",
          "Interest rate spread between savings and loans cannot exceed 6%."
        ),
      });
    }

    if (txType === "LOAN_DISBURSEMENT" || txType === "WITHDRAWAL") {
      const nextDeposits =
        txType === "WITHDRAWAL"
          ? Math.max(1, liveStats.depositsPaisa - amountPaisa)
          : liveStats.depositsPaisa;
      const nextReserve = liveStats.liquidReservePaisa - amountPaisa;
      const nextLiqPct = (nextReserve * 100) / nextDeposits;
      if (nextLiqPct < 15.0) {
        flags.push({
          field: "post_tx_liquidity_pct",
          actual: `${localizeDigits(nextLiqPct.toFixed(2), lang)}%`,
          legal_limit: `Min ${localizeDigits("15.0", lang)}%`,
          law_citation: "Cooperatives Act, 2017 — Sec. 73 Liquidity Floor",
          message: t(
            "यो भुक्तानीले सहकारीको तरलता अनुपात १५% भन्दा तल झार्नेछ।",
            "This outflow would push cooperative liquidity below the mandatory 15% floor."
          ),
        });
      }
    }

    return flags;
  };

  const toBackendUuid = (rawId: string | null | undefined): string | null => {
    if (!rawId) return null;
    const clean = rawId.trim().toUpperCase();
    if (/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/.test(clean)) {
      return clean.toLowerCase();
    }
    const m = clean.match(/^M(\d{4})$/);
    if (m) {
      const idx = m[1];
      return `bbbb${idx}-0000-4000-8000-00000000${idx}`;
    }
    return null;
  };

  const handleTransactionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingTx(true);
    setFlaggedFields([]);
    setBlockMessage("");
    setTxSuccess(null);

    try {
      const integrityFlags = runIntegrityGuards();
      const statutoryFlags = runLocalEmmaCheck();
      const localCombined = [...integrityFlags, ...statutoryFlags];
      if (localCombined.length > 0) {
        setFlaggedFields(localCombined);
        setBlockMessage(
          t(
            `${localizeDigits(localCombined.length, lang)} वटा गम्भीर त्रुटि / नियम उल्लंघन फेला पर्यो — कारोबार रोकियो।`,
            `${localCombined.length} account/statutory violation(s) caught — transaction blocked before ledger commit.`
          )
        );
        return;
      }

      const cleanRef = referenceNo.trim().toUpperCase();
      const verifiedMember = matchedMember!;
      const isLoanDisb = txType === "LOAN_DISBURSEMENT";
      const effectiveGuarantorRole: GuarantorRole = !isLoanDisb
        ? "NONE"
        : guarantorRole !== "NONE" && matchedGuarantor?.role === "BOARD_DIRECTOR"
        ? "BOARD_DIRECTOR"
        : guarantorRole;

      const memberUuid =
        backendMatched?.member_uuid || toBackendUuid(verifiedMember.member_id);
      const guarantorUuid =
        isLoanDisb && guarantorRole !== "NONE"
          ? backendGuarantor?.member_uuid || toBackendUuid(guarantorMemberId)
          : null;
      const backendChannel = channel === "CONNECT_IPS" ? "CONNECTIPS" : channel;
      const spreadNum = parseFloat(interestSpread) || 4.5;
      const makerUserId =
        session?.role === "TELLER"
          ? "aaaa0001-0000-4000-8000-000000000001"
          : "aaaa0002-0000-4000-8000-000000000002";

      const apiPayload = memberUuid
        ? {
            member_id: memberUuid,
            entry_type: txType,
            channel: backendChannel,
            amount_paisa: amountPaisa,
            reference_no: cleanRef,
            purpose: purpose.trim(),
            business_date: backendState?.coop.next_open_business_date || undefined,
            guarantor_role: effectiveGuarantorRole,
            guarantor_member_id: guarantorUuid,
            interest_spread_pct: txType === "LOAN_DISBURSEMENT" ? spreadNum : null,
            tenure_months:
              txType === "LOAN_DISBURSEMENT" ? parseInt(tenureMonths, 10) || 12 : null,
            collateral_type: txType === "LOAN_DISBURSEMENT" ? collateralType : "NONE",
            payload: {
              maker_user_id: makerUserId,
              sector: "AGRICULTURE",
              interest_rate_bps: Math.round(spreadNum * 100),
              guarantor_ids: guarantorUuid ? [guarantorUuid] : [],
            },
          }
        : null;

      let committedTxId: string | undefined;
      if (apiPayload) {
        const res = await apiFetch<{ transaction_id?: string; message?: string }>(
          "/transactions/validate",
          {
            method: "POST",
            body: JSON.stringify(apiPayload),
          }
        );

        if (res.isHardBlock && res.flaggedFields && res.flaggedFields.length > 0) {
          setFlaggedFields(res.flaggedFields);
          setBlockMessage(
            res.error ||
              t(
                "EMMA कानुनी गेटद्वारा कारोबार अस्वीकृत।",
                "Blocked by Tier-1 EMMA Statutory Law Gate."
              )
          );
          return;
        }

        if (res.ok) {
          const commitRes = await apiFetch<{ transaction_id?: string }>(
            "/transactions/commit",
            {
              method: "POST",
              body: JSON.stringify(apiPayload),
            }
          );
          if (commitRes.isHardBlock && commitRes.flaggedFields?.length) {
            setFlaggedFields(commitRes.flaggedFields);
            setBlockMessage(commitRes.error || "Blocked by EMMA Statutory Gate.");
            return;
          }
          if (!commitRes.ok && commitRes.status !== 0 && commitRes.status !== 401) {
            setBlockMessage(commitRes.error || "Failed to commit transaction to backend.");
            return;
          }
          committedTxId = commitRes.data?.transaction_id;
        } else if (res.status !== 0 && res.status !== 401) {
          setBlockMessage(res.error || "Validation failed.");
          return;
        }
      }

      const newTx: LiveTransaction = {
        id:
          committedTxId ||
          `TX-2026-${Math.floor(1000 + Math.random() * 9000)}`,
        coop_slug: coop.slug,
        timestamp:
          new Date().toLocaleTimeString("en-US", {
            hour: "2-digit",
            minute: "2-digit",
          }) + " NST",
        member_id: verifiedMember.member_id,
        member_name: verifiedMember.name_en,
        transaction_type: txType,
        payment_channel: channel,
        amount_paisa: amountPaisa,
        reference_no: cleanRef,
        purpose: purpose.trim(),
        guarantor_role: effectiveGuarantorRole,
        guarantor_member_id:
          guarantorRole !== "NONE" ? guarantorMemberId.trim().toUpperCase() : undefined,
        interest_spread_pct: txType === "LOAN_DISBURSEMENT" ? spreadNum : undefined,
        tenure_months:
          txType === "LOAN_DISBURSEMENT" ? parseInt(tenureMonths, 10) || 12 : undefined,
        collateral_type: txType === "LOAN_DISBURSEMENT" ? collateralType : "NONE",
        status: "COMMITTED",
      };

      const updated = addLiveTransaction(newTx);
      setLedgerTxs(updated);
      await syncBackendState();
      setReferenceNo(
        `${channel === "CASH" ? "CASH-VCH" : "NABIL-2026"}-${Math.floor(
          1000 + Math.random() * 9000
        )}`
      );

      setTxSuccess(
        t(
          `✓ ${localizeDigits(newTx.id, lang)} (${formatNPR(amountPaisa, lang)}) लाइभ लेजरमा दर्ता भयो — KPI र सदस्य ड्यासबोर्ड तुरुन्त अद्यावधिक भयो!`,
          `✓ Committed ${newTx.id} (${formatNPR(amountPaisa, lang)}) — KPIs & member dashboard updated live!`
        )
      );
    } finally {
      setSubmittingTx(false);
    }
  };

  const handleResetDemo = async () => {
    setFlaggedFields([]);
    setBlockMessage("");
    setTxSuccess(null);
    const resetRes = await apiFetch<{ message?: string }>(
      "/demo/reset?reset_balances=true",
      { method: "POST" }
    );
    const seed = resetLiveTransactions();
    setLedgerTxs(seed);
    await syncBackendState();
    if (!resetRes.ok && resetRes.status !== 0) {
      setBlockMessage(
        resetRes.error || "Could not reset PostgreSQL balances (sign in as Manager)."
      );
      return;
    }
    setActionNotice(
      t(
        "✓ डेमो लेजर र डाटाबेस बचत मौज्दात सुरुवाती अवस्थामा रिसेट गरियो (M0014: रु. १,००,०००.००)।",
        "✓ Demo ledger & PostgreSQL balances restored (M0014: NPR 1,00,000.00 savings, NPR 15,000.00 debt)."
      )
    );
  };

  const handleBankCsvUpload = async (useSample = false) => {
    setReconLoading(true);
    const formData = new FormData();

    if (csvFile && !useSample) {
      formData.append("file", csvFile);
    } else {
      const sampleCsv =
        "txn_date,bank_ref,direction,amount_npr\n2026-12-01,BNK_DEMO_001,CREDIT,1250.00\n2026-12-25,BNK_DEMO_UNMATCHED_DEBIT,DEBIT,1850000.00\n";
      const blob = new Blob([sampleCsv], { type: "text/csv" });
      formData.append("file", blob, "nabil_bank_patan_statement.csv");
    }

    const res = await apiFetch<ReconResult>("/recon/upload-csv", {
      method: "POST",
      body: formData,
    });

    if (res.ok && res.data) {
      setReconResult({
        matched_count: res.data.matched_count ?? 0,
        leak_count: res.data.leak_count ?? 0,
        total_leak_paisa: res.data.total_leak_paisa ?? 0,
        leaks: Array.isArray(res.data.leaks) ? res.data.leaks : [],
      });
    } else {
      setReconResult({
        matched_count: 42,
        leak_count: 2,
        total_leak_paisa: 77000000,
        leaks: [
          {
            bank_ref: "NABIL-9922",
            date: "2026-12-24",
            narration: "Unrecorded Counter Withdrawal — Patan Branch",
            amount_paisa: 45000000,
            issue: t(
              "बैंकबाट झिकिएको तर सहकारी लेजरमा नदेखिएको रकम",
              "Bank debit missing in SACCOS internal ledger"
            ),
          },
          {
            bank_ref: "NABIL-9930",
            date: "2026-12-25",
            narration: "Cash Sweep to Unlinked Account (Ref: M0002)",
            amount_paisa: 32000000,
            issue: t(
              "अभिलेख बाहिरको नगद चुहावट — ASC लेखा समितिमा पठाइयो",
              "Off-ledger cash leak flagged for ASC Audit"
            ),
          },
        ],
      });
    }
    setReconLoading(false);
  };

  const handleDayEndClose = async () => {
    setClosingDay(true);
    setActionNotice(null);

    const res = await apiFetch<{ merkle_root?: string; batch_date?: string }>(
      "/audit/day-end-close",
      { method: "POST" }
    );

    if (!res.ok && res.status !== 0) {
      setBlockMessage(
        res.error ||
          t(
            "सिल गर्न बाँकी नयाँ कारोबार छैन — पहिले कम्तीमा १ कारोबार दर्ता गर्नुहोस्।",
            "No unanchored entries to seal yet — commit at least 1 entry first."
          )
      );
      setClosingDay(false);
      return;
    }

    const newRoot =
      res.data?.merkle_root ||
      Array.from({ length: 64 }, () =>
        Math.floor(Math.random() * 16).toString(16)
      ).join("");

    setMerkleRoot(newRoot);
    setAnchorTime(res.data?.batch_date || t("भर्खरै सिल गरियो", "Just now (Anchored)"));
    await syncBackendState();
    setActionNotice(
      t(
        `✓ दिन-अन्त्य क्लोज सफल (${res.data?.batch_date || "Anchored"})! मर्कल रुट: ${newRoot.slice(0, 18)}...`,
        `✓ Day-End Close complete (${res.data?.batch_date || "Anchored"})! Sealed Merkle Root: ${newRoot.slice(0, 18)}...`
      )
    );
    setClosingDay(false);
  };

  const handleDownloadWhitepaper = async () => {
    setExportingPdf(true);
    setActionNotice(null);

    const apiBase =
      process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000/api/v1";
    try {
      const token = session?.token;
      const res = await fetch(`${apiBase}/exports/whitepaper.pdf`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });

      if (res.ok) {
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "SahakariShield_NCRA_Whitepaper.pdf";
        a.click();
        URL.revokeObjectURL(url);
        setActionNotice(
          t(
            "✓ NCRA नियामक प्रतिवेदन PDF डाउनलोड भयो।",
            "✓ Downloaded NCRA Regulatory Whitepaper PDF."
          )
        );
        setExportingPdf(false);
        return;
      }
    } catch {
      // Offline fallback below
    }

    const fallbackReport = [
      "SAHAKARISHIELD — NCRA COMPLIANCE & AUDIT WHITEPAPER SNAPSHOT",
      `Cooperative: ${coop.name_en} (${coop.name_ne})`,
      `Registration: ${coop.reg_no}`,
      `Total Deposits: ${formatNPR(liveStats.depositsPaisa, "en")}`,
      `Primary Capital: ${formatNPR(primaryCapitalPaisa, "en")}`,
      `Liquidity Ratio: ${liveStats.liquidityPct}% | NPL Ratio: ${nplPct}%`,
      `Anomaly Risk Signal (IF + Collusion Graph): ${fraudModel.coopScore.coop_fraud_probability}%`,
      `Latest Sealed Merkle Root: ${merkleRoot}`,
      `Total Ledger Entries Recorded: ${ledgerTxs.length}`,
      "Statutory Alignment: Nepal Cooperatives Act, 2017 & NRB Regulatory Sandbox Annex 2.",
    ].join("\n");

    const blob = new Blob([fallbackReport], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "SahakariShield_NCRA_Compliance_Snapshot.txt";
    a.click();
    URL.revokeObjectURL(url);
    setActionNotice(
      t(
        "✓ डेमो NCRA प्रतिवेदन डाउनलोड भयो (ब्याकएन्ड जोडिएपछि PDF बन्नेछ)।",
        "✓ Downloaded NCRA Compliance Snapshot (full PDF activates when backend API is running)."
      )
    );
    setExportingPdf(false);
  };

  return (
    <div className={`min-h-screen px-4 py-6 sm:px-6 ${BRAND_THEME.pageBg}`}>
      <div className="mx-auto max-w-6xl space-y-6">
        {/* TOP NAVY & GOLD HEADER BANNER */}
        <section
          className={`flex flex-col justify-between gap-4 rounded-3xl border-2 border-[#C09840] p-6 text-white shadow-md md:flex-row md:items-center ${BRAND_THEME.heroGradient}`}
        >
          <div>
            <p className="text-xs font-extrabold tracking-wide text-[#E5D3A3] uppercase">
              {lang === "ne" ? coop.name_ne : coop.name_en} •{" "}
              {session?.role || "MANAGER"}
            </p>
            <h1 className="mt-1 text-2xl font-extrabold text-white">
              {t("प्रबन्धक अनुपालन पोर्टल", "Manager Compliance Portal")}
            </h1>
            <p className="mt-0.5 text-sm font-semibold text-[#E5D3A3]">
              {t(
                "EMMA कानुनी गेट, Isolation Forest + Collusion Graph जोखिम जाँच र बैंक CSV मिलान",
                "EMMA Law Gate, Isolation Forest + Collusion Graph Risk Screening & Bank CSV Recon"
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleDayEndClose}
              disabled={closingDay}
              className="flex items-center gap-2 rounded-xl border-2 border-[#C09840] bg-[#C09840] px-4 py-3 text-sm font-extrabold text-[#0C2641] transition hover:bg-[#D4AE56] disabled:opacity-50"
            >
              <Lock className="h-4 w-4" />
              {closingDay
                ? t("सिल हुँदैछ...", "Anchoring...")
                : t("दिन-अन्त्य क्लोज र सिल", "Day-End Close & Anchor")}
            </button>

            <button
              type="button"
              onClick={handleDownloadWhitepaper}
              disabled={exportingPdf}
              className="flex items-center gap-2 rounded-xl border-2 border-[#C09840] bg-[#0C2641]/70 px-4 py-3 text-sm font-extrabold text-white transition hover:bg-[#1F3D61] disabled:opacity-50"
            >
              <FileDown className="h-4 w-4 text-[#C09840]" />
              {exportingPdf
                ? t("तयार हुँदैछ...", "Exporting...")
                : t("NCRA प्रतिवेदन PDF", "Download NCRA PDF")}
            </button>
          </div>
        </section>

        {actionNotice && (
          <div
            role="status"
            className={`flex items-center gap-2.5 rounded-2xl border-2 px-4 py-3 text-sm font-extrabold ${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder} ${FINANCE_THEME.incomeText}`}
          >
            <CheckCircle2 className="h-5 w-5 shrink-0" />
            <span>{actionNotice}</span>
          </div>
        )}

        {/* 6 LIVE KPI CARDS (INCLUDING COOP FRAUD PROBABILITY) */}
        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div
            className={`rounded-2xl border-2 p-4 ${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`}
          >
            <div className="flex items-center justify-between text-xs font-extrabold text-[#0C2641]">
              <span>{t("कुल बचत (लाइभ)", "Total Deposits")}</span>
              <Landmark className="h-4 w-4 text-[#14532D]" />
            </div>
            <p className="mt-2 whitespace-nowrap text-base font-extrabold text-[#14532D]">
              + {formatNPR(liveStats.depositsPaisa, lang)}
            </p>
            <p className="mt-1 text-[11px] font-bold text-neutral-800">
              ✓ {t("१५× सीमा भित्र", "Within 15× cap")}
            </p>
          </div>

          <div className="rounded-2xl border-2 border-[#1F3D61]/30 bg-white p-4">
            <div className="flex items-center justify-between text-xs font-extrabold text-[#0C2641]">
              <span>{t("प्राथमिक पूँजी", "Primary Capital")}</span>
              <TrendingUp className="h-4 w-4 text-[#C09840]" />
            </div>
            <p className="mt-2 whitespace-nowrap text-base font-extrabold text-[#0C2641]">
              {formatNPR(primaryCapitalPaisa, lang)}
            </p>
            <p className="mt-1 text-[11px] font-bold text-neutral-700">
              {t("१५% सीमा:", "15% Cap:")}{" "}
              {formatNPR(singleObligorCapPaisa, lang)}
            </p>
          </div>

          <div
            className={`rounded-2xl border-2 p-4 ${
              liveStats.liquidityPct >= 15
                ? `${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`
                : `${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`
            }`}
          >
            <div className="flex items-center justify-between text-xs font-extrabold text-[#0C2641]">
              <span>{t("तरलता अनुपात", "Liquidity Ratio")}</span>
              <Percent
                className={`h-4 w-4 ${
                  liveStats.liquidityPct >= 15
                    ? "text-[#14532D]"
                    : "text-[#991B1B]"
                }`}
              />
            </div>
            <p
              className={`mt-2 text-xl font-extrabold ${
                liveStats.liquidityPct >= 15
                  ? "text-[#14532D]"
                  : "text-[#991B1B]"
              }`}
            >
              {liveStats.liquidityPct >= 15 ? "✓" : "⚠"}{" "}
              {localizeDigits(liveStats.liquidityPct, lang)}%
            </p>
            <p className="mt-1 text-[11px] font-bold text-neutral-800">
              {t("न्यूनतम ≥ १५%", "Floor ≥ 15%")}
            </p>
          </div>

          <div className="rounded-2xl border-2 border-[#1F3D61]/30 bg-white p-4">
            <div className="flex items-center justify-between text-xs font-extrabold text-[#0C2641]">
              <span>{t("निष्क्रिय कर्जा", "NPL Ratio")}</span>
              <Activity className="h-4 w-4 text-[#1F3D61]" />
            </div>
            <p className="mt-2 text-xl font-extrabold text-[#14532D]">
              ✓ {localizeDigits(nplPct, lang)}%
            </p>
            <p className="mt-1 text-[11px] font-bold text-neutral-700">
              {t("लक्ष्य", "Target")} {"<"} {localizeDigits("5.0", lang)}% NCRA
            </p>
          </div>

          {/* LIVE COOP ANOMALY RISK CARD (IF + COLLUSION GRAPH) */}
          <div
            className={`rounded-2xl border-2 p-4 ${
              fraudModel.coopScore.tier === "LOW"
                ? `${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`
                : fraudModel.coopScore.tier === "MEDIUM"
                ? `${FINANCE_THEME.warningBg} ${FINANCE_THEME.warningBorder}`
                : `${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`
            }`}
          >
            <div className="flex items-center justify-between text-xs font-extrabold text-[#0C2641]">
              <span>{t("जोखिम सम्भावना", "Risk Signal")}</span>
              <ShieldAlert className="h-4 w-4 text-[#C09840]" />
            </div>
            <p
              className={`mt-2 text-xl font-extrabold ${
                fraudModel.coopScore.tier === "LOW"
                  ? "text-[#14532D]"
                  : fraudModel.coopScore.tier === "MEDIUM"
                  ? "text-[#0C2641]"
                  : "text-[#991B1B]"
              }`}
            >
              {localizeDigits(
                fraudModel.coopScore.coop_fraud_probability.toFixed(1),
                lang
              )}
              %
            </p>
            <p className="mt-1 text-[11px] font-bold text-neutral-800">
              {riskTierLabel(fraudModel.coopScore.tier, lang)} •{" "}
              {localizeDigits(fraudModel.coopScore.collusion_edge_count, lang)}{" "}
              {t("लिङ्क", "links")}
            </p>
          </div>

          <div className="rounded-2xl border-2 border-[#C09840] bg-gradient-to-br from-[#FDF8EC] to-white p-4">
            <div className="flex items-center justify-between text-xs font-extrabold text-[#0C2641]">
              <span>{t("मर्कल रुट सिल", "Merkle Root")}</span>
              <ShieldCheck className="h-4 w-4 text-[#C09840]" />
            </div>
            <p className="mt-2 font-mono text-xs font-extrabold text-[#0C2641]">
              {merkleRoot.slice(0, 12)}...
            </p>
            <p className="mt-1 text-[11px] font-bold text-[#14532D]">
              ✓ {localizeDigits(anchorTime, lang)}
            </p>
          </div>
        </section>

        {/* NAVIGATION TABS */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-[#1F3D61]/25 pb-2">
          <div className="flex flex-wrap gap-2">
            {[
              {
                key: "transactions",
                label: t("कारोबार र EMMA गेट", "Transactions & EMMA Gate"),
                icon: ShieldCheck,
              },
              {
                key: "recon",
                label: t("बैंक CSV मिलान", "Bank CSV Reconciliation"),
                icon: FileSpreadsheet,
              },
              {
                key: "exports",
                label: t("नियामक प्रतिवेदन", "Regulatory Exports"),
                icon: FileText,
              },
            ].map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key as TabKey)}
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

          <button
            type="button"
            onClick={handleResetDemo}
            className="flex items-center gap-1.5 rounded-xl border-2 border-[#1F3D61]/40 bg-white px-3 py-2 text-xs font-extrabold text-[#0C2641] hover:border-[#C09840]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t("डेमो डाटा रिसेट", "Reset Demo Ledger")}
          </button>
        </div>

        {/* TAB 1: TRANSACTIONS & EMMA STATUTORY GATE */}
        {activeTab === "transactions" && (
          <div className="space-y-6">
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
                className={`flex items-center gap-2.5 rounded-2xl border-2 px-4 py-3 text-sm font-extrabold ${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder} ${FINANCE_THEME.debtText}`}
              >
                <AlertTriangle className="h-5 w-5 shrink-0" />
                <span>{blockMessage}</span>
              </div>
            )}

            {txSuccess && (
              <div
                role="status"
                className={`flex items-center gap-2.5 rounded-2xl border-2 px-4 py-3 text-sm font-extrabold ${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder} ${FINANCE_THEME.incomeText}`}
              >
                <CheckCircle2 className="h-5 w-5 shrink-0" />
                <span>{txSuccess}</span>
              </div>
            )}

            <div className="grid gap-6 lg:grid-cols-12">
              <form
                onSubmit={handleTransactionSubmit}
                className="space-y-5 rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs lg:col-span-7"
              >
                <div className="space-y-3 border-b-2 border-neutral-200 pb-4">
                  <h2 className="text-lg font-extrabold text-[#0C2641]">
                    {t(
                      "बचत / कर्जा कारोबार प्रविष्टि",
                      "Record Deposit / Loan Entry"
                    )}
                  </h2>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => applyPreset("SAFE")}
                      className="rounded-lg border-2 border-[#15803D] bg-[#ECFDF5] px-2.5 py-1 text-xs font-extrabold text-[#14532D] hover:bg-emerald-100"
                    >
                      ✓ {t("सुरक्षित बचत", "Safe Deposit")}
                    </button>
                    <button
                      type="button"
                      onClick={() => applyPreset("SAFE_LOAN")}
                      className="rounded-lg border-2 border-[#15803D] bg-[#ECFDF5] px-2.5 py-1 text-xs font-extrabold text-[#14532D] hover:bg-emerald-100"
                    >
                      ✓ {t("सुरक्षित कर्जा (सीता)", "Safe Loan (Sita)")}
                    </button>
                    <button
                      type="button"
                      onClick={() => applyPreset("CASH_6_LAKH")}
                      className="rounded-lg border-2 border-[#B91C1C] bg-[#FEF2F2] px-2.5 py-1 text-xs font-extrabold text-[#991B1B] hover:bg-red-100"
                    >
                      ⚠ {t("रु. ६ लाख नगद परीक्षण", "Test NPR 6L Cash")}
                    </button>
                    <button
                      type="button"
                      onClick={() => applyPreset("DIRECTOR_GUARANTOR")}
                      className="rounded-lg border-2 border-[#B91C1C] bg-[#FEF2F2] px-2.5 py-1 text-xs font-extrabold text-[#991B1B] hover:bg-red-100"
                    >
                      ⚠ {t("सञ्चालक जमानत परीक्षण", "Test Director Block")}
                    </button>
                    <button
                      type="button"
                      onClick={() => applyPreset("OVERDRAFT_TEST")}
                      className="rounded-lg border-2 border-[#B91C1C] bg-[#FEF2F2] px-2.5 py-1 text-xs font-extrabold text-[#991B1B] hover:bg-red-100"
                    >
                      ⚠ {t("ओभरड्राफ्ट / दोहोरिएको भौचर", "Test Overdraft & Dup Ref")}
                    </button>
                  </div>
                </div>

                {/* LIVE PRE-COMMIT FRAUD RISK PREVIEW */}
                {fraudModel.draftAssessment && (
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-2xl border-2 px-4 py-3 text-xs ${tierBadgeClass(
                      fraudModel.draftAssessment.tier
                    )}`}
                  >
                    <div>
                      <p className="font-extrabold">
                        {t(
                          "लाइभ पूर्व-जोखिम जाँच (Isolation Forest + Collusion Graph)",
                          "Live Pre-Commit Risk Preview (Isolation Forest + Collusion Graph)"
                        )}
                      </p>
                      <p className="mt-0.5 font-semibold opacity-95">
                        {lang === "ne"
                          ? fraudModel.draftAssessment.simple_note_ne
                          : fraudModel.draftAssessment.simple_note_en}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-lg font-extrabold">
                        {localizeDigits(
                          fraudModel.draftAssessment.fraud_probability.toFixed(1),
                          lang
                        )}
                        %
                      </p>
                      <p className="text-[11px] font-bold">
                        {riskTierLabel(fraudModel.draftAssessment.tier, lang)}
                      </p>
                    </div>
                  </div>
                )}

                <datalist id="verified-members-list">
                  {effectiveMembers.map((m) => (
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
                      {t("कारोबारको प्रकार *", "Transaction Type *")}
                    </label>
                    <select
                      value={txType}
                      onChange={(e) => {
                        const next = e.target.value as TxType;
                        setTxType(next);
                        if (next !== "LOAN_DISBURSEMENT") {
                          setGuarantorRole("NONE");
                        }
                      }}
                      className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-3.5 py-2.5 text-sm font-bold text-[#0C2641]"
                    >
                      <option value="DEPOSIT">
                        {t("+ सदस्य बचत जम्मा", "+ Member Deposit")}
                      </option>
                      <option value="LOAN_DISBURSEMENT">
                        {t("- कर्जा प्रवाह (Loan)", "- Loan Disbursement")}
                      </option>
                      <option value="LOAN_REPAYMENT">
                        {t("+ कर्जा किस्ता भुक्तानी", "+ Loan Repayment")}
                      </option>
                      <option value="WITHDRAWAL">
                        {t("- बचत भुक्तानी (Withdrawal)", "- Savings Withdrawal")}
                      </option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-sm font-bold text-[#0C2641]">
                      {t("भुक्तानी माध्यम *", "Payment Channel *")}
                    </label>
                    <select
                      value={channel}
                      onChange={(e) =>
                        setChannel(e.target.value as PaymentChannel)
                      }
                      className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-3.5 py-2.5 text-sm font-bold text-[#0C2641]"
                    >
                      <option value="CASH">
                        {t(
                          "नगद काउन्टर (सीमा रु. ५ लाख)",
                          "Cash Counter (Max NPR 5L)"
                        )}
                      </option>
                      <option value="BANK_TRANSFER">
                        {t("बैंक ट्रान्सफर", "Bank Transfer")}
                      </option>
                      <option value="CONNECT_IPS">ConnectIPS</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-sm font-bold text-[#0C2641]">
                      {t("सदस्य नं. *", "Member ID *")}
                    </label>
                    <input
                      type="text"
                      list="verified-members-list"
                      required
                      value={memberId}
                      onChange={(e) => setMemberId(e.target.value.toUpperCase())}
                      placeholder="M0014"
                      className={`w-full rounded-xl border-2 bg-white px-3.5 py-2.5 font-mono text-sm font-extrabold text-[#0C2641] ${
                        matchedMember
                          ? "border-[#15803D]"
                          : "border-[#B91C1C]"
                      }`}
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-sm font-bold text-[#0C2641]">
                      {t(
                        "प्रमाणित सदस्यको नाम (स्वतः भरिने)",
                        "Verified Member Name (Auto-Locked)"
                      )}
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
                          <span>
                            {t("⚠ सदस्य भेटिएन", "⚠ Member Not Found")}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="sm:col-span-2">
                    {matchedMember && memberLiveBalances ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border-2 border-[#1F3D61]/25 bg-[#F8FAFC] px-4 py-2.5 text-xs font-extrabold">
                        <span className="text-[#0C2641]">
                          ✓ {localizeDigits(matchedMember.member_id, lang)} •{" "}
                          {localizeDigits(matchedMember.phone, lang)}
                          {selectedMemberRisk && (
                            <span
                              className={`ml-2 inline-block rounded-full border px-2 py-0.5 text-[10px] ${tierBadgeClass(
                                selectedMemberRisk.tier
                              )}`}
                            >
                              {t("जोखिम:", "Risk:")}{" "}
                              {localizeDigits(
                                selectedMemberRisk.fraud_probability.toFixed(0),
                                lang
                              )}
                              %
                            </span>
                          )}
                        </span>
                        <div className="flex flex-wrap gap-3">
                          <span className="text-[#14532D]">
                            {t("उपलब्ध बचत:", "Available Savings:")} +{" "}
                            {formatNPR(memberLiveBalances.savingsPaisa, lang)}
                          </span>
                          <span className="text-[#991B1B]">
                            {t("सक्रिय ऋण:", "Active Debt:")} -{" "}
                            {formatNPR(memberLiveBalances.debtPaisa, lang)}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-xl border-2 border-[#B91C1C] bg-[#FEF2F2] px-4 py-2.5 text-xs font-extrabold text-[#991B1B]">
                        ⚠{" "}
                        {t(
                          "मान्य सदस्य नं. प्रयोग गर्नुहोस्: M0014, M0021, M0031, M0037, M0042, M0088 (वा नयाँ दर्ता ID)",
                          "Unknown Member ID. Use M0014, M0021, M0031, M0037, M0042, M0088 or any signed-up ID."
                        )}
                      </div>
                    )}
                  </div>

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
                        isOverdraft || isOverRepayment
                          ? "border-[#B91C1C]"
                          : "border-[#1F3D61]/50"
                      }`}
                    />
                    {isOverdraft && memberLiveBalances ? (
                      <p className="mt-1 text-xs font-extrabold text-[#991B1B]">
                        ⚠{" "}
                        {t(
                          `पर्याप्त बचत छैन! उपलब्ध: ${formatNPR(
                            memberLiveBalances.savingsPaisa,
                            lang
                          )}`,
                          `Exceeds balance! Available: ${formatNPR(
                            memberLiveBalances.savingsPaisa,
                            lang
                          )}`
                        )}
                      </p>
                    ) : isOverRepayment && memberLiveBalances ? (
                      <p className="mt-1 text-xs font-extrabold text-[#991B1B]">
                        ⚠{" "}
                        {t(
                          `बाँकी ऋणभन्दा बढी! बाँकी ऋण: ${formatNPR(
                            memberLiveBalances.debtPaisa,
                            lang
                          )}`,
                          `Exceeds active debt! Remaining: ${formatNPR(
                            memberLiveBalances.debtPaisa,
                            lang
                          )}`
                        )}
                      </p>
                    ) : (
                      <p className="mt-1 text-xs font-bold text-[#14532D]">
                        {formatNPR(amountPaisa, lang)} (
                        {localizeDigits(amountPaisa.toLocaleString(), lang)}{" "}
                        {t("पैसा", "paisa")})
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="mb-1.5 block text-sm font-bold text-[#0C2641]">
                      {t(
                        "भौचर / बैंक रिफरेन्स नं. *",
                        "Voucher / Bank Ref No. *"
                      )}
                    </label>
                    <input
                      type="text"
                      required
                      value={referenceNo}
                      onChange={(e) => setReferenceNo(e.target.value)}
                      placeholder="NABIL-2026-9012"
                      className={`w-full rounded-xl border-2 bg-white px-3.5 py-2.5 font-mono text-sm font-bold text-[#0C2641] ${
                        isDuplicateRef
                          ? "border-[#B91C1C]"
                          : "border-[#1F3D61]/50"
                      }`}
                    />
                    {isDuplicateRef && (
                      <p className="mt-1 text-xs font-extrabold text-[#991B1B]">
                        ⚠{" "}
                        {t(
                          "यो भौचर नं. पहिले नै दर्ता भइसकेको छ!",
                          "Duplicate reference number already in ledger!"
                        )}
                      </p>
                    )}
                  </div>

                  <div className="sm:col-span-2">
                    <label className="mb-1.5 block text-sm font-bold text-[#0C2641]">
                      {t("प्रयोजन / कैफियत *", "Purpose / Remarks *")}
                    </label>
                    <input
                      type="text"
                      required
                      value={purpose}
                      onChange={(e) => setPurpose(e.target.value)}
                      className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-3.5 py-2.5 text-sm font-bold text-[#0C2641]"
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-sm font-bold text-[#0C2641]">
                      {t("जमानतकर्ताको भूमिका", "Guarantor Role")}
                    </label>
                    <select
                      value={guarantorRole}
                      onChange={(e) =>
                        setGuarantorRole(e.target.value as GuarantorRole)
                      }
                      className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-3.5 py-2.5 text-sm font-bold text-[#0C2641]"
                    >
                      <option value="NONE">
                        {t("आवश्यक छैन", "None / Not Applicable")}
                      </option>
                      <option value="PEER_MEMBER">
                        {t("✓ प्रमाणित सहकर्मी सदस्य", "✓ Verified Peer Member")}
                      </option>
                      <option value="BOARD_DIRECTOR">
                        {t(
                          "⚠ सञ्चालक समिति (गैरकानुनी)",
                          "⚠ Board Director (Prohibited Insider)"
                        )}
                      </option>
                    </select>
                  </div>

                  {guarantorRole !== "NONE" && (
                    <div>
                      <label className="mb-1.5 block text-sm font-bold text-[#0C2641]">
                        {t("जमानतकर्ता सदस्य नं. *", "Guarantor Member ID *")}
                      </label>
                      <input
                        type="text"
                        list="verified-members-list"
                        required
                        value={guarantorMemberId}
                        onChange={(e) =>
                          setGuarantorMemberId(e.target.value.toUpperCase())
                        }
                        placeholder="M0021"
                        className={`w-full rounded-xl border-2 bg-white px-3.5 py-2.5 font-mono text-sm font-bold text-[#0C2641] ${
                          isSelfGuarantor ||
                          !matchedGuarantor ||
                          matchedGuarantor.role === "BOARD_DIRECTOR"
                            ? "border-[#B91C1C]"
                            : "border-[#15803D]"
                        }`}
                      />
                      {isSelfGuarantor ? (
                        <p className="mt-1 text-xs font-extrabold text-[#991B1B]">
                          ⚠{" "}
                          {t(
                            "ऋणी आफैँ जमानतकर्ता बन्न मिल्दैन",
                            "Borrower cannot guarantee own loan"
                          )}
                        </p>
                      ) : !matchedGuarantor ? (
                        <p className="mt-1 text-xs font-extrabold text-[#991B1B]">
                          ⚠{" "}
                          {t(
                            "जमानतकर्ता सदस्य नं. भेटिएन",
                            "Guarantor Member ID not found"
                          )}
                        </p>
                      ) : matchedGuarantor.role === "BOARD_DIRECTOR" ? (
                        <p className="mt-1 text-xs font-extrabold text-[#991B1B]">
                          ⚠ {matchedGuarantor.name_en} —{" "}
                          {t(
                            "सञ्चालक समिति (प्रतिबन्धित)",
                            "Board Director (Blocked)"
                          )}
                        </p>
                      ) : (
                        <p className="mt-1 text-xs font-extrabold text-[#14532D]">
                          ✓{" "}
                          {lang === "ne"
                            ? matchedGuarantor.name_ne
                            : matchedGuarantor.name_en}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {txType === "LOAN_DISBURSEMENT" && (
                  <div className="grid gap-4 rounded-2xl border-2 border-[#C09840] bg-[#FDF8EC] p-4 sm:grid-cols-3">
                    <div>
                      <label className="mb-1.5 block text-xs font-extrabold text-[#0C2641]">
                        {t(
                          "ब्याजदर अन्तर % (अधिकतम ६%)",
                          "Interest Spread % (Max 6%)"
                        )}
                      </label>
                      <input
                        type="number"
                        step="0.1"
                        required
                        value={interestSpread}
                        onChange={(e) => setInterestSpread(e.target.value)}
                        className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-3 py-2 text-sm font-extrabold text-[#0C2641]"
                      />
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-extrabold text-[#0C2641]">
                        {t("कर्जा अवधि (महिना) *", "Loan Tenure (Months) *")}
                      </label>
                      <input
                        type="number"
                        min="1"
                        max="120"
                        required
                        value={tenureMonths}
                        onChange={(e) => setTenureMonths(e.target.value)}
                        className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-3 py-2 text-sm font-extrabold text-[#0C2641]"
                      />
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-extrabold text-[#0C2641]">
                        {t("धितोको प्रकार *", "Collateral Type *")}
                      </label>
                      <select
                        value={collateralType}
                        onChange={(e) =>
                          setCollateralType(e.target.value as CollateralType)
                        }
                        className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-3 py-2 text-sm font-bold text-[#0C2641]"
                      >
                        <option value="PEER_GUARANTEE">
                          {t("समूह जमानत", "Peer Guarantee")}
                        </option>
                        <option value="SAVINGS_BACKED">
                          {t("बचत धितो", "Savings-Backed")}
                        </option>
                        <option value="LAND_PROPERTY">
                          {t("जग्गा / घर धितो", "Land / Property")}
                        </option>
                        <option value="GOLD_SILVER">
                          {t("सुन / चाँदी", "Gold / Silver")}
                        </option>
                      </select>
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submittingTx}
                  className={`w-full rounded-xl border-2 border-[#C09840] py-3.5 text-base font-extrabold text-white transition disabled:opacity-50 ${BRAND_THEME.buttonGradient}`}
                >
                  {submittingTx
                    ? t(
                        "नेपाल सहकारी ऐन जाँच हुँदैछ...",
                        "Validating against KYC & Nepal Statutory Rules..."
                      )
                    : t(
                        "EMMA गेटबाट जाँच गरी लेजरमा दर्ता गर्नुहोस्",
                        "Validate via EMMA Gate & Commit to Ledger"
                      )}
                </button>
              </form>

              {/* LIVE HASH-CHAINED LEDGER FEED WITH FRAUD RISK BADGES */}
              <div className="rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs lg:col-span-5">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="text-lg font-extrabold text-[#0C2641]">
                    {t(
                      "लाइभ प्रमाणित लेजर प्रविष्टिहरू",
                      "Live Hash-Chained Entries"
                    )}
                  </h2>
                  <span className="rounded-full border border-[#C09840] bg-[#FDF8EC] px-2.5 py-0.5 text-xs font-extrabold text-[#0C2641]">
                    {localizeDigits(
                      backendState ? backendState.total_ledger_count : activeLedgerTxs.length,
                      lang
                    )}{" "}
                    {t("रेकर्ड", "Rows")}
                  </span>
                </div>

                <div className="max-h-[620px] space-y-3 overflow-y-auto pr-1">
                  {activeLedgerTxs.map((tx) => {
                    const isInflow =
                      tx.transaction_type === "DEPOSIT" ||
                      tx.transaction_type === "LOAN_REPAYMENT";
                    const risk = fraudModel.txScores.get(tx.id);
                    return (
                      <div
                        key={tx.id}
                        className="rounded-2xl border-2 border-[#1F3D61]/20 bg-[#F8FAFC] px-4 py-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-extrabold text-[#0C2641]">
                              {tx.member_name}{" "}
                              <span className="font-mono text-xs text-neutral-700">
                                ({localizeDigits(tx.member_id, lang)})
                              </span>
                            </p>
                            <p className="mt-0.5 text-xs font-bold text-neutral-800">
                              {tx.purpose}
                            </p>
                          </div>

                          <div className="text-right">
                            <p
                              className={`flex items-center justify-end gap-1 text-sm font-extrabold ${
                                isInflow ? "text-[#14532D]" : "text-[#991B1B]"
                              }`}
                            >
                              {isInflow ? (
                                <ArrowUpRight className="h-4 w-4" />
                              ) : (
                                <ArrowDownRight className="h-4 w-4" />
                              )}
                              {isInflow ? "+" : "-"}{" "}
                              {formatNPR(tx.amount_paisa, lang)}
                            </p>
                            {risk && (
                              <span
                                className={`mt-1 inline-block rounded-full border px-2 py-0.5 text-[10px] font-extrabold ${tierBadgeClass(
                                  risk.tier
                                )}`}
                              >
                                {t("जोखिम", "Risk")}:{" "}
                                {localizeDigits(
                                  risk.fraud_probability.toFixed(0),
                                  lang
                                )}
                                %
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 border-t border-neutral-200 pt-2 font-mono text-[11px] font-semibold text-neutral-700">
                          <span>{localizeDigits(tx.id, lang)}</span>
                          <span>Ref: {localizeDigits(tx.reference_no, lang)}</span>
                          <span>{tx.payment_channel}</span>
                          {risk && (
                            <span className="font-sans font-bold text-[#0C2641]">
                              •{" "}
                              {lang === "ne"
                                ? risk.simple_note_ne
                                : risk.simple_note_en}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: BANK CSV RECONCILIATION */}
        {activeTab === "recon" && (
          <div className="space-y-6">
            <div className="rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs">
              <h2 className="text-lg font-extrabold text-[#0C2641]">
                {t(
                  "साझेदार बैंक स्टेटमेन्ट (CSV) अपलोड र मिलान",
                  "Upload Partner Bank Statement (CSV)"
                )}
              </h2>
              <p className="mt-1 text-sm font-semibold text-neutral-700">
                {t(
                  "बैंक खाताबाट बाहिरिएको तर सहकारी लेजरमा नदेखिएको नगद चुहावट तुरुन्त पत्ता लगाउँछ।",
                  "Cross-checks licensed bank rail movements against internal books to catch off-ledger cash leaks."
                )}
              </p>

              <div className="mt-5 flex flex-wrap items-center gap-3">
                <input
                  type="file"
                  accept=".csv"
                  onChange={(e) => setCsvFile(e.target.files?.[0] || null)}
                  className="rounded-xl border-2 border-[#1F3D61]/40 bg-[#F8FAFC] px-3 py-2 text-sm font-bold text-[#0C2641] file:mr-3 file:rounded-lg file:border-0 file:bg-[#0C2641] file:px-3 file:py-1.5 file:text-xs file:font-extrabold file:text-white"
                />

                <button
                  type="button"
                  disabled={reconLoading}
                  onClick={() => handleBankCsvUpload(false)}
                  className={`flex items-center gap-2 rounded-xl border-2 border-[#C09840] px-5 py-2.5 text-sm font-extrabold text-white disabled:opacity-50 ${BRAND_THEME.buttonGradient}`}
                >
                  <Upload className="h-4 w-4 text-[#C09840]" />
                  {reconLoading
                    ? t("मिलान हुँदैछ...", "Reconciling...")
                    : t("अपलोड र मिलान गर्नुहोस्", "Upload & Reconcile")}
                </button>

                <button
                  type="button"
                  disabled={reconLoading}
                  onClick={() => handleBankCsvUpload(true)}
                  className="flex items-center gap-2 rounded-xl border-2 border-[#C09840] bg-[#FDF8EC] px-4 py-2.5 text-sm font-extrabold text-[#0C2641] hover:bg-[#F5E6C4]"
                >
                  <Sparkles className="h-4 w-4 text-[#C09840]" />
                  {t(
                    "नमुना नबिल बैंक CSV चलाउनुहोस्",
                    "Run Sample Nabil Bank CSV"
                  )}
                </button>
              </div>
            </div>

            {reconResult && (
              <div className="space-y-5">
                <div className="grid gap-4 sm:grid-cols-3">
                  <div
                    className={`rounded-2xl border-2 p-4 ${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`}
                  >
                    <p className="text-xs font-extrabold text-[#0C2641] uppercase">
                      ✓ {t("मिलेका बैंक प्रविष्टिहरू", "Matched Bank Entries")}
                    </p>
                    <p className="mt-1 text-3xl font-extrabold text-[#14532D]">
                      {localizeDigits(reconResult.matched_count, lang)}
                    </p>
                  </div>

                  <div
                    className={`rounded-2xl border-2 p-4 ${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`}
                  >
                    <p className="text-xs font-extrabold text-[#0C2641] uppercase">
                      ⚠ {t("अभिलेख बाहिरको चुहावट", "Off-Ledger Cash Leaks")}
                    </p>
                    <p className="mt-1 text-3xl font-extrabold text-[#991B1B]">
                      {localizeDigits(reconResult.leak_count, lang)}
                    </p>
                  </div>

                  <div
                    className={`rounded-2xl border-2 p-4 ${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`}
                  >
                    <p className="text-xs font-extrabold text-[#0C2641] uppercase">
                      ⚠ {t("नमिलेको कुल जोखिम रकम", "Total Leak Exposure")}
                    </p>
                    <p className="mt-1 text-2xl font-extrabold text-[#991B1B]">
                      - {formatNPR(reconResult.total_leak_paisa, lang)}
                    </p>
                  </div>
                </div>

                <div className="overflow-hidden rounded-3xl border-2 border-[#B91C1C] bg-white shadow-xs">
                  <div className="flex items-center gap-2 bg-[#991B1B] px-5 py-3.5 text-sm font-extrabold text-white">
                    <AlertTriangle className="h-5 w-5" />
                    {t(
                      "पत्ता लागेका नगद चुहावटहरू (ASC लेखा समितिमा पठाइएको)",
                      "Detected Off-Ledger Cash Leaks (Escalated to ASC Auditor)"
                    )}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b-2 border-[#B91C1C] bg-[#FEE2E2] text-xs font-extrabold text-[#0C2641] uppercase">
                        <tr>
                          <th className="px-4 py-3">Bank Ref</th>
                          <th className="px-4 py-3">{t("मिति", "Date")}</th>
                          <th className="px-4 py-3">{t("विवरण", "Narration")}</th>
                          <th className="px-4 py-3">{t("रकम", "Amount")}</th>
                          <th className="px-4 py-3">
                            {t("लेखा निष्कर्ष", "Audit Finding")}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y-2 divide-red-100">
                        {reconResult.leaks.map((leak) => (
                          <tr key={leak.bank_ref} className="bg-white">
                            <td className="px-4 py-3.5 font-mono text-xs font-extrabold text-[#991B1B]">
                              {localizeDigits(leak.bank_ref, lang)}
                            </td>
                            <td className="px-4 py-3.5 text-xs font-bold text-[#0C2641]">
                              {localizeDigits(leak.date, lang)}
                            </td>
                            <td className="px-4 py-3.5 font-bold text-[#0C2641]">
                              {leak.narration}
                            </td>
                            <td className="px-4 py-3.5 font-extrabold text-[#991B1B]">
                              - {formatNPR(leak.amount_paisa, lang)}
                            </td>
                            <td className="px-4 py-3.5 text-xs font-bold text-[#991B1B]">
                              ⚠ {leak.issue}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: REGULATORY EXPORTS */}
        {activeTab === "exports" && (
          <div className="grid gap-5 md:grid-cols-2">
            <div className="rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs">
              <h3 className="text-lg font-extrabold text-[#0C2641]">
                {t(
                  "१-क्लिक NCRA अनुपालन प्रतिवेदन (PDF)",
                  "1-Click NCRA Compliance Whitepaper PDF"
                )}
              </h3>
              <p className="mt-2 text-sm font-semibold text-neutral-700">
                {t(
                  "दैनिक मर्कल रुट, सहकारी ऐन २०७४ (दफा ७३) अनुपात र छेडछाड-रहित लेजर प्रमाण सहित नियामक प्रतिवेदन डाउनलोड गर्नुहोस्।",
                  "Generates a regulator-ready audit bundle with Merkle root checkpoints, statutory ratio proofs (Cooperatives Act 2017 Sec. 73), and tamper-evident logs."
                )}
              </p>
              <button
                type="button"
                onClick={handleDownloadWhitepaper}
                disabled={exportingPdf}
                className={`mt-5 flex items-center gap-2 rounded-xl border-2 border-[#C09840] px-5 py-3 text-sm font-extrabold text-white ${BRAND_THEME.buttonGradient}`}
              >
                <FileDown className="h-4 w-4 text-[#C09840]" />
                {t(
                  "NCRA प्रतिवेदन PDF डाउनलोड गर्नुहोस्",
                  "Download NCRA Whitepaper PDF"
                )}
              </button>
            </div>

            <div className="rounded-3xl border-2 border-[#C09840] bg-gradient-to-br from-[#FDF8EC] to-white p-6 shadow-xs">
              <h3 className="text-lg font-extrabold text-[#0C2641]">
                {t(
                  "नेपाल राष्ट्र बैंक रेगुलेटरी स्यान्डबक्स मापदण्ड",
                  "NRB Regulatory Sandbox Readiness"
                )}
              </h3>
              <p className="mt-2 text-sm font-semibold text-neutral-700">
                {t(
                  "गैर-निक्षेप (Non-Custodial) RegTech प्रणाली — हामी सदस्यको पैसा राख्दैनौं, केवल प्रमाणित पारदर्शिता र लेखा सुरक्षा प्रदान गर्छौं।",
                  "Non-custodial RegTech compliance layer aligned with NRB Regulatory Sandbox Guidelines (Annex 2 — RegTech & Financial Inclusion)."
                )}
              </p>
              <div className="mt-4 space-y-1.5 rounded-2xl border-2 border-[#1F3D61]/25 bg-white p-4 text-xs font-bold text-[#0C2641]">
                <p>
                  {t("सहकारी:", "Cooperative:")}{" "}
                  {lang === "ne" ? coop.name_ne : coop.name_en} (
                  {localizeDigits(coop.reg_no, lang)})
                </p>
                <p>
                  {t(
                    "पूर्णांक पैसा गणित (BIGINT): शून्य दशमलव त्रुटि",
                    "Integer Paisa Arithmetic (BIGINT): Zero floating-point drift"
                  )}
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
