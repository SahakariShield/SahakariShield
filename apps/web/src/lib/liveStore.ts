/**
 * Shared Live Ledger Store + Verified & Newly Registered Member Directory.
 * Exact integer-paisa accounting synced across /manager, /teller, and /member.
 */

import type { AuthSession } from "@/lib/api";

export type TxType =
  | "DEPOSIT"
  | "WITHDRAWAL"
  | "LOAN_DISBURSEMENT"
  | "LOAN_REPAYMENT";
export type PaymentChannel = "CASH" | "BANK_TRANSFER" | "CONNECT_IPS";
export type GuarantorRole = "NONE" | "PEER_MEMBER" | "BOARD_DIRECTOR";
export type CollateralType =
  | "NONE"
  | "PEER_GUARANTEE"
  | "SAVINGS_BACKED"
  | "LAND_PROPERTY"
  | "GOLD_SILVER";

export interface MemberRecord {
  member_id: string;
  coop_slug: string;
  name_en: string;
  name_ne: string;
  phone: string;
  role: "DEPOSITOR" | "BOARD_DIRECTOR";
  base_savings_paisa: number;
  base_debt_paisa: number;
  share_capital_paisa: number;
  is_fresh_signup?: boolean;
}

export interface LiveTransaction {
  id: string;
  coop_slug: string;
  timestamp: string;
  member_id: string;
  member_name: string;
  transaction_type: TxType;
  payment_channel: PaymentChannel;
  amount_paisa: number;
  reference_no: string;
  purpose: string;
  guarantor_role: GuarantorRole;
  guarantor_member_id?: string;
  interest_spread_pct?: number;
  tenure_months?: number;
  collateral_type?: CollateralType;
  status: "COMMITTED";
}

export interface StoredRegisteredUser {
  member_id: string;
  name_en: string;
  name_ne: string;
  phone: string;
  password: string;
  role: string;
  coop_slug: string;
}

export const REGISTERED_USERS_KEY = "sahakarishield_registered_users_v1";
const STORAGE_KEY = "sahakarishield_live_ledger_v1";
const EVENT_NAME = "sahakarishield-ledger-change";

export const VERIFIED_MEMBERS: Record<string, MemberRecord> = {
  M0014: {
    member_id: "M0014",
    coop_slug: "patan-saccos",
    name_en: "Sita Tamang",
    name_ne: "सीता तामाङ",
    phone: "9841203040",
    role: "DEPOSITOR",
    base_savings_paisa: 10000000, // NPR 1,00,000.00
    base_debt_paisa: 1500000, // NPR 15,000.00
    share_capital_paisa: 1000000, // NPR 10,000.00
  },
  M0021: {
    member_id: "M0021",
    coop_slug: "patan-saccos",
    name_en: "Kamala Rai",
    name_ne: "कमला राई",
    phone: "9841334455",
    role: "DEPOSITOR",
    base_savings_paisa: 18000000,
    base_debt_paisa: 0,
    share_capital_paisa: 1500000,
  },
  M0031: {
    member_id: "M0031",
    coop_slug: "patan-saccos",
    name_en: "Dipak Maharjan",
    name_ne: "दीपक महर्जन",
    phone: "9841667788",
    role: "DEPOSITOR",
    base_savings_paisa: 8500000,
    base_debt_paisa: 35000000,
    share_capital_paisa: 1000000,
  },
  M0037: {
    member_id: "M0037",
    coop_slug: "patan-saccos",
    name_en: "Ram Bahadur Gurung",
    name_ne: "रामबहादुर गुरुङ",
    phone: "9851223344",
    role: "DEPOSITOR",
    base_savings_paisa: 24000000,
    base_debt_paisa: 0,
    share_capital_paisa: 2000000,
  },
  M0042: {
    member_id: "M0042",
    coop_slug: "patan-saccos",
    name_en: "Hari Bahadur Thapa",
    name_ne: "हरिबहादुर थापा",
    phone: "9841990011",
    role: "DEPOSITOR",
    base_savings_paisa: 62000000,
    base_debt_paisa: 0,
    share_capital_paisa: 2500000,
  },
  M0088: {
    member_id: "M0088",
    coop_slug: "patan-saccos",
    name_en: "Prakash Karki",
    name_ne: "प्रकाश कार्की",
    phone: "9851778899",
    role: "DEPOSITOR",
    base_savings_paisa: 4500000,
    base_debt_paisa: 10000000,
    share_capital_paisa: 500000,
  },
  M0002: {
    member_id: "M0002",
    coop_slug: "patan-saccos",
    name_en: "Narayan Shrestha (Board Director)",
    name_ne: "नारायण श्रेष्ठ (सञ्चालक समिति)",
    phone: "9851001122",
    role: "BOARD_DIRECTOR",
    base_savings_paisa: 50000000,
    base_debt_paisa: 0,
    share_capital_paisa: 5000000,
  },
};

