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
import { AuthSession, clearAuth, connectRealtimeUpdates, getAuth } from "@/lib/api";
import {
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
    style: "bg-[#EFF6FF] text-[#1E3A8A] border-[#1D4ED8]",
  },
  TELLER: {
    ne: "टेलर",
    en: "Teller",
    style: "bg-[#ECFEFF] text-[#164E63] border-[#0E7490]",
  },
  ASC_AUDITOR: {
    ne: "लेखा सुपरीवेक्षण",
    en: "ASC Auditor",
    style: "bg-[#FEF2F2] text-[#991B1B] border-[#B91C1C]",
  },
  AAMA_ADMIN: {
    ne: "आमा समूह व्यवस्थापक",
    en: "Aama Admin",
    style: "bg-[#FFFBEB] text-[#78350F] border-[#B45309]",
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
    const disconnectRealtime = connectRealtimeUpdates();
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 30000);
    window.addEventListener("sahakarishield-auth-change", sync);
    window.addEventListener("storage", sync);
    return () => {
      disconnectRealtime();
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
      <header className="sticky top-0 z-40 border-b-2 border-neutral-300 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-3 sm:px-6">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                aria-label={t("मेनु खोल्नुहोस्", "Open menu")}
                className="flex items-center gap-2 rounded-xl border-2 border-neutral-400 bg-white px-3 py-2 text-sm font-bold text-[#111111] transition hover:border-[#111111] hover:bg-neutral-100 focus:ring-2 focus:ring-[#111111] focus:outline-none"
              >
                <Menu className="h-5 w-5" />
                <span className="hidden xs:inline">{t("मेनु", "Menu")}</span>
              </button>

              <div className="hidden text-left sm:block">
                <p className="text-xs font-bold text-[#111111]">{dt.dateStr}</p>
                <p className="text-xs font-medium text-neutral-700">
                  {dt.timeStr}
                </p>
              </div>
            </div>

            <div className="flex flex-col items-center text-center">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-extrabold text-[#111111] sm:text-base">
                  {lang === "ne" ? coop.short_ne : coop.name_en}
                </span>
                <ShieldCheck
                  className={`h-4 w-4 shrink-0 ${coop.theme.accentText}`}
                  aria-hidden="true"
                />
              </div>

              <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                <span className="text-xs font-medium text-neutral-700">
                  Powered by{" "}
                  <strong className="text-[#111111]">SahakariShield</strong>
                </span>

                <div className="inline-flex items-center rounded-full border-2 border-neutral-400 bg-neutral-100 p-0.5 text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => setLang("ne")}
                    className={`rounded-full px-2.5 py-0.5 transition ${
                      lang === "ne"
                        ? `${coop.theme.primaryBg} text-white`
                        : "text-[#111111] hover:bg-white"
                    }`}
                  >
                    नेपाली
                  </button>
                  <button
                    type="button"
                    onClick={() => setLang("en")}
                    className={`rounded-full px-2.5 py-0.5 transition ${
                      lang === "en"
                        ? `${coop.theme.primaryBg} text-white`
                        : "text-[#111111] hover:bg-white"
                    }`}
                  >
                    EN
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              {roleInfo && (
                <span
                  className={`hidden rounded-full border-2 px-3 py-1 text-xs font-bold md:inline-block ${roleInfo.style}`}
                >
                  {lang === "ne" ? roleInfo.ne : roleInfo.en}
                </span>
              )}

              <Link
                href={`/c/${coop.slug}`}
                title={t("सहकारी प्रवेश पृष्ठ", "Cooperative Sign In")}
                className={`flex h-11 w-11 items-center justify-center rounded-full text-lg font-extrabold text-white shadow-xs ring-2 ring-neutral-300 ${coop.theme.logoBg}`}
              >
                {coop.logo_mark}
              </Link>
            </div>
          </div>
        </div>
      </header>

      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={() => setDrawerOpen(false)}
          />

          <aside className="relative z-10 flex h-full w-80 max-w-[88vw] flex-col justify-between overflow-y-auto border-r-2 border-neutral-300 bg-white p-5 shadow-2xl">
            <div className="space-y-6">
              <div className="flex items-center justify-between border-b-2 border-neutral-200 pb-4">
                <div className="flex items-center gap-3">
                  <div
                    className={`flex h-11 w-11 items-center justify-center rounded-full text-lg font-extrabold text-white ${coop.theme.logoBg}`}
                  >
                    {coop.logo_mark}
                  </div>
                  <div>
                    <p className="text-sm font-extrabold text-[#111111]">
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
                  className="rounded-lg border-2 border-neutral-300 p-1.5 text-[#111111] hover:border-[#111111]"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <nav className="space-y-2">
                <p className="px-2 text-xs font-bold tracking-wide text-neutral-700 uppercase">
                  {t("मुख्य मेनु", "Main Menu")}
                </p>

                <Link
                  href="/member"
                  onClick={() => setDrawerOpen(false)}
                  className={`flex items-center gap-3 rounded-xl border-2 px-3.5 py-3 text-sm font-bold transition ${
                    pathname.startsWith("/member")
                      ? `${coop.theme.primaryBg} border-transparent text-white`
                      : "border-neutral-200 bg-neutral-50 text-[#111111] hover:border-[#111111]"
                  }`}
                >
                  <UserCheck className="h-5 w-5" />
                  {t("मेरो बचत ड्यासबोर्ड", "Depositor Dashboard")}
                </Link>

                <Link
                  href="/manager"
                  onClick={() => setDrawerOpen(false)}
                  className={`flex items-center gap-3 rounded-xl border-2 px-3.5 py-3 text-sm font-bold transition ${
                    pathname.startsWith("/manager")
                      ? `${coop.theme.primaryBg} border-transparent text-white`
                      : "border-neutral-200 bg-neutral-50 text-[#111111] hover:border-[#111111]"
                  }`}
                >
                  <LayoutDashboard className="h-5 w-5" />
                  {t("प्रबन्धक अनुपालन पोर्टल", "Manager Compliance Portal")}
                </Link>

                <Link
                  href="/teller"
                  onClick={() => setDrawerOpen(false)}
                  className={`flex items-center gap-3 rounded-xl border-2 px-3.5 py-3 text-sm font-bold transition ${
                    pathname.startsWith("/teller")
                      ? `${coop.theme.primaryBg} border-transparent text-white`
                      : "border-neutral-200 bg-neutral-50 text-[#111111] hover:border-[#111111]"
                  }`}
                >
                  <Landmark className="h-5 w-5" />
                  {t("टेलर नगद काउन्टर", "Teller Cash Counter")}
                </Link>

                <Link
                  href="/auditor"
                  onClick={() => setDrawerOpen(false)}
                  className={`flex items-center gap-3 rounded-xl border-2 px-3.5 py-3 text-sm font-bold transition ${
                    pathname.startsWith("/auditor")
                      ? `${coop.theme.primaryBg} border-transparent text-white`
                      : "border-neutral-200 bg-neutral-50 text-[#111111] hover:border-[#111111]"
                  }`}
                >
                  <Scale className="h-5 w-5" />
                  {t("लेखा सुपरीवेक्षण (ASC)", "ASC Auditor Workbench")}
                </Link>

                <Link
                  href="/aama"
                  onClick={() => setDrawerOpen(false)}
                  className={`flex items-center gap-3 rounded-xl border-2 px-3.5 py-3 text-sm font-bold transition ${
                    pathname.startsWith("/aama")
                      ? `${coop.theme.primaryBg} border-transparent text-white`
                      : "border-neutral-200 bg-neutral-50 text-[#111111] hover:border-[#111111]"
                  }`}
                >
                  <Users className="h-5 w-5" />
                  {t("आमा समूह बचत पोर्टल", "Aama Samuha Portal")}
                </Link>
              </nav>

              <div className="space-y-2 border-t-2 border-neutral-200 pt-4">
                <p className="px-2 text-xs font-bold tracking-wide text-neutral-700 uppercase">
                  {t("आधिकारिक सहकारीहरू", "Official Cooperatives")}
                </p>
                {getAllVerifiedCoops().map((item) => (
                  <Link
                    key={item.slug}
                    href={`/c/${item.slug}`}
                    onClick={() => setDrawerOpen(false)}
                    className="flex items-center justify-between rounded-xl border-2 border-neutral-200 bg-white px-3.5 py-2.5 text-sm font-bold text-[#111111] hover:border-[#111111]"
                  >
                    <span className="flex items-center gap-2">
                      <Building2 className="h-4 w-4 text-[#14532D]" />
                      {lang === "ne" ? item.short_ne : item.name_en}
                    </span>
                    <ArrowRight className="h-4 w-4 text-neutral-700" />
                  </Link>
                ))}
              </div>
            </div>

            <div className="mt-6 space-y-2.5 border-t-2 border-neutral-200 pt-4">
              <button
                type="button"
                onClick={() => setLang(lang === "ne" ? "en" : "ne")}
                className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-neutral-400 bg-white px-3 py-2.5 text-sm font-bold text-[#111111] hover:border-[#111111]"
              >
                <Globe className="h-4 w-4" />
                {lang === "ne" ? "Switch to English" : "नेपाली भाषामा हेर्नुहोस्"}
              </button>

              <button
                type="button"
                onClick={handleLogout}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#111111] px-3 py-3 text-sm font-bold text-white hover:bg-neutral-800"
              >
                <LogOut className="h-4 w-4" />
                {t("बाहिर निस्कनुहोस्", "Sign Out / Switch Role")}
              </button>
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
