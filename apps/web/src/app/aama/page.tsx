"use client";

import { useEffect, useState } from "react";
import {
  Users,
  CheckCircle2,
  ShieldCheck,
  Lock,
  Wallet,
  Calendar,
  FileText,
  AlertTriangle,
  ArrowUpRight,
  ArrowDownRight,
  RotateCcw,
  Plus,
  Download,
  Printer,
} from "lucide-react";
import {
  AuthSession,
  formatNPR,
  getAuth,
  localizeDigits,
  nprToPaisa,
} from "@/lib/api";
import { BRAND_THEME, FINANCE_THEME, getVerifiedCoop } from "@/lib/coops";
import { useLanguage } from "@/lib/i18n";
import {
  downloadStatementCSV,
  openPrintableBankStatement,
  StatementLang,
  StatementRow,
} from "@/lib/statementExport";
import { sha256Hex } from "@/lib/webcrypto";

type AamaTab = "meeting" | "loans" | "minutes";

interface AamaMember {
  id: string;
  name_ne: string;
  name_en: string;
  phone: string;
  monthly_due_paisa: number;
  paid_this_month: boolean;
  total_saved_paisa: number;
}

interface CommunityLoan {
  id: string;
  borrower_id: string;
  borrower_name: string;
  witness_name: string;
  purpose: string;
  amount_paisa: number;
  interest_pct: number;
  status: "ACTIVE" | "REPAID";
  issued_at: string;
}

interface SealedMinute {
  id: string;
  meeting_date: string;
  attendance_count: number;
  total_collected_paisa: number;
  resolution: string;
  sealed_hash: string;
  sealed_at: string;
}

interface AamaState {
  baseCashPaisa: number;
  members: AamaMember[];
  loans: CommunityLoan[];
  minutes: SealedMinute[];
}

const STORAGE_KEY = "sahakarishield_aama_v1";

const INITIAL_AAMA_STATE: AamaState = {
  baseCashPaisa: 34500000,
  members: [
    {
      id: "A001",
      name_ne: "माया गुरुङ (अध्यक्ष)",
      name_en: "Maya Gurung (Chair)",
      phone: "9841889900",
      monthly_due_paisa: 100000,
      paid_this_month: true,
      total_saved_paisa: 6200000,
    },
    {
      id: "A002",
      name_ne: "सुनिता शाक्य (कोषाध्यक्ष)",
      name_en: "Sunita Shakya (Treasurer)",
      phone: "9841772211",
      monthly_due_paisa: 100000,
      paid_this_month: true,
      total_saved_paisa: 6000000,
    },
    {
      id: "A003",
      name_ne: "लक्ष्मी महर्जन",
      name_en: "Laxmi Maharjan",
      phone: "9841553322",
      monthly_due_paisa: 100000,
      paid_this_month: false,
      total_saved_paisa: 5800000,
    },
    {
      id: "A004",
      name_ne: "गीता तामाङ",
      name_en: "Gita Tamang",
      phone: "9841664433",
      monthly_due_paisa: 100000,
      paid_this_month: false,
      total_saved_paisa: 5500000,
    },
    {
      id: "A005",
      name_ne: "देवी श्रेष्ठ",
      name_en: "Devi Shrestha",
      phone: "9841335544",
      monthly_due_paisa: 100000,
      paid_this_month: true,
      total_saved_paisa: 6100000,
    },
    {
      id: "A006",
      name_ne: "सरिता राई",
      name_en: "Sarita Rai",
      phone: "9841226655",
      monthly_due_paisa: 100000,
      paid_this_month: false,
      total_saved_paisa: 4900000,
    },
  ],
  loans: [
    {
      id: "ALN-2026-014",
      borrower_id: "A003",
      borrower_name: "Laxmi Maharjan",
      witness_name: "Sunita Shakya (Treasurer)",
      purpose: "Handloom Weaving Yarn Purchase",
      amount_paisa: 4500000,
      interest_pct: 10,
      status: "ACTIVE",
      issued_at: "2026-12-01",
    },
    {
      id: "ALN-2026-011",
      borrower_id: "A005",
      borrower_name: "Devi Shrestha",
      witness_name: "Maya Gurung (Chair)",
      purpose: "Vegetable Stall Expansion",
      amount_paisa: 3000000,
      interest_pct: 10,
      status: "REPAID",
      issued_at: "2026-10-15",
    },
  ],
  minutes: [],
};