function getRegisteredMembersFromStorage(): MemberRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(REGISTERED_USERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredRegisteredUser[];
    if (!Array.isArray(parsed)) return [];
    return parsed.map((u) => ({
      member_id: u.member_id.toUpperCase(),
      coop_slug: u.coop_slug || "patan-saccos",
      name_en: u.name_en,
      name_ne: u.name_ne || u.name_en,
      phone: u.phone,
      role: "DEPOSITOR",
      base_savings_paisa: 0,
      base_debt_paisa: 0,
      share_capital_paisa: 0,
      is_fresh_signup: true,
    }));
  } catch {
    return [];
  }
}

export function getAllVerifiedMembers(): MemberRecord[] {
  const registered = getRegisteredMembersFromStorage();
  const map = new Map<string, MemberRecord>();
  for (const m of Object.values(VERIFIED_MEMBERS)) {
    map.set(m.member_id, m);
  }
  for (const r of registered) {
    if (!map.has(r.member_id)) {
      map.set(r.member_id, r);
    }
  }
  return Array.from(map.values());
}

export function getVerifiedMember(memberId: string): MemberRecord | null {
  const key = memberId.trim().toUpperCase();
  if (VERIFIED_MEMBERS[key]) return VERIFIED_MEMBERS[key];
  const registered = getRegisteredMembersFromStorage();
  return registered.find((m) => m.member_id === key) || null;
}

/**
 * Resolves the currently logged-in user:
 * - Fixed demo depositor (Sita Tamang) -> M0014 with demo balances
 * - Any newly signed-up user (DB or local) -> their Member ID starting at NPR 0.00
 */
export function resolveSessionMember(session: AuthSession | null): MemberRecord {
  if (!session) return VERIFIED_MEMBERS.M0014;

  const sessionId = (
    session.member_id ||
    (session.token?.startsWith("local-jwt-")
      ? session.token.replace("local-jwt-", "")
      : "")
  )
    .trim()
    .toUpperCase();

  if (sessionId) {
    const byId = getVerifiedMember(sessionId);
    if (byId) return byId;
  }

  const all = getAllVerifiedMembers();
  if (session.phone) {
    const byPhone = all.find((m) => m.phone === session.phone);
    if (byPhone) return byPhone;
  }

  return {
    member_id: sessionId || "M-NEW",
    coop_slug: session.coop_slug || "patan-saccos",
    name_en: session.user_name || "New Member",
    name_ne: session.user_name_ne || session.user_name || "नयाँ सदस्य",
    phone: session.phone || "",
    role: "DEPOSITOR",
    base_savings_paisa: 0,
    base_debt_paisa: 0,
    share_capital_paisa: 0,
    is_fresh_signup: true,
  };
}

export const SEED_TRANSACTIONS: LiveTransaction[] = [
  {
    id: "TX-2026-0841",
    coop_slug: "patan-saccos",
    timestamp: "10:15 NST",
    member_id: "M0014",
    member_name: "Sita Tamang",
    transaction_type: "DEPOSIT",
    payment_channel: "BANK_TRANSFER",
    amount_paisa: 2500000,
    reference_no: "NABIL-2026-8841",
    purpose: "Monthly Regular Savings",
    guarantor_role: "NONE",
    status: "COMMITTED",
  },
  {
    id: "TX-2026-0840",
    coop_slug: "patan-saccos",
    timestamp: "09:42 NST",
    member_id: "M0031",
    member_name: "Dipak Maharjan",
    transaction_type: "LOAN_DISBURSEMENT",
    payment_channel: "CONNECT_IPS",
    amount_paisa: 35000000,
    reference_no: "CIPS-2026-4410",
    purpose: "Agriculture & Greenhouse Equipment",
    guarantor_role: "PEER_MEMBER",
    guarantor_member_id: "M0021",
    interest_spread_pct: 4.8,
    tenure_months: 24,
    collateral_type: "PEER_GUARANTEE",
    status: "COMMITTED",
  },
];

export function getLiveTransactions(): LiveTransaction[] {
  if (typeof window === "undefined") return SEED_TRANSACTIONS;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return SEED_TRANSACTIONS;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : SEED_TRANSACTIONS;
  } catch {
    return SEED_TRANSACTIONS;
  }
}

