export interface VerifiedCoop {
  slug: string;
  coop_id: string;
  name_en: string;
  name_ne: string;
  short_en: string;
  short_ne: string;
  address_en: string;
  address_ne: string;
  logo_mark: string;
  reg_no: string;
  established_bs: string;
  theme: {
    primaryBg: string;
    primaryHover: string;
    logoBg: string;
    accentText: string;
    softBg: string;
    softBorder: string;
  };
  stats: {
    total_deposits_paisa: number;
    primary_capital_paisa: number;
    liquidity_pct: number;
    npl_pct: number;
    members_count: number;
    partner_bank_en: string;
    partner_bank_ne: string;
  };
}

export const BRAND_THEME = {
  navyDeep: "#0C2641",
  navyMid: "#1F3D61",
  gold: "#C09840",
  heroGradient:
    "bg-gradient-to-r from-[#0C2641] via-[#1F3D61] to-[#0C2641]",
  buttonGradient:
    "bg-gradient-to-r from-[#0C2641] to-[#1F3D61] hover:from-[#1F3D61] hover:to-[#0C2641]",
  goldBadge: "border-[#C09840] bg-[#FDF8EC] text-[#0C2641]",
  pageBg: "bg-[#F3F5F9]",
};

/**
 * Color-blind-safe Income (Green) & Loss/Debt (Red) semantic tokens.
 */
export const FINANCE_THEME = {
  incomeBg: "bg-[#ECFDF5]",
  incomeBorder: "border-[#15803D]",
  incomeText: "text-[#14532D]",
  debtBg: "bg-[#FEF2F2]",
  debtBorder: "border-[#B91C1C]",
  debtText: "text-[#991B1B]",
  warningBg: "bg-[#FDF8EC]",
  warningBorder: "border-[#C09840]",
  warningText: "text-[#0C2641]",
};

export const DEFAULT_COOP_SLUG = "patan-saccos";

const VERIFIED_COOPS: Record<string, VerifiedCoop> = {
  "patan-saccos": {
    slug: "patan-saccos",
    coop_id: "11111111-1111-4111-8111-111111111111",
    name_en: "Patan Samudayik SACCOS",
    name_ne: "पाटन सामुदायिक बचत तथा ऋण सहकारी संस्था लि.",
    short_en: "Patan SACCOS",
    short_ne: "पाटन सामुदायिक सहकारी",
    address_en: "Mangalbazar, Lalitpur-12",
    address_ne: "मङ्गलबजार, ललितपुर-१२",
    logo_mark: "पा",
    reg_no: "LALIT-SACCOS-2064-081",
    established_bs: "२०६४",
    theme: {
      primaryBg: "bg-gradient-to-r from-[#0C2641] to-[#1F3D61]",
      primaryHover: "hover:from-[#1F3D61] hover:to-[#0C2641]",
      logoBg: "bg-gradient-to-br from-[#0C2641] via-[#1F3D61] to-[#C09840]",
      accentText: "text-[#C09840]",
      softBg: "bg-gradient-to-r from-[#EEF3F9] via-white to-[#FDF8EC]",
      softBorder: "border-[#C09840]",
    },
    stats: {
      total_deposits_paisa: 4850000000, // NPR 4,85,00,000.00
      primary_capital_paisa: 420000000, // NPR 42,00,000.00
      liquidity_pct: 18.4,
      npl_pct: 3.1,
      members_count: 1420,
      partner_bank_en: "Nabil Bank Ltd. — Patan Branch",
      partner_bank_ne: "नबिल बैंक लि. — पाटन शाखा",
    },
  },
  "patan-aama-12": {
    slug: "patan-aama-12",
    coop_id: "22222222-2222-4222-8222-222222222222",
    name_en: "Patan Ward-12 Aama Samuha",
    name_ne: "पाटन वडा-१२ आमा बचत समूह",
    short_en: "Patan Aama Samuha",
    short_ne: "पाटन आमा समूह",
    address_en: "Ward-12, Lalitpur",
    address_ne: "वडा-१२, ललितपुर",
    logo_mark: "आ",
    reg_no: "WARD12-AAMA-2075-019",
    established_bs: "२०७५",
    theme: {
      primaryBg: "bg-gradient-to-r from-[#0C2641] via-[#1F3D61] to-[#8C6A23]",
      primaryHover: "hover:from-[#1F3D61] hover:to-[#0C2641]",
      logoBg: "bg-gradient-to-br from-[#C09840] via-[#1F3D61] to-[#0C2641]",
      accentText: "text-[#C09840]",
      softBg: "bg-gradient-to-r from-[#FDF8EC] via-white to-[#EEF3F9]",
      softBorder: "border-[#C09840]",
    },
    stats: {
      total_deposits_paisa: 34500000, // NPR 3,45,000.00
      primary_capital_paisa: 6000000,
      liquidity_pct: 24.5,
      npl_pct: 0.0,
      members_count: 68,
      partner_bank_en: "Rastriya Banijya Bank — Pulchowk",
      partner_bank_ne: "राष्ट्रिय वाणिज्य बैंक — पुल्चोक",
    },
  },
};

export function getVerifiedCoop(slug?: string | null): VerifiedCoop | null {
  if (!slug) return null;
  return VERIFIED_COOPS[slug.trim().toLowerCase()] || null;
}

export function getAllVerifiedCoops(): VerifiedCoop[] {
  return Object.values(VERIFIED_COOPS);
}