export default function AamaSamuhaPage() {
  const { lang, t } = useLanguage();
  const [session, setSession] = useState<AuthSession | null>(null);
  const [activeTab, setActiveTab] = useState<AamaTab>("meeting");
  const [state, setState] = useState<AamaState>(INITIAL_AAMA_STATE);
  const [hydrated, setHydrated] = useState(false);
  const [statementLang, setStatementLang] = useState<StatementLang>(lang);

  const [borrowerId, setBorrowerId] = useState("A004");
  const [witnessId, setWitnessId] = useState("A002");
  const [loanNPR, setLoanNPR] = useState("25000");
  const [loanPurpose, setLoanPurpose] = useState("Tailoring Machine Purchase");
  const [loanError, setLoanError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [resolutionText, setResolutionText] = useState(
    "पाटन वडा-१२ आमा समूहको मासिक बैठक बसी बचत संकलन तथा लघु-कर्जा अनुमोदन गरियो।"
  );
  const [sealingMinute, setSealingMinute] = useState(false);

  useEffect(() => {
    setStatementLang(lang);
  }, [lang]);

  useEffect(() => {
    setSession(getAuth());
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as AamaState;
        if (parsed && Array.isArray(parsed.members)) {
          setState(parsed);
        }
      }
    } catch {
      // ignore storage read error
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage write error
    }
  }, [state, hydrated]);

  const aamaCoop = getVerifiedCoop("patan-aama-12")!;

  const totalSavingsPoolPaisa = state.members.reduce(
    (sum, m) => sum + m.total_saved_paisa,
    0
  );
  const activeLoansPaisa = state.loans
    .filter((l) => l.status === "ACTIVE")
    .reduce((sum, l) => sum + l.amount_paisa, 0);
  const availableCashPaisa = Math.max(
    0,
    totalSavingsPoolPaisa - activeLoansPaisa
  );
  const singleLoanCapPaisa = Math.floor((totalSavingsPoolPaisa * 25) / 100);

  const paidCount = state.members.filter((m) => m.paid_this_month).length;
  const collectedThisMonthPaisa = state.members
    .filter((m) => m.paid_this_month)
    .reduce((sum, m) => sum + m.monthly_due_paisa, 0);

  const buildAamaStatement = () => {
    const todayStr = new Date().toISOString().slice(0, 10);
    let running = Math.max(0, totalSavingsPoolPaisa - collectedThisMonthPaisa);

    const rows: StatementRow[] = [
      {
        date: "Opening",
        refNo: "B/F",
        particulars_en: "Group Savings Pool Brought Forward (Prior Months)",
        particulars_ne: "अघिल्लो महिनासम्मको समूह बचत कोष (Opening B/F)",
        debitPaisa: 0,
        creditPaisa: 0,
        balancePaisa: running,
      },
    ];

    for (const m of state.members) {
      if (m.paid_this_month) {
        running += m.monthly_due_paisa;
        rows.push({
          date: todayStr,
          refNo: `SAV-${m.id}`,
          particulars_en: `Monthly Savings Collected — ${m.name_en}`,
          particulars_ne: `मासिक बचत संकलन — ${m.name_ne}`,
          debitPaisa: 0,
          creditPaisa: m.monthly_due_paisa,
          balancePaisa: running,
        });
      }
    }

    for (const loan of [...state.loans].reverse()) {
      running = Math.max(0, running - loan.amount_paisa);
      rows.push({
        date: loan.issued_at,
        refNo: loan.id,
        particulars_en: `Micro-Loan Issued — ${loan.borrower_name} (${loan.purpose})`,
        particulars_ne: `आन्तरिक लघु-कर्जा प्रवाह — ${loan.borrower_name} (${loan.purpose})`,
        debitPaisa: loan.amount_paisa,
        creditPaisa: 0,
        balancePaisa: running,
      });

      if (loan.status === "REPAID") {
        running += loan.amount_paisa;
        rows.push({
          date: todayStr,
          refNo: `${loan.id}-RP`,
          particulars_en: `Micro-Loan Principal Repaid — ${loan.borrower_name}`,
          particulars_ne: `आन्तरिक लघु-कर्जा चुक्ता — ${loan.borrower_name}`,
          debitPaisa: 0,
          creditPaisa: loan.amount_paisa,
          balancePaisa: running,
        });
      }
    }

    const meta = {
      coopName_en: aamaCoop.name_en,
      coopName_ne: aamaCoop.name_ne,
      coopAddress_en: aamaCoop.address_en,
      coopAddress_ne: aamaCoop.address_ne,
      accountHolder_en: `${session?.user_name || "Maya Gurung"} (Group Fund)`,
      accountHolder_ne: `${session?.user_name_ne || "माया गुरुङ"} (समूह कोष)`,
      accountId: "PATAN-AAMA-12",
      phone: session?.phone || "9841889900",
      statementTitle_en: "Aama Samuha Fund & Cash-Box Statement",
      statementTitle_ne: "आमा समूह बचत कोष तथा नगद विवरण",
      closingBalancePaisa: availableCashPaisa,
    };

    return { meta, rows };
  };

  const handleDownloadCSV = () => {
    const { meta, rows } = buildAamaStatement();
    downloadStatementCSV(
      meta,
      rows,
      "Aama_Samuha_Group_Statement.csv",
      statementLang
    );
  };

  const handleOpenBankStatement = () => {
    const { meta, rows } = buildAamaStatement();
    openPrintableBankStatement(meta, rows, statementLang);
  };

  const toggleMonthlyPayment = (memberId: string) => {
    setNotice(null);
    setState((prev) => ({
      ...prev,
      members: prev.members.map((m) => {
        if (m.id !== memberId) return m;
        const nextPaid = !m.paid_this_month;
        return {
          ...m,
          paid_this_month: nextPaid,
          total_saved_paisa: nextPaid
            ? m.total_saved_paisa + m.monthly_due_paisa
            : Math.max(0, m.total_saved_paisa - m.monthly_due_paisa),
        };
      }),
    }));
  };

  const handleIssueLoan = (e: React.FormEvent) => {
    e.preventDefault();
    setLoanError(null);
    setNotice(null);

    const amountPaisa = nprToPaisa(loanNPR);
    const borrower = state.members.find((m) => m.id === borrowerId);
    const witness = state.members.find((m) => m.id === witnessId);

    if (!borrower || !witness) {
      setLoanError(
        t(
          "कृपया मान्य ऋणी र साक्षी सदस्य छान्नुहोस्।",
          "Please select a valid borrower and witness member."
        )
      );
      return;
    }

    if (borrower.id === witness.id) {
      setLoanError(
        t(
          "ऋणी आफैँ साक्षी (जमानत) बस्न पाउँदैनन्। अर्को सदस्य छान्नुहोस्।",
          "Borrower cannot be their own witness. Please choose a different group member."
        )
      );
      return;
    }

    if (amountPaisa <= 0) {
      setLoanError(
        t("कर्जा रकम शून्यभन्दा बढी हुनुपर्छ।", "Loan amount must be positive.")
      );
      return;
    }

    if (amountPaisa > availableCashPaisa) {
      setLoanError(
        t(
          `समूह कोषमा पर्याप्त नगद छैन! उपलब्ध नगद: ${formatNPR(
            availableCashPaisa,
            lang
          )}`,
          `Insufficient group cash! Available fund: ${formatNPR(
            availableCashPaisa,
            lang
          )}`
        )
      );
      return;
    }

    const borrowerActiveLoansPaisa = state.loans
      .filter((l) => l.status === "ACTIVE" && l.borrower_id === borrower.id)
      .reduce((sum, l) => sum + l.amount_paisa, 0);

    if (borrowerActiveLoansPaisa + amountPaisa > singleLoanCapPaisa) {
      const remainingCap = Math.max(0, singleLoanCapPaisa - borrowerActiveLoansPaisa);
      setLoanError(
        t(
          `समूह नियम: एउटै सदस्यको कुल सक्रिय ऋण कोषको २५% (${formatNPR(
            singleLoanCapPaisa,
            lang
          )}) भन्दा बढी हुन मिल्दैन। बाँकी सीमा: ${formatNPR(remainingCap, lang)}`,
          `Group rule: Borrower's total active loans cannot exceed 25% of pool (${formatNPR(
            singleLoanCapPaisa,
            lang
          )}). Remaining cap: ${formatNPR(remainingCap, lang)}`
        )
      );
      return;
    }

    const newLoan: CommunityLoan = {
      id: `ALN-2026-${Math.floor(100 + Math.random() * 900)}`,
      borrower_id: borrower.id,
      borrower_name: borrower.name_en,
      witness_name: witness.name_en,
      purpose: loanPurpose.trim(),
      amount_paisa: amountPaisa,
      interest_pct: 10,
      status: "ACTIVE",
      issued_at: new Date().toISOString().slice(0, 10),
    };

    setState((prev) => ({
      ...prev,
      loans: [newLoan, ...prev.loans],
    }));

    setNotice(
      t(
        `✓ ${borrower.name_ne} लाई ${formatNPR(
          amountPaisa,
          lang
        )} आन्तरिक लघु-कर्जा स्वीकृत भयो (साक्षी: ${witness.name_ne})।`,
        `✓ Approved ${formatNPR(amountPaisa, lang)} micro-loan for ${
          borrower.name_en
        } (Witness: ${witness.name_en}).`
      )
    );
  };

  const handleMarkRepaid = (loanId: string) => {
    setState((prev) => ({
      ...prev,
      loans: prev.loans.map((l) =>
        l.id === loanId ? { ...l, status: "REPAID" } : l
      ),
    }));
    setNotice(
      t(
        `✓ कर्जा ${localizeDigits(loanId, lang)} चुक्ता भयो — रकम पुनः समूह कोषमा फर्कियो।`,
        `✓ Loan ${loanId} marked repaid — cash returned to group pool.`
      )
    );
  };

  const handleSealMinutes = async (e: React.FormEvent) => {
    e.preventDefault();
    setSealingMinute(true);
    setNotice(null);

    const today = new Date().toISOString().slice(0, 10);
    const timeStr =
      new Date().toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
      }) + " NST";

    const payload = `patan-aama-12|${today}|attendance:${paidCount}/${state.members.length}|collected:${collectedThisMonthPaisa}|pool:${totalSavingsPoolPaisa}|${resolutionText.trim()}`;
    const hash = await sha256Hex(payload);

    const entry: SealedMinute = {
      id: `MIN-2026-${Math.floor(100 + Math.random() * 900)}`,
      meeting_date: today,
      attendance_count: paidCount,
      total_collected_paisa: collectedThisMonthPaisa,
      resolution: resolutionText.trim(),
      sealed_hash: hash,
      sealed_at: timeStr,
    };

    setState((prev) => ({
      ...prev,
      minutes: [entry, ...prev.minutes],
    }));
    setNotice(
      t(
        `✓ बैठक निर्णय पुस्तिका SHA-256 द्वारा सिल गरियो (${hash.slice(0, 16)}...)।`,
        `✓ Meeting minutes cryptographically sealed with SHA-256 (${hash.slice(0, 16)}...).`
      )
    );
    setSealingMinute(false);
  };

  const handleReset = () => {
    localStorage.removeItem(STORAGE_KEY);
    setState(INITIAL_AAMA_STATE);
    setLoanError(null);
    setNotice(
      t(
        "✓ आमा समूह डेमो डाटा रिसेट गरियो।",
        "✓ Aama Samuha demo ledger reset."
      )
    );
  };

  return (
    <div className={`min-h-screen px-4 py-6 sm:px-6 ${BRAND_THEME.pageBg}`}>
      <div className="mx-auto max-w-6xl space-y-6">
        {/* TOP NAVY & GOLD HEADER WITH BILINGUAL STATEMENT DOWNLOAD */}
        <section
          className={`flex flex-col justify-between gap-4 rounded-3xl border-2 border-[#C09840] p-6 text-white shadow-md ${BRAND_THEME.heroGradient}`}
        >
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
            <div>
              <p className="text-xs font-extrabold tracking-wide text-[#E5D3A3] uppercase">
                {lang === "ne" ? aamaCoop.name_ne : aamaCoop.name_en} •{" "}
                {lang === "ne"
                  ? session?.user_name_ne || "माया गुरुङ"
                  : session?.user_name || "Maya Gurung"}
              </p>
              <h1 className="mt-1 text-2xl font-extrabold text-white">
                {t(
                  "आमा समूह बचत तथा बैठक पोर्टल",
                  "Aama Samuha Women's Savings & Meeting Portal"
                )}
              </h1>
              <p className="mt-0.5 text-sm font-semibold text-[#E5D3A3]">
                {t(
                  "पाटन वडा-१२ — पारदर्शी मासिक बचत, साक्षी सहित लघु-कर्जा र छेडछाड-रहित निर्णय पुस्तिका",
                  "Patan Ward-12 — Transparent monthly collection, peer-witnessed micro-loans & sealed meeting minutes"
                )}
              </p>
            </div>

            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 self-start rounded-xl border-2 border-[#C09840] bg-[#0C2641]/70 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-[#1F3D61] lg:self-auto"
            >
              <RotateCcw className="h-4 w-4 text-[#C09840]" />
              {t("डेमो रिसेट", "Reset Demo")}
            </button>
          </div>

          {/* Statement Language Selector + Download Buttons */}
          <div className="flex flex-wrap items-center gap-2.5 border-t border-[#C09840]/40 pt-4">
            <div className="inline-flex items-center rounded-xl border-2 border-[#C09840] bg-[#0C2641] p-1 text-xs font-extrabold">
              <span className="px-2 text-[#E5D3A3]">
                {t("स्टेटमेन्ट भाषा:", "Statement:")}
              </span>
              <button
                type="button"
                onClick={() => setStatementLang("ne")}
                className={`rounded-lg px-2.5 py-1 transition ${
                  statementLang === "ne"
                    ? "bg-[#C09840] text-[#0C2641]"
                    : "text-white hover:bg-[#1F3D61]"
                }`}
              >
                नेपाली
              </button>
              <button
                type="button"
                onClick={() => setStatementLang("en")}
                className={`rounded-lg px-2.5 py-1 transition ${
                  statementLang === "en"
                    ? "bg-[#C09840] text-[#0C2641]"
                    : "text-white hover:bg-[#1F3D61]"
                }`}
              >
                English
              </button>
            </div>

            <button
              type="button"
              onClick={handleDownloadCSV}
              className="inline-flex items-center gap-1.5 rounded-xl border-2 border-[#C09840] bg-[#0C2641]/70 px-3.5 py-2 text-xs font-extrabold text-white transition hover:bg-[#1F3D61]"
            >
              <Download className="h-4 w-4 text-[#C09840]" />
              {t("CSV डाउनलोड", "Download CSV")}
            </button>

            <button
              type="button"
              onClick={handleOpenBankStatement}
              className="inline-flex items-center gap-1.5 rounded-xl border-2 border-[#C09840] bg-[#C09840] px-3.5 py-2 text-xs font-extrabold text-[#0C2641] transition hover:bg-[#D4AE56]"
            >
              <Printer className="h-4 w-4" />
              {t(
                "बैंक-शैली स्टेटमेन्ट (प्रिन्ट / PDF)",
                "Bank-Style Statement (Print / PDF)"
              )}
            </button>
          </div>
        </section>

        {notice && (
          <div
            role="status"
            className={`flex items-center gap-2.5 rounded-2xl border-2 px-4 py-3 text-sm font-extrabold ${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder} ${FINANCE_THEME.incomeText}`}
          >
            <CheckCircle2 className="h-5 w-5 shrink-0" />
            <span>{notice}</span>
          </div>
        )}

        {/* 4 LIVE GROUP FUND KPIs */}
        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div
            className={`rounded-2xl border-2 p-4 ${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`}
          >
            <div className="flex items-center justify-between text-xs font-extrabold text-[#0C2641]">
              <span>{t("कुल जम्मा बचत (Gross Pool)", "Gross Savings Pool")}</span>
              <Wallet className="h-4 w-4 text-[#14532D]" />
            </div>
            <p className="mt-2 whitespace-nowrap text-xl font-extrabold text-[#14532D]">
              + {formatNPR(totalSavingsPoolPaisa, lang)}
            </p>
            <p className="mt-1 text-xs font-bold text-neutral-800">
              ✓ {localizeDigits(state.members.length, lang)}{" "}
              {t("सदस्य • कर्जापछिको नगद दायाँ हेर्नुहोस्", "Mothers • Net cash shown in Pool Card")}
            </p>
          </div>

          <div
            className={`rounded-2xl border-2 p-4 ${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`}
          >
            <div className="flex items-center justify-between text-xs font-extrabold text-[#0C2641]">
              <span>{t("सक्रिय आन्तरिक कर्जा", "Active Community Loans")}</span>
              <ArrowDownRight className="h-4 w-4 text-[#991B1B]" />
            </div>
            <p className="mt-2 whitespace-nowrap text-xl font-extrabold text-[#991B1B]">
              - {formatNPR(activeLoansPaisa, lang)}
            </p>
            <p className="mt-1 text-xs font-bold text-neutral-800">
              {localizeDigits(
                state.loans.filter((l) => l.status === "ACTIVE").length,
                lang
              )}{" "}
              {t("वटा चालु कर्जा", "active micro-loans")}
            </p>
          </div>

          <div className="rounded-2xl border-2 border-[#C09840] bg-gradient-to-br from-[#FDF8EC] to-white p-4">
            <div className="flex items-center justify-between text-xs font-extrabold text-[#0C2641]">
              <span>{t("कर्जापछिको उपलब्ध कोष (Net)", "Net Available Capital")}</span>
              <ShieldCheck className="h-4 w-4 text-[#C09840]" />
            </div>
            <p className="mt-2 whitespace-nowrap text-xl font-extrabold text-[#0C2641]">
              {formatNPR(availableCashPaisa, lang)}
            </p>
            <p className="mt-1 text-xs font-bold text-neutral-800">
              {t("बचत − सक्रिय कर्जा • २५% सीमा:", "Pool − Active Loans • 25% Cap:")}{" "}
              {formatNPR(singleLoanCapPaisa, lang)}
            </p>
          </div>

          <div className="rounded-2xl border-2 border-[#1F3D61]/30 bg-white p-4">
            <div className="flex items-center justify-between text-xs font-extrabold text-[#0C2641]">
              <span>{t("यो महिनाको संकलन", "This Month's Collection")}</span>
              <Calendar className="h-4 w-4 text-[#1F3D61]" />
            </div>
            <p className="mt-2 whitespace-nowrap text-xl font-extrabold text-[#0C2641]">
              {localizeDigits(paidCount, lang)} /{" "}
              {localizeDigits(state.members.length, lang)}{" "}
              {t("जना", "Paid")}
            </p>
            <p className="mt-1 text-xs font-bold text-[#14532D]">
              + {formatNPR(collectedThisMonthPaisa, lang)}
            </p>
          </div>
        </section>

        {/* TABS */}
        <div className="flex flex-wrap gap-2 border-b-2 border-[#1F3D61]/25 pb-2">
          {[
            {
              key: "meeting",
              label: t("मासिक बचत संकलन", "Monthly Savings Checklist"),
              icon: Users,
            },
            {
              key: "loans",
              label: t("आन्तरिक लघु-कर्जा", "Community Micro-Loans"),
              icon: Wallet,
            },
            {
              key: "minutes",
              label: t("बैठक निर्णय र सिल", "Meeting Minutes & SHA-256 Seal"),
              icon: FileText,
            },
          ].map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key as AamaTab)}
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

        {/* TAB 1: MONTHLY SAVINGS CHECKLIST */}
        {activeTab === "meeting" && (
          <section className="rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-extrabold text-[#0C2641]">
                  {t(
                    "पुस २०८३ — मासिक बचत हाजिरी (प्रति सदस्य रु. १,०००)",
                    "Monthly Savings Roll Call (NPR 1,000 per Member)"
                  )}
                </h2>
                <p className="text-xs font-semibold text-neutral-700">
                  {t(
                    "कुनै पनि सदस्यको अगाडि थिचेर आजको बचत लाइभ दर्ता गर्नुहोस्।",
                    "Tap the button next to any mother to record or undo today's monthly savings live."
                  )}
                </p>
              </div>
              <span className="rounded-full border-2 border-[#15803D] bg-[#ECFDF5] px-3 py-1 text-xs font-extrabold text-[#14532D]">
                ✓ {localizeDigits(paidCount, lang)}/
                {localizeDigits(state.members.length, lang)}{" "}
                {t("सदस्यले जम्मा गर्नुभयो", "Paid")}
              </span>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              {state.members.map((m) => (
                <div
                  key={m.id}
                  className={`flex items-center justify-between gap-3 rounded-2xl border-2 p-4 ${
                    m.paid_this_month
                      ? "border-[#15803D] bg-[#ECFDF5]"
                      : "border-[#1F3D61]/25 bg-[#F8FAFC]"
                  }`}
                >
                  <div>
                    <p className="text-sm font-extrabold text-[#0C2641]">
                      {lang === "ne" ? m.name_ne : m.name_en}
                    </p>
                    <p className="mt-0.5 font-mono text-xs font-semibold text-neutral-700">
                      {localizeDigits(m.id, lang)} •{" "}
                      {localizeDigits(m.phone, lang)}
                    </p>
                    <p className="mt-1 text-xs font-extrabold text-[#14532D]">
                      {t("जम्मा बचत:", "Total Saved:")}{" "}
                      {formatNPR(m.total_saved_paisa, lang)}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => toggleMonthlyPayment(m.id)}
                    className={`shrink-0 rounded-xl border-2 px-3.5 py-2.5 text-xs font-extrabold transition ${
                      m.paid_this_month
                        ? "border-[#15803D] bg-white text-[#14532D] hover:bg-neutral-100"
                        : "border-[#0C2641] bg-[#14532D] text-white hover:bg-[#0D3B20]"
                    }`}
                  >
                    {m.paid_this_month
                      ? t("✓ जम्मा भयो", "✓ Paid (Undo)")
                      : t("+ रु. १,००० लिनुहोस्", "+ Collect NPR 1,000")}
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* TAB 2: COMMUNITY MICRO-LOANS */}
        {activeTab === "loans" && (
          <div className="grid gap-6 lg:grid-cols-12">
            <form
              onSubmit={handleIssueLoan}
              className="space-y-4 rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs lg:col-span-6"
            >
              <h2 className="text-lg font-extrabold text-[#0C2641]">
                {t(
                  "नयाँ आन्तरिक लघु-कर्जा स्वीकृति",
                  "Approve New Community Micro-Loan"
                )}
              </h2>

              {loanError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-2xl border-2 border-[#B91C1C] bg-[#FEF2F2] p-3.5 text-xs font-extrabold text-[#991B1B]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{loanError}</span>
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-bold text-[#0C2641]">
                    {t("ऋणी सदस्य *", "Borrower Member *")}
                  </label>
                  <select
                    value={borrowerId}
                    onChange={(e) => setBorrowerId(e.target.value)}
                    className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-3 py-2.5 text-sm font-bold text-[#0C2641]"
                  >
                    {state.members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {localizeDigits(m.id, lang)} —{" "}
                        {lang === "ne" ? m.name_ne : m.name_en}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-sm font-bold text-[#0C2641]">
                    {t("साक्षी सदस्य (अर्को आमा) *", "Peer Witness *")}
                  </label>
                  <select
                    value={witnessId}
                    onChange={(e) => setWitnessId(e.target.value)}
                    className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-3 py-2.5 text-sm font-bold text-[#0C2641]"
                  >
                    {state.members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {localizeDigits(m.id, lang)} —{" "}
                        {lang === "ne" ? m.name_ne : m.name_en}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-sm font-bold text-[#0C2641]">
                    {t("कर्जा रकम (NPR) *", "Loan Amount (NPR) *")}
                  </label>
                  <input
                    type="number"
                    min="100"
                    step="0.01"
                    required
                    value={loanNPR}
                    onChange={(e) => setLoanNPR(e.target.value)}
                    className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-3 py-2.5 text-base font-extrabold text-[#0C2641]"
                  />
                  <p className="mt-1 text-xs font-bold text-neutral-700">
                    {t("अधिकतम सीमा:", "Max 25% Cap:")}{" "}
                    {formatNPR(singleLoanCapPaisa, lang)}
                  </p>
                </div>

                <div>
                  <label className="mb-1 block text-sm font-bold text-[#0C2641]">
                    {t("प्रयोजन *", "Purpose *")}
                  </label>
                  <input
                    type="text"
                    required
                    value={loanPurpose}
                    onChange={(e) => setLoanPurpose(e.target.value)}
                    className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-3 py-2.5 text-sm font-bold text-[#0C2641]"
                  />
                </div>
              </div>

              <button
                type="submit"
                className={`flex w-full items-center justify-center gap-2 rounded-xl border-2 border-[#C09840] py-3.5 text-sm font-extrabold text-white transition ${BRAND_THEME.buttonGradient}`}
              >
                <Plus className="h-4 w-4 text-[#C09840]" />
                {t(
                  "लघु-कर्जा स्वीकृत गरी कोषबाट भुक्तानी गर्नुहोस्",
                  "Approve & Disburse Community Loan"
                )}
              </button>
            </form>

            <div className="rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs lg:col-span-6">
              <h2 className="mb-4 text-lg font-extrabold text-[#0C2641]">
                {t("आन्तरिक कर्जा विवरण", "Community Micro-Loan Ledger")}
              </h2>

              <div className="space-y-3">
                {state.loans.map((loan) => {
                  const isActive = loan.status === "ACTIVE";
                  return (
                    <div
                      key={loan.id}
                      className="rounded-2xl border-2 border-[#1F3D61]/20 bg-[#F8FAFC] p-4"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-sm font-extrabold text-[#0C2641]">
                            {loan.borrower_name}{" "}
                            <span className="font-mono text-xs text-neutral-700">
                              ({localizeDigits(loan.borrower_id, lang)})
                            </span>
                          </p>
                          <p className="mt-0.5 text-xs font-bold text-neutral-800">
                            {loan.purpose}
                          </p>
                          <p className="mt-1 text-xs font-semibold text-neutral-700">
                            {t("साक्षी:", "Witness:")} {loan.witness_name} •{" "}
                            {localizeDigits(loan.issued_at, lang)}
                          </p>
                        </div>

                        <div className="text-right">
                          <p
                            className={`flex items-center justify-end gap-1 text-sm font-extrabold ${
                              isActive ? "text-[#991B1B]" : "text-[#14532D]"
                            }`}
                          >
                            {isActive ? (
                              <ArrowDownRight className="h-4 w-4" />
                            ) : (
                              <ArrowUpRight className="h-4 w-4" />
                            )}
                            {formatNPR(loan.amount_paisa, lang)}
                          </p>
                          {isActive ? (
                            <button
                              type="button"
                              onClick={() => handleMarkRepaid(loan.id)}
                              className="mt-2 rounded-lg border-2 border-[#15803D] bg-[#ECFDF5] px-2.5 py-1 text-xs font-extrabold text-[#14532D] hover:bg-emerald-100"
                            >
                              ✓ {t("चुक्ता गर्नुहोस्", "Mark Repaid")}
                            </button>
                          ) : (
                            <span className="mt-1.5 inline-block rounded-full border border-[#15803D] bg-[#ECFDF5] px-2.5 py-0.5 text-[11px] font-extrabold text-[#14532D]">
                              ✓ {t("चुक्ता भयो", "REPAID")}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: MEETING MINUTES & SHA-256 SEAL */}
        {activeTab === "minutes" && (
          <div className="grid gap-6 lg:grid-cols-12">
            <form
              onSubmit={handleSealMinutes}
              className="space-y-4 rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs lg:col-span-6"
            >
              <h2 className="text-lg font-extrabold text-[#0C2641]">
                {t(
                  "मासिक बैठक निर्णय पुस्तिका सिल गर्नुहोस्",
                  "Seal Monthly Meeting Minutes (Tamper-Proof)"
                )}
              </h2>
              <p className="text-xs font-semibold text-neutral-700">
                {t(
                  "कागजी रजिस्टरमा पछि कसैले अङ्क सच्याउन नसकोस् भनी आजको उपस्थिति र संकलित रकम SHA-256 मा सिल हुन्छ।",
                  "Locks today's attendance, collected cash, and group resolution with SHA-256 so paper registers cannot be silently edited later."
                )}
              </p>

              <div className="rounded-2xl border-2 border-[#C09840] bg-[#FDF8EC] p-3.5 text-xs font-bold text-[#0C2641]">
                <p>
                  {t("उपस्थिति:", "Attendance:")}{" "}
                  {localizeDigits(paidCount, lang)} /{" "}
                  {localizeDigits(state.members.length, lang)}{" "}
                  {t("जना", "members")}
                </p>
                <p className="mt-1 text-[#14532D]">
                  {t("आज संकलित रकम:", "Collected Today:")} +{" "}
                  {formatNPR(collectedThisMonthPaisa, lang)}
                </p>
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-bold text-[#0C2641]">
                  {t("बैठकको निर्णय (Resolution) *", "Meeting Resolution *")}
                </label>
                <textarea
                  rows={3}
                  required
                  value={resolutionText}
                  onChange={(e) => setResolutionText(e.target.value)}
                  className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white p-3 text-sm font-semibold text-[#0C2641]"
                />
              </div>

              <button
                type="submit"
                disabled={sealingMinute}
                className={`flex w-full items-center justify-center gap-2 rounded-xl border-2 border-[#C09840] py-3.5 text-sm font-extrabold text-white transition disabled:opacity-50 ${BRAND_THEME.buttonGradient}`}
              >
                <Lock className="h-4 w-4 text-[#C09840]" />
                {sealingMinute
                  ? t("सिल हुँदैछ...", "Sealing...")
                  : t(
                      "बैठक निर्णय SHA-256 मा सिल गर्नुहोस्",
                      "Seal Minutes with SHA-256"
                    )}
              </button>
            </form>

            <div className="rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-xs lg:col-span-6">
              <h2 className="mb-4 text-lg font-extrabold text-[#0C2641]">
                {t("सिल भएका बैठक निर्णयहरू", "Sealed Meeting Records")}
              </h2>

              {state.minutes.length === 0 ? (
                <p className="rounded-2xl border-2 border-dashed border-[#1F3D61]/30 bg-[#F8FAFC] p-6 text-center text-sm font-bold text-neutral-700">
                  {t(
                    "अहिलेसम्म कुनै निर्णय सिल गरिएको छैन। बायाँतर्फबाट आजको बैठक सिल गर्नुहोस्।",
                    "No sealed minutes yet. Seal today's meeting resolution on the left."
                  )}
                </p>
              ) : (
                <div className="space-y-3">
                  {state.minutes.map((min) => (
                    <div
                      key={min.id}
                      className="rounded-2xl border-2 border-[#15803D] bg-[#ECFDF5] p-4"
                    >
                      <div className="flex items-center justify-between text-xs font-extrabold text-[#14532D]">
                        <span>
                          ✓ {localizeDigits(min.id, lang)} •{" "}
                          {localizeDigits(min.meeting_date, lang)}
                        </span>
                        <span>{localizeDigits(min.sealed_at, lang)}</span>
                      </div>
                      <p className="mt-2 text-sm font-bold text-[#0C2641]">
                        {min.resolution}
                      </p>
                      <p className="mt-2 text-xs font-extrabold text-[#14532D]">
                        {t("उपस्थिति:", "Attendance:")}{" "}
                        {localizeDigits(min.attendance_count, lang)} •{" "}
                        {t("संकलन:", "Collected:")}{" "}
                        {formatNPR(min.total_collected_paisa, lang)}
                      </p>
                      <p className="mt-2 break-all font-mono text-[11px] font-bold text-neutral-800">
                        SHA-256: {min.sealed_hash}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
