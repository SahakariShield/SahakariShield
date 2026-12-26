"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  ShieldCheck,
  ArrowRight,
  Phone,
  Lock,
  Sparkles,
  User,
  Briefcase,
  Landmark,
  Scale,
  Users,
  MapPin,
  HelpCircle,
  AlertTriangle,
  UserPlus,
  LogIn,
  Info,
} from "lucide-react";
import { apiFetch, localizeDigits, setAuth, UserRole } from "@/lib/api";
import {
  BRAND_THEME,
  getAllVerifiedCoops,
  getVerifiedCoop,
  VerifiedCoop,
} from "@/lib/coops";
import { useLanguage } from "@/lib/i18n";
import { REGISTERED_USERS_KEY, StoredRegisteredUser } from "@/lib/liveStore";

interface DemoPersona {
  member_id?: string;
  role: UserRole;
  label_ne: string;
  label_en: string;
  name_ne: string;
  name_en: string;
  phone: string;
  email: string;
  password: string;
  coop_slug: string;
  redirect: string;
  note_ne: string;
  note_en: string;
  icon: typeof User;
}

interface AuthApiResponse {
  access_token: string;
  member_id?: string;
  role: UserRole;
  coop_id: string;
  user_name?: string;
  phone?: string;
}

const DEMO_PERSONAS: DemoPersona[] = [
  {
    member_id: "M0014",
    role: "DEPOSITOR",
    label_ne: "बचतकर्ता",
    label_en: "Depositor",
    name_ne: "सीता तामाङ",
    name_en: "Sita Tamang",
    phone: "9841203040",
    email: "sita.tamang@example.com.np",
    password: "123456",
    coop_slug: "patan-saccos",
    redirect: "/member",
    note_ne: "बचत विवरण र रसिद जाँच",
    note_en: "Savings & Receipt Check",
    icon: User,
  },
  {
    role: "MANAGER",
    label_ne: "प्रबन्धक",
    label_en: "Manager",
    name_ne: "रमेश श्रेष्ठ",
    name_en: "Ramesh Shrestha",
    phone: "9851098765",
    email: "manager@patansaccos.org.np",
    password: "123456",
    coop_slug: "patan-saccos",
    redirect: "/manager",
    note_ne: "EMMA कानुन गेट र बैंक मिलान",
    note_en: "EMMA Gate & Bank Recon",
    icon: Briefcase,
  },
  {
    role: "TELLER",
    label_ne: "टेलर",
    label_en: "Teller",
    name_ne: "बिना महर्जन",
    name_en: "Bina Maharjan",
    phone: "9841556677",
    email: "teller@patansaccos.org.np",
    password: "123456",
    coop_slug: "patan-saccos",
    redirect: "/teller",
    note_ne: "नगद काउन्टर र बचत",
    note_en: "Cash Counter & Deposits",
    icon: Landmark,
  },
  {
    role: "ASC_AUDITOR",
    label_ne: "लेखा सुपरीवेक्षण",
    label_en: "ASC Auditor",
    name_ne: "हरिप्रसाद अधिकारी",
    name_en: "Hari Prasad Adhikari",
    phone: "9851122334",
    email: "auditor@patansaccos.org.np",
    password: "123456",
    coop_slug: "patan-saccos",
    redirect: "/auditor",
    note_ne: "लेखा जाँच र ट्याम्पर डेमो",
    note_en: "Audit Queue & Tamper Demo",
    icon: Scale,
  },
  {
    member_id: "A001",
    role: "AAMA_ADMIN",
    label_ne: "आमा समूह",
    label_en: "Aama Samuha",
    name_ne: "माया गुरुङ",
    name_en: "Maya Gurung",
    phone: "9841889900",
    email: "admin@patanaama12.org.np",
    password: "123456",
    coop_slug: "patan-aama-12",
    redirect: "/aama",
    note_ne: "पाटन वडा-१२ आमा समूह",
    note_en: "Patan Ward-12 Women's Group",
    icon: Users,
  },
];