export function addLiveTransaction(tx: LiveTransaction): LiveTransaction[] {
  const current = getLiveTransactions();
  const updated = [tx, ...current];
  if (typeof window !== "undefined") {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    window.dispatchEvent(new Event(EVENT_NAME));
  }
  return updated;
}

export function resetLiveTransactions(): LiveTransaction[] {
  if (typeof window !== "undefined") {
    localStorage.removeItem(STORAGE_KEY);
    window.dispatchEvent(new Event(EVENT_NAME));
  }
  return SEED_TRANSACTIONS;
}

export function subscribeLiveLedger(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (e: StorageEvent) => {
    if (!e.key || e.key === STORAGE_KEY || e.key === REGISTERED_USERS_KEY) {
      callback();
    }
  };
  window.addEventListener(EVENT_NAME, callback);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVENT_NAME, callback);
    window.removeEventListener("storage", onStorage);
  };
}

export function isDuplicateReference(
  refNo: string,
  txs: LiveTransaction[]
): boolean {
  const normalized = refNo.trim().toUpperCase();
  if (!normalized) return false;
  return txs.some((t) => t.reference_no.trim().toUpperCase() === normalized);
}

/**
 * Exact integer-paisa KPI engine (zero floating-point rounding drift).
 */
export function computeCoopLiveStats(
  baseDepositsPaisa: number,
  baseLiquidityPct: number,
  txs: LiveTransaction[]
) {
  const seedIds = new Set(SEED_TRANSACTIONS.map((s) => s.id));
  const addedTxs = txs.filter((t) => !seedIds.has(t.id));

  let depositsPaisa = baseDepositsPaisa;
  let liquidReservePaisa = Math.round(
    (baseDepositsPaisa * Math.round(baseLiquidityPct * 100)) / 10000
  );
  let newLoansDisbursedPaisa = 0;

  for (const tx of addedTxs) {
    if (tx.transaction_type === "DEPOSIT") {
      depositsPaisa += tx.amount_paisa;
      liquidReservePaisa += tx.amount_paisa;
    } else if (tx.transaction_type === "WITHDRAWAL") {
      depositsPaisa = Math.max(0, depositsPaisa - tx.amount_paisa);
      liquidReservePaisa = Math.max(0, liquidReservePaisa - tx.amount_paisa);
    } else if (tx.transaction_type === "LOAN_DISBURSEMENT") {
      newLoansDisbursedPaisa += tx.amount_paisa;
      liquidReservePaisa = Math.max(0, liquidReservePaisa - tx.amount_paisa);
    } else if (tx.transaction_type === "LOAN_REPAYMENT") {
      liquidReservePaisa += tx.amount_paisa;
    }
  }

  // Exact basis-point percentage to 2 decimals
  const liquidityPct =
    depositsPaisa > 0
      ? Number(((liquidReservePaisa * 100) / depositsPaisa).toFixed(2))
      : 0;

  return {
    depositsPaisa,
    liquidReservePaisa,
    liquidityPct,
    newLoansDisbursedPaisa,
  };
}

export function computeMemberLiveBalances(
  memberId: string,
  baseSavingsPaisa: number,
  baseDebtPaisa: number,
  txs: LiveTransaction[]
) {
  const seedIds = new Set(SEED_TRANSACTIONS.map((s) => s.id));
  const target = memberId.trim().toUpperCase();
  const memberNewTxs = txs.filter(
    (t) => !seedIds.has(t.id) && t.member_id.trim().toUpperCase() === target
  );

  let savingsPaisa = baseSavingsPaisa;
  let debtPaisa = baseDebtPaisa;

  for (const tx of memberNewTxs) {
    if (tx.transaction_type === "DEPOSIT") {
      savingsPaisa += tx.amount_paisa;
    } else if (tx.transaction_type === "WITHDRAWAL") {
      savingsPaisa = Math.max(0, savingsPaisa - tx.amount_paisa);
    } else if (tx.transaction_type === "LOAN_DISBURSEMENT") {
      debtPaisa += tx.amount_paisa;
    } else if (tx.transaction_type === "LOAN_REPAYMENT") {
      debtPaisa = Math.max(0, debtPaisa - tx.amount_paisa);
    }
  }

  const memberHistory = txs.filter(
    (t) => t.member_id.trim().toUpperCase() === target
  );

  return { savingsPaisa, debtPaisa, memberHistory };
}
