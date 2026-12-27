"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  Menu,
  X,
  ShieldCheck,
  LayoutDashboard,
  Landmark,
  Scale,
  UserCheck,
  Users,
  LogOut,
  Building2,
  Globe,
  ArrowRight,
} from "lucide-react";
import { AuthSession, clearAuth, getAuth, localizeDigits } from "@/lib/api";
import {
  BRAND_THEME,
  DEFAULT_COOP_SLUG,
  getAllVerifiedCoops,
  getVerifiedCoop,
} from "@/lib/coops";
import { useLanguage } from "@/lib/i18n";

const ROLE_LABELS: Record<string, { ne: string; en: string; style: string }> = {
  DEPOSITOR: {
    ne: "बचतकर्ता",
    en: "Depositor",
    style: "bg-[#ECFDF5] text-[#14532D] border-[#15803D]",
  },
  MANAGER: {
    ne: "प्रबन्धक",
    en: "Manager",
    style: "bg-[#FDF8EC] text-[#0C2641] border-[#C09840]",
  },
  TELLER: {
    ne: "टेलर",
    en: "Teller",
    style: "bg-[#EEF3F9] text-[#0C2641] border-[#C09840]",
  },
  ASC_AUDITOR: {
    ne: "लेखा सुपरीवेक्षण",
    en: "ASC Auditor",
    style: "bg-[#FEF2F2] text-[#991B1B] border-[#B91C1C]",
  },
  AAMA_ADMIN: {
    ne: "आमा समूह",
    en: "Aama Samuha",
    style: "bg-[#FDF8EC] text-[#0C2641] border-[#C09840]",
  },
};

