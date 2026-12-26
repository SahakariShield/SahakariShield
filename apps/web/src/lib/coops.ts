export interface VerifiedCoop {
  slug: string;
  coop_id: string;
  name_en: string;
  name_ne: string;
  short_en: string;
  short_ne: string;
  reg_no: string;
  address_en: string;
  address_ne: string;
  type_en: string;
  type_ne: string;
  established_bs: string;
  logo_mark: string;
  theme: {
    primaryBg: string;
    primaryHover: string;
    softBg: string;
    softBorder: string;
    accentText: string;
    logoBg: string;
  };
  stats: {
    members_count: number;
    total_deposits_paisa: number;
    primary_capital_paisa: number;
    liquidity_pct: number;
    npl_pct: number;
    partner_bank_en: string;
    partner_bank_ne: string;
  };
}

export const FINANCE_THEME = {
  incomeBg: "bg-[#ECFDF5]",
  incomeBorder: "border-[#15803D]",
  incomeText: "text-[#14532D]",
  debtBg: "bg-[#FEF2F2]",
  debtBorder: "border-[#B91C1C]",
  debtText: "text-[#991B1B]",
  warningBg: "bg-[#FFFBEB]",
  warningBorder: "border-[#B45309]",
  warningText: "text-[#78350F]",
};

export const VERIFIED_COOPS: Record<string, VerifiedCoop> = {
  "patan-saccos": {
    slug: "patan-saccos",
    coop_id: "11111111-1111-4111-8111-111111111111",
    name_en: "Patan Samudayik SACCOS",
    name_ne: "पाटन सामुदायिक बचत तथा ऋण सहकारी",
    short_en: "Patan SACCOS",
    short_ne: "पाटन सामुदायिक सहकारी",
    reg_no: "NCRA-BAG-0412",
    address_en: "Mangalbazar, Lalitpur-12",
    address_ne: "मंगलबाजार, ललितपुर-१२",
    type_en: "Savings & Credit Cooperative (SACCOS)",
    type_ne: "बचत तथा ऋण सहकारी संस्था लि.",
    established_bs: "२०६८",
    logo_mark: "पा",
    theme: {
      primaryBg: "bg-[#14532D]", 
      primaryHover: "hover:bg-[#0D3B20]",
      softBg: "bg-[#F0F7F4]",
      softBorder: "border-[#14532D]/30",
      accentText: "text-[#14532D]",
      logoBg: "bg-[#14532D]",
    },
    stats: {
      members_count: 1420,
      total_deposits_paisa: 4850000000,
      primary_capital_paisa: 420000000,
      liquidity_pct: 18.4,
      npl_pct: 3.1,
      partner_bank_en: "Nabil Bank — Patan Branch",
      partner_bank_ne: "नबिल बैंक — पाटन शाखा",
    },
  },
  "patan-aama-12": {
    slug: "patan-aama-12",
    coop_id: "22222222-2222-4222-8222-222222222222",
    name_en: "Patan Ward-12 Aama Samuha",
    name_ne: "पाटन वडा-१२ आमा समूह",
    short_en: "Patan Aama Samuha",
    short_ne: "पाटन आमा समूह",
    reg_no: "LMC-W12-088",
    address_en: "Ward-12, Patan, Lalitpur",
    address_ne: "वडा-१२, पाटन, ललितपुर",
    type_en: "Bank-Linked Women's Savings Group",
    type_ne: "बैंक-आबद्ध महिला बचत समूह",
    established_bs: "२०७४",
    logo_mark: "आ",
    theme: {
      primaryBg: "bg-[#0F4C5C]", 
      primaryHover: "hover:bg-[#093440]",
      softBg: "bg-[#EFF6F8]",
      softBorder: "border-[#0F4C5C]/30",
      accentText: "text-[#0F4C5C]",
      logoBg: "bg-[#0F4C5C]",
    },
    stats: {
      members_count: 185,
      total_deposits_paisa: 640000000,
      primary_capital_paisa: 95000000,
      liquidity_pct: 24.6,
      npl_pct: 0.8,
      partner_bank_en: "Nepal Bank Ltd. — Gabahal",
      partner_bank_ne: "नेपाल बैंक लि. — गाबहाल",
    },
  },
};

export const DEFAULT_COOP_SLUG = "patan-saccos";

export function getVerifiedCoop(slug?: string | null): VerifiedCoop | null {
  if (!slug) return null;
  return VERIFIED_COOPS[slug.toLowerCase()] || null;
}

export function getAllVerifiedCoops(): VerifiedCoop[] {
  return Object.values(VERIFIED_COOPS);
}