function getLocalRegisteredUsers(): StoredRegisteredUser[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(REGISTERED_USERS_KEY);
    return raw ? (JSON.parse(raw) as StoredRegisteredUser[]) : [];
  } catch {
    return [];
  }
}

export default function VerifiedCoopLoginPage() {
  const params = useParams();
  const router = useRouter();
  const { lang, setLang, t, formatLiveDateTime } = useLanguage();

  const slug = typeof params?.slug === "string" ? params.slug : "";
  const coop: VerifiedCoop | null = getVerifiedCoop(slug);

  const [now, setNow] = useState<Date | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");

  const [phoneOrId, setPhoneOrId] = useState("");
  const [password, setPassword] = useState("");

  const [fullName, setFullName] = useState("");
  const [signupPhone, setSignupPhone] = useState("");
  const [signupPassword, setSignupPassword] = useState("");
  const [signupRole, setSignupRole] = useState<"DEPOSITOR" | "AAMA_ADMIN">(
    slug === "patan-aama-12" ? "AAMA_ADMIN" : "DEPOSITOR"
  );

  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);

  const dt = now ? formatLiveDateTime(now) : { dateStr: "", timeStr: "" };

  if (!coop) {
    return (
      <div className={`min-h-screen px-4 py-10 sm:px-6 ${BRAND_THEME.pageBg}`}>
        <div className="mx-auto max-w-lg space-y-6">
          <div className="flex justify-center">
            <div className="inline-flex items-center rounded-full border-2 border-[#C09840] bg-[#0C2641] p-1 text-sm font-bold">
              <button
                type="button"
                onClick={() => setLang("ne")}
                className={`rounded-full px-4 py-1.5 transition ${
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
                className={`rounded-full px-4 py-1.5 transition ${
                  lang === "en"
                    ? "bg-[#C09840] text-[#0C2641]"
                    : "text-white hover:bg-[#1F3D61]"
                }`}
              >
                English
              </button>
            </div>
          </div>

          <div className="rounded-3xl border-2 border-[#1F3D61] bg-white p-7 text-center shadow-md sm:p-9">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full border-2 border-[#C09840] bg-[#FDF8EC] text-[#0C2641]">
              <HelpCircle className="h-8 w-8" />
            </div>

            <h1 className="text-2xl font-extrabold text-[#0C2641]">
              {t("यो सहकारी भेटिएन", "Cooperative Not Found")}
            </h1>
            <p className="mt-2.5 text-base leading-relaxed font-medium text-neutral-800">
              {t(
                "चिन्ता नलिनुहोस्। तल दिइएको सूचीबाट आफ्नो सहकारीको नाममा थिच्नुहोस्:",
                "No worries. Tap your cooperative's name below to go to the right page:"
              )}
            </p>

            <div className="mt-7 space-y-3.5 text-left">
              {getAllVerifiedCoops().map((item) => (
                <Link
                  key={item.slug}
                  href={`/c/${item.slug}`}
                  className="group flex items-center justify-between gap-4 rounded-2xl border-2 border-[#1F3D61]/40 bg-[#F8FAFC] p-4 transition hover:border-[#C09840] hover:bg-white"
                >
                  <div className="flex items-center gap-3.5">
                    <div
                      className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-2 border-[#C09840] text-xl font-extrabold text-white ${item.theme.logoBg}`}
                    >
                      {item.logo_mark}
                    </div>
                    <div>
                      <p className="text-base font-extrabold text-[#0C2641]">
                        {lang === "ne" ? item.name_ne : item.name_en}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1 text-sm font-medium text-neutral-700">
                        <MapPin className="h-4 w-4 shrink-0 text-[#C09840]" />
                        {lang === "ne" ? item.address_ne : item.address_en}
                      </p>
                    </div>
                  </div>
                  <ArrowRight className="h-6 w-6 shrink-0 text-[#1F3D61]" />
                </Link>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const getDestinationForRole = (role: UserRole): string => {
    if (role === "ASC_AUDITOR") return "/auditor";
    if (role === "DEPOSITOR") return "/member";
    if (role === "TELLER") return "/teller";
    if (role === "AAMA_ADMIN") return "/aama";
    return "/manager";
  };

  const performLogin = async (
    identifier: string,
    pwd: string,
    persona?: DemoPersona
  ) => {
    setError(null);
    setLoading(persona ? persona.role : "FORM");

    const targetCoop =
      (persona ? getVerifiedCoop(persona.coop_slug) : coop) || coop;
    const cleanId = identifier.trim();

    const res = await apiFetch<AuthApiResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify({
        phone: cleanId,
        email: persona?.email || (cleanId.includes("@") ? cleanId : undefined),
        password: pwd,
        coop_id: targetCoop.coop_id,
      }),
    });

    if (res.ok && res.data) {
      const role = res.data.role || persona?.role || "DEPOSITOR";
      setAuth({
        token: res.data.access_token,
        member_id: res.data.member_id || persona?.member_id,
        role,
        coop_id: res.data.coop_id || targetCoop.coop_id,
        coop_slug: targetCoop.slug,
        coop_name: targetCoop.name_en,
        coop_name_ne: targetCoop.name_ne,
        user_name: res.data.user_name || persona?.name_en || "Member",
        user_name_ne: persona?.name_ne || res.data.user_name || "सदस्य",
        phone: res.data.phone || persona?.phone || cleanId,
        email: persona?.email || "",
      });
      router.push(getDestinationForRole(role));
      return;
    }

    if (res.status === 0) {
      if (persona) {
        setAuth({
          token: `demo-jwt-${persona.role.toLowerCase()}`,
          member_id: persona.member_id,
          role: persona.role,
          coop_id: targetCoop.coop_id,
          coop_slug: targetCoop.slug,
          coop_name: targetCoop.name_en,
          coop_name_ne: targetCoop.name_ne,
          user_name: persona.name_en,
          user_name_ne: persona.name_ne,
          phone: persona.phone,
          email: persona.email,
        });
        router.push(persona.redirect);
        return;
      }

      const matchedDemo = DEMO_PERSONAS.find(
        (p) =>
          (p.phone === cleanId ||
            p.email.toLowerCase() === cleanId.toLowerCase()) &&
          p.password === pwd
      );

      if (matchedDemo) {
        const demoCoop = getVerifiedCoop(matchedDemo.coop_slug) || coop;
        setAuth({
          token: `demo-jwt-${matchedDemo.role.toLowerCase()}`,
          member_id: matchedDemo.member_id,
          role: matchedDemo.role,
          coop_id: demoCoop.coop_id,
          coop_slug: demoCoop.slug,
          coop_name: demoCoop.name_en,
          coop_name_ne: demoCoop.name_ne,
          user_name: matchedDemo.name_en,
          user_name_ne: matchedDemo.name_ne,
          phone: matchedDemo.phone,
          email: matchedDemo.email,
        });
        router.push(matchedDemo.redirect);
        return;
      }

      const registered = getLocalRegisteredUsers().find(
        (u) => u.phone === cleanId && u.password === pwd
      );

      if (registered) {
        const regCoop = getVerifiedCoop(registered.coop_slug) || coop;
        const regRole = registered.role as UserRole;
        setAuth({
          token: `local-jwt-${registered.member_id}`,
          member_id: registered.member_id,
          role: regRole,
          coop_id: regCoop.coop_id,
          coop_slug: regCoop.slug,
          coop_name: regCoop.name_en,
          coop_name_ne: regCoop.name_ne,
          user_name: registered.name_en,
          user_name_ne: registered.name_ne,
          phone: registered.phone,
          email: "",
        });
        router.push(getDestinationForRole(regRole));
        return;
      }

      setError(
        t(
          "फोन नं. वा पासवर्ड मिलेन। डेमो पासवर्ड '१२३४५६' (123456) प्रयोग गर्नुहोस् वा नयाँ खाता खोल्नुहोस्।",
          "Invalid phone number or password. Use demo password '123456' or create a new account in Sign Up."
        )
      );
      setLoading(null);
      return;
    }

    setError(
      res.error ||
        t(
          "फोन नं. वा पासवर्ड मिलेन। कृपया पुनः जाँच गरी प्रयास गर्नुहोस्।",
          "Phone number or password did not match."
        )
    );
    setLoading(null);
  };

  const handleLoginSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    performLogin(phoneOrId, password);
  };

  const handleSignUpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanPhone = signupPhone.replace(/\D/g, "");
    const isNepalMobile = /^(98|97)\d{8}$/.test(cleanPhone);

    if (!isNepalMobile) {
      setError(
        t(
          "कृपया १० अङ्कको नेपाली मोबाइल नम्बर लेख्नुहोस् (जस्तै: ९८४१XXXXXX वा ९७XXXXXXXX)।",
          "Please enter a valid 10-digit Nepal mobile number starting with 98 or 97 (e.g. 9841234567)."
        )
      );
      return;
    }

    if (signupPassword.length < 10) {
      setError(
        t(
          "पासवर्ड कम्तीमा १० अक्षरको हुनुपर्छ।",
          "Password must be at least 10 characters."
        )
      );
      return;
    }

    setLoading("SIGNUP");

    const targetSlug =
      signupRole === "AAMA_ADMIN" ? "patan-aama-12" : coop.slug;
    const targetCoop = getVerifiedCoop(targetSlug) || coop;

    // 1. DATABASE-FIRST REGISTRATION & AUTO-LOGIN
    const res = await apiFetch<AuthApiResponse>("/auth/register", {
      method: "POST",
      body: JSON.stringify({
        full_name: fullName.trim(),
        phone: cleanPhone,
        password: signupPassword,
        coop_id: targetCoop.coop_id,
        role: signupRole,
      }),
    });

    if (res.ok && res.data) {
      const role = res.data.role || signupRole;
      if (res.data.member_id) {
        const existingLocal = getLocalRegisteredUsers().filter(
          (u) => u.phone !== cleanPhone
        );
        localStorage.setItem(
          REGISTERED_USERS_KEY,
          JSON.stringify([
            {
              member_id: res.data.member_id,
              name_en: res.data.user_name || fullName.trim(),
              name_ne: res.data.user_name || fullName.trim(),
              phone: cleanPhone,
              password: "",
              role,
              coop_slug: targetCoop.slug,
            },
            ...existingLocal,
          ])
        );
      }
      setAuth({
        token: res.data.access_token,
        member_id: res.data.member_id,
        role,
        coop_id: res.data.coop_id || targetCoop.coop_id,
        coop_slug: targetCoop.slug,
        coop_name: targetCoop.name_en,
        coop_name_ne: targetCoop.name_ne,
        user_name: res.data.user_name || fullName.trim(),
        user_name_ne: res.data.user_name || fullName.trim(),
        phone: res.data.phone || cleanPhone,
        email: "",
      });
      router.push(getDestinationForRole(role));
      return;
    }

    if (res.status !== 0) {
      setError(
        res.error ||
          t(
            "खाता दर्ता गर्न सकिएन। यो फोन नम्बर पहिले नै दर्ता भएको हुन सक्छ।",
            "Registration failed. This phone number may already be registered."
          )
      );
      setLoading(null);
      return;
    }

    // 2. OFFLINE DEMO FALLBACK (Starts at NPR 0.00 and syncs to /teller & /manager)
    const existingDemo = DEMO_PERSONAS.some((p) => p.phone === cleanPhone);
    const existingLocal = getLocalRegisteredUsers().some(
      (u) => u.phone === cleanPhone
    );
    if (existingDemo || existingLocal) {
      setError(
        t(
          "यो फोन नम्बर पहिले नै दर्ता भइसकेको छ। कृपया लग-इन गर्नुहोस्।",
          "This phone number is already registered. Please switch to Sign In."
        )
      );
      setLoading(null);
      return;
    }

    const newUser: StoredRegisteredUser = {
      member_id: `M${Math.floor(1000 + Math.random() * 8999)}`,
      name_en: fullName.trim(),
      name_ne: fullName.trim(),
      phone: cleanPhone,
      password: signupPassword,
      role: signupRole,
      coop_slug: targetCoop.slug,
    };

    const current = getLocalRegisteredUsers();
    localStorage.setItem(
      REGISTERED_USERS_KEY,
      JSON.stringify([newUser, ...current])
    );

    setAuth({
      token: `local-jwt-${newUser.member_id}`,
      member_id: newUser.member_id,
      role: signupRole,
      coop_id: targetCoop.coop_id,
      coop_slug: targetCoop.slug,
      coop_name: targetCoop.name_en,
      coop_name_ne: targetCoop.name_ne,
      user_name: newUser.name_en,
      user_name_ne: newUser.name_ne,
      phone: newUser.phone,
      email: "",
    });

    router.push(getDestinationForRole(signupRole));
  };

  return (
    <div className={`min-h-screen px-4 py-6 sm:px-6 ${BRAND_THEME.pageBg}`}>
      <div className="mx-auto max-w-4xl space-y-6">
        {/* TOP NAVY & GOLD HEADER */}
        <header
          className={`flex flex-wrap items-center justify-between gap-4 rounded-2xl border-2 border-[#C09840] px-5 py-3.5 text-white shadow-md ${BRAND_THEME.heroGradient}`}
        >
          <div className="min-w-[150px]">
            <p className="text-sm font-bold text-white">
              {localizeDigits(dt.dateStr, lang)}
            </p>
            <p className="text-xs font-semibold text-[#E5D3A3]">
              {localizeDigits(dt.timeStr, lang)}
            </p>
          </div>

          <div className="inline-flex items-center rounded-full border-2 border-[#C09840] bg-[#0C2641] p-1 text-sm font-bold">
            <button
              type="button"
              onClick={() => setLang("ne")}
              className={`rounded-full px-4 py-1 transition ${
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
              className={`rounded-full px-4 py-1 transition ${
                lang === "en"
                  ? "bg-[#C09840] text-[#0C2641]"
                  : "text-white hover:bg-[#1F3D61]"
              }`}
            >
              English
            </button>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="hidden text-sm font-bold text-white sm:inline">
              {lang === "ne" ? coop.short_ne : coop.short_en}
            </span>
            <div className="flex h-12 w-12 items-center justify-center rounded-full border-2 border-[#C09840] bg-gradient-to-br from-[#C09840] to-[#8C6A23] text-xl font-extrabold text-[#0C2641]">
              {coop.logo_mark}
            </div>
          </div>
        </header>

        {/* MAIN AUTH CARD */}
        <main className="mx-auto max-w-xl rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-6 shadow-md sm:p-10">
          <div className="text-center">
            <h1 className="text-2xl font-extrabold tracking-tight text-[#0C2641] sm:text-3xl">
              {lang === "ne" ? coop.name_ne : coop.name_en}
            </h1>
            <p className="mt-2 flex items-center justify-center gap-1.5 text-sm font-semibold text-neutral-700">
              <ShieldCheck className="h-4 w-4 text-[#C09840]" />
              <span>
                Powered by{" "}
                <strong className="text-[#0C2641]">SahakariShield</strong> •{" "}
                {lang === "ne" ? coop.address_ne : coop.address_en}
              </span>
            </p>
          </div>

          <div className="my-6 grid grid-cols-2 gap-2 rounded-2xl border-2 border-[#1F3D61]/25 bg-[#F4F6FA] p-1.5">
            <button
              type="button"
              onClick={() => {
                setAuthMode("login");
                setError(null);
              }}
              className={`flex items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-extrabold transition ${
                authMode === "login"
                  ? "bg-gradient-to-r from-[#0C2641] to-[#1F3D61] text-white shadow-xs"
                  : "text-[#0C2641] hover:bg-white"
              }`}
            >
              <LogIn className="h-4 w-4" />
              {t("लग-इन (Sign In)", "Sign In")}
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode("signup");
                setError(null);
              }}
              className={`flex items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-extrabold transition ${
                authMode === "signup"
                  ? "bg-gradient-to-r from-[#0C2641] to-[#1F3D61] text-white shadow-xs"
                  : "text-[#0C2641] hover:bg-white"
              }`}
            >
              <UserPlus className="h-4 w-4" />
              {t("नयाँ खाता (Sign Up)", "Sign Up")}
            </button>
          </div>

          {authMode === "login" ? (
            <form onSubmit={handleLoginSubmit} className="space-y-5">
              <div>
                <label
                  htmlFor="member-phone"
                  className="mb-1.5 block text-base font-bold text-[#0C2641]"
                >
                  {t("फोन नं. (तपाईंको परिचय नं.)", "Phone Number (Member ID)")}
                </label>
                <div className="relative">
                  <Phone className="pointer-events-none absolute top-1/2 left-4 h-5 w-5 -translate-y-1/2 text-[#1F3D61]" />
                  <input
                    id="member-phone"
                    type="text"
                    required
                    value={phoneOrId}
                    onChange={(e) => setPhoneOrId(e.target.value)}
                    placeholder="9841203040"
                    className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white py-3.5 pr-4 pl-12 text-base font-semibold text-[#0C2641] focus:border-[#C09840] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="member-password"
                  className="mb-1.5 block text-base font-bold text-[#0C2641]"
                >
                  {t("पासवर्ड", "Password")}
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute top-1/2 left-4 h-5 w-5 -translate-y-1/2 text-[#1F3D61]" />
                  <input
                    id="member-password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="123456"
                    className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white py-3.5 pr-4 pl-12 text-base font-semibold text-[#0C2641] focus:border-[#C09840] focus:outline-none"
                  />
                </div>
                <p className="mt-1.5 text-xs font-semibold text-neutral-700">
                  {t(
                    "डेमो पासवर्ड: 123456 (वा तल छिटो डेमो कार्ड थिच्नुहोस्)",
                    "Fixed demo password: 123456 (or use the 1-click Quick Demo Switcher below)"
                  )}
                </p>
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border-2 border-[#B91C1C] bg-[#FEF2F2] px-4 py-3 text-sm font-bold text-[#991B1B]"
                >
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={loading !== null}
                className={`flex w-full items-center justify-center gap-2 rounded-xl border-2 border-[#C09840] py-4 text-lg font-extrabold text-white transition disabled:opacity-60 ${BRAND_THEME.buttonGradient}`}
              >
                <span>
                  {loading === "FORM"
                    ? t("प्रवेश हुँदैछ...", "Signing in...")
                    : t("अगाडि बढ्नुहोस्", "Continue")}
                </span>
                <ArrowRight className="h-5 w-5 text-[#C09840]" />
              </button>
            </form>
          ) : (
            <form onSubmit={handleSignUpSubmit} className="space-y-4">
              <div className="flex items-start gap-2 rounded-xl border-2 border-[#C09840] bg-[#FDF8EC] p-3 text-xs font-bold text-[#0C2641]">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#C09840]" />
                <span>
                  {t(
                    "नयाँ खाता रु. ०.०० बाट सुरु हुन्छ (SMS OTP बिना तत्काल दर्ता)।",
                    "New accounts start fresh at NPR 0.00 (instant registration without SMS OTP)."
                  )}
                </span>
              </div>

              <div>
                <label className="mb-1 block text-sm font-bold text-[#0C2641]">
                  {t("पूरा नाम *", "Full Name *")}
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder={t("जस्तै: राधा शर्मा", "e.g. Radha Sharma")}
                  className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-4 py-3 text-base font-medium text-[#0C2641] focus:border-[#C09840] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-sm font-bold text-[#0C2641]">
                  {t(
                    "नेपाली मोबाइल नम्बर (१० अङ्क) *",
                    "Nepal Mobile Number (10 digits) *"
                  )}
                </label>
                <input
                  type="tel"
                  required
                  maxLength={10}
                  value={signupPhone}
                  onChange={(e) => setSignupPhone(e.target.value)}
                  placeholder="9841234567"
                  className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-4 py-3 font-mono text-base font-bold text-[#0C2641] focus:border-[#C09840] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-sm font-bold text-[#0C2641]">
                  {t("खाताको प्रकार *", "Account Type *")}
                </label>
                <select
                  value={signupRole}
                  onChange={(e) =>
                    setSignupRole(e.target.value as "DEPOSITOR" | "AAMA_ADMIN")
                  }
                  className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-4 py-3 text-sm font-bold text-[#0C2641]"
                >
                  <option value="DEPOSITOR">
                    {t("सहकारी बचतकर्ता (Depositor)", "Cooperative Depositor")}
                  </option>
                  <option value="AAMA_ADMIN">
                    {t("आमा समूह सदस्य (Aama Samuha)", "Aama Samuha Member")}
                  </option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-sm font-bold text-[#0C2641]">
                  {t("पासवर्ड (कम्तीमा १० अक्षर) *", "Password (min 10 chars) *")}
                </label>
                <input
                  type="password"
                  required
                  minLength={10}
                  value={signupPassword}
                  onChange={(e) => setSignupPassword(e.target.value)}
                  placeholder="••••••"
                  className="w-full rounded-xl border-2 border-[#1F3D61]/50 bg-white px-4 py-3 text-base font-medium text-[#0C2641] focus:border-[#C09840] focus:outline-none"
                />
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border-2 border-[#B91C1C] bg-[#FEF2F2] px-4 py-3 text-sm font-bold text-[#991B1B]"
                >
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={loading !== null}
                className={`flex w-full items-center justify-center gap-2 rounded-xl border-2 border-[#C09840] py-4 text-lg font-extrabold text-white transition disabled:opacity-60 ${BRAND_THEME.buttonGradient}`}
              >
                <UserPlus className="h-5 w-5 text-[#C09840]" />
                <span>
                  {loading === "SIGNUP"
                    ? t("खाता बन्दैछ...", "Creating account...")
                    : t("खाता खोली प्रवेश गर्नुहोस्", "Create Account & Enter")}
                </span>
              </button>
            </form>
          )}
        </main>

        {/* 1-CLICK QUICK DEMO SWITCHER */}
        <section className="rounded-3xl border-2 border-[#1F3D61]/30 bg-white p-5 shadow-xs">
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#C09840]" />
              <h2 className="text-sm font-extrabold text-[#0C2641]">
                {t("छिटो डेमो प्रवेश", "Quick Demo Switcher")}
              </h2>
            </div>
            <span className="text-xs font-bold text-[#1F3D61]">
              {t(
                `सबै डेमो पासवर्ड: ${localizeDigits("123456", lang)}`,
                "All fixed demo passwords: 123456"
              )}
            </span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {DEMO_PERSONAS.map((persona) => {
              const Icon = persona.icon;
              const isBusy = loading === persona.role;
              return (
                <button
                  key={persona.role}
                  type="button"
                  disabled={loading !== null}
                  onClick={() =>
                    performLogin(persona.phone, persona.password, persona)
                  }
                  className="group flex flex-col justify-between rounded-2xl border-2 border-[#1F3D61]/25 bg-[#F8FAFC] p-3.5 text-left transition hover:border-[#C09840] hover:bg-white disabled:opacity-50"
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#1F3D61]/25 bg-white text-[#0C2641] transition group-hover:border-[#C09840] group-hover:bg-[#0C2641] group-hover:text-[#C09840]">
                        <Icon className="h-4 w-4" />
                      </span>
                      <ArrowRight className="h-4 w-4 text-[#1F3D61]" />
                    </div>
                    <p className="mt-2.5 text-sm font-extrabold text-[#0C2641]">
                      {lang === "ne" ? persona.label_ne : persona.label_en}
                    </p>
                    <p className="text-xs font-semibold text-neutral-700">
                      {lang === "ne" ? persona.name_ne : persona.name_en}
                    </p>
                    <p className="mt-0.5 font-mono text-[11px] font-bold text-[#1F3D61]">
                      {localizeDigits(persona.phone, lang)}
                    </p>
                  </div>
                  <p className="mt-2 border-t border-neutral-200 pt-2 text-xs font-bold text-[#14532D]">
                    {isBusy
                      ? t("प्रवेश हुँदैछ...", "Entering...")
                      : lang === "ne"
                      ? persona.note_ne
                      : persona.note_en}
                  </p>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