export default function PortalHeader() {
  const pathname = usePathname();
  const router = useRouter();
  const { lang, setLang, t, formatLiveDateTime } = useLanguage();

  const [session, setSession] = useState<AuthSession | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    const sync = () => setSession(getAuth());
    sync();
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 30000);
    window.addEventListener("sahakarishield-auth-change", sync);
    window.addEventListener("storage", sync);
    return () => {
      clearInterval(timer);
      window.removeEventListener("sahakarishield-auth-change", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  if (pathname.startsWith("/c/") || pathname === "/login") return null;

  const coop =
    getVerifiedCoop(session?.coop_slug) || getVerifiedCoop(DEFAULT_COOP_SLUG)!;
  const dt = now ? formatLiveDateTime(now) : { dateStr: "", timeStr: "" };
  const roleInfo = session ? ROLE_LABELS[session.role] : null;

  const handleLogout = () => {
    const targetSlug = session?.coop_slug || DEFAULT_COOP_SLUG;
    clearAuth();
    setDrawerOpen(false);
    router.push(`/c/${targetSlug}`);
  };

  return (
    <>
      <header
        className={`sticky top-0 z-40 border-b-4 border-[#C09840] text-white shadow-md ${BRAND_THEME.heroGradient}`}
      >
        <div className="mx-auto max-w-6xl px-4 py-3 sm:px-6">
          <div className="flex items-center justify-between gap-3">
            {/* Left: Menu + Date/Time */}
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                aria-label={t("मेनु खोल्नुहोस्", "Open menu")}
                className="flex items-center gap-2 rounded-xl border-2 border-[#C09840] bg-[#0C2641]/70 px-3 py-2 text-sm font-bold text-white transition hover:bg-[#C09840] hover:text-[#0C2641]"
              >
                <Menu className="h-5 w-5" />
                <span className="hidden xs:inline">{t("मेनु", "Menu")}</span>
              </button>

              <div className="hidden text-left sm:block">
                <p className="text-xs font-bold text-white">
                  {localizeDigits(dt.dateStr, lang)}
                </p>
                <p className="text-xs font-medium text-[#E5D3A3]">
                  {localizeDigits(dt.timeStr, lang)}
                </p>
              </div>
            </div>

            {/* Center: Cooperative Name + Language Toggle */}
            <div className="flex flex-col items-center text-center">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-extrabold text-white sm:text-base">
                  {lang === "ne" ? coop.short_ne : coop.name_en}
                </span>
                <ShieldCheck
                  className="h-4 w-4 shrink-0 text-[#C09840]"
                  aria-hidden="true"
                />
              </div>

              <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                <span className="text-xs font-medium text-[#E5D3A3]">
                  Powered by{" "}
                  <strong className="text-white">SahakariShield</strong>
                </span>

                <div className="inline-flex items-center rounded-full border-2 border-[#C09840] bg-[#0C2641] p-0.5 text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => setLang("ne")}
                    className={`rounded-full px-2.5 py-0.5 transition ${
                      lang === "ne"
                        ? "bg-[#C09840] text-[#0C2641]"
                        : "text-white hover:bg-[#1F3D61]"
                    }`}
                  >
                    नेपाली
                  </button>
                  <button
                    type="button"
                    onClick={() => setLang("en")}
                    className={`rounded-full px-2.5 py-0.5 transition ${
                      lang === "en"
                        ? "bg-[#C09840] text-[#0C2641]"
                        : "text-white hover:bg-[#1F3D61]"
                    }`}
                  >
                    EN
                  </button>
                </div>
              </div>
            </div>

            {/* Right: Role Badge + Emblem */}
            <div className="flex items-center gap-2.5">
              {roleInfo && (
                <span
                  className={`hidden rounded-full border-2 px-3 py-1 text-xs font-extrabold md:inline-block ${roleInfo.style}`}
                >
                  {lang === "ne" ? roleInfo.ne : roleInfo.en}
                </span>
              )}

              <Link
                href="/"
                title={t("मुख्य पृष्ठमा जानुहोस्", "Go to Main Page")}
                className="notranslate flex h-11 w-11 items-center justify-center rounded-full border-2 border-[#C09840] bg-gradient-to-br from-[#C09840] to-[#8C6A23] text-lg font-extrabold text-[#0C2641] shadow-xs transition hover:scale-105"
              >
                {coop.logo_mark}
              </Link>
            </div>
          </div>
        </div>
      </header>

      {/* Slide-Over Navigation Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-[#0C2641]/65"
            onClick={() => setDrawerOpen(false)}
          />

          <aside className="relative z-10 flex h-full w-80 max-w-[88vw] flex-col justify-between overflow-y-auto border-r-4 border-[#C09840] bg-white p-5 shadow-2xl">
            <div className="space-y-6">
              <div className="flex items-center justify-between border-b-2 border-neutral-200 pb-4">
                <div className="flex items-center gap-3">
                  <div
                    className={`flex h-11 w-11 items-center justify-center rounded-full border-2 border-[#C09840] text-lg font-extrabold text-white ${coop.theme.logoBg}`}
                  >
                    {coop.logo_mark}
                  </div>
                  <div>
                    <p className="text-sm font-extrabold text-[#0C2641]">
                      {lang === "ne" ? coop.short_ne : coop.name_en}
                    </p>
                    <p className="text-xs font-medium text-neutral-700">
                      {lang === "ne" ? coop.address_ne : coop.address_en}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label={t("बन्द गर्नुहोस्", "Close menu")}
                  className="rounded-lg border-2 border-[#1F3D61] p-1.5 text-[#0C2641] hover:bg-[#EEF3F9]"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <nav className="space-y-2">
                <p className="px-2 text-xs font-extrabold tracking-wide text-[#1F3D61] uppercase">
                  {t("मुख्य मेनु", "Main Menu")}
                </p>

                {[
                  {
                    href: "/member",
                    icon: UserCheck,
                    label: t("मेरो बचत ड्यासबोर्ड", "Depositor Dashboard"),
                  },
                  {
                    href: "/manager",
                    icon: LayoutDashboard,
                    label: t("प्रबन्धक अनुपालन पोर्टल", "Manager Compliance Portal"),
                  },
                  {
                    href: "/teller",
                    icon: Landmark,
                    label: t("टेलर नगद काउन्टर", "Teller Cash Counter"),
                  },
                  {
                    href: "/auditor",
                    icon: Scale,
                    label: t("लेखा सुपरीवेक्षण (ASC)", "ASC Auditor Workbench"),
                  },
                  {
                    href: "/aama",
                    icon: Users,
                    label: t("आमा समूह बचत पोर्टल", "Aama Samuha Portal"),
                  },
                ].map((item) => {
                  const Icon = item.icon;
                  const active = pathname.startsWith(item.href);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setDrawerOpen(false)}
                      className={`flex items-center gap-3 rounded-xl border-2 px-3.5 py-3 text-sm font-bold transition ${
                        active
                          ? "border-[#C09840] bg-gradient-to-r from-[#0C2641] to-[#1F3D61] text-white"
                          : "border-neutral-200 bg-[#F8FAFC] text-[#0C2641] hover:border-[#1F3D61]"
                      }`}
                    >
                      <Icon
                        className={`h-5 w-5 ${
                          active ? "text-[#C09840]" : "text-[#1F3D61]"
                        }`}
                      />
                      {item.label}
                    </Link>
                  );
                })}
              </nav>

              <div className="space-y-2 border-t-2 border-neutral-200 pt-4">
                <p className="px-2 text-xs font-extrabold tracking-wide text-[#1F3D61] uppercase">
                  {t("आधिकारिक सहकारीहरू", "Official Cooperatives")}
                </p>
                {getAllVerifiedCoops().map((item) => (
                  <Link
                    key={item.slug}
                    href={`/c/${item.slug}`}
                    onClick={() => setDrawerOpen(false)}
                    className="flex items-center justify-between rounded-xl border-2 border-neutral-200 bg-white px-3.5 py-2.5 text-sm font-bold text-[#0C2641] hover:border-[#C09840]"
                  >
                    <span className="flex items-center gap-2">
                      <Building2 className="h-4 w-4 text-[#C09840]" />
                      {lang === "ne" ? item.short_ne : item.name_en}
                    </span>
                    <ArrowRight className="h-4 w-4 text-[#1F3D61]" />
                  </Link>
                ))}
              </div>
            </div>

            <div className="mt-6 space-y-2.5 border-t-2 border-neutral-200 pt-4">
              <button
                type="button"
                onClick={() => setLang(lang === "ne" ? "en" : "ne")}
                className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-[#1F3D61] bg-white px-3 py-2.5 text-sm font-bold text-[#0C2641] hover:bg-[#EEF3F9]"
              >
                <Globe className="h-4 w-4 text-[#C09840]" />
                {lang === "ne" ? "Switch to English" : "नेपाली भाषामा हेर्नुहोस्"}
              </button>

              <button
                type="button"
                onClick={handleLogout}
                className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-[#C09840] bg-gradient-to-r from-[#0C2641] to-[#1F3D61] px-3 py-3 text-sm font-extrabold text-white hover:from-[#1F3D61] hover:to-[#0C2641]"
              >
                <LogOut className="h-4 w-4 text-[#C09840]" />
                {t("बाहिर निस्कनुहोस्", "Sign Out / Switch Role")}
              </button>
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
