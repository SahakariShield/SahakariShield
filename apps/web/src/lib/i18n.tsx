"use client";

import React, { createContext, useContext, useEffect, useState } from "react";

export type Lang = "ne" | "en";

interface LanguageContextValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  toggleLang: () => void;
  t: (neText: string, enText: string) => string;
  formatLiveDateTime: (date: Date) => { dateStr: string; timeStr: string };
}

const LANG_STORAGE_KEY = "sahakarishield_lang";

const NEPALI_DIGITS = ["०", "१", "२", "३", "४", "५", "६", "७", "८", "९"];

export function toNepaliDigits(value: string | number): string {
  return String(value).replace(/\d/g, (d) => NEPALI_DIGITS[Number(d)] ?? d);
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  // Always starts in Nepali ("ne") by default
  const [lang, setLangState] = useState<Lang>("ne");

  useEffect(() => {
    try {
      const saved = localStorage.getItem(LANG_STORAGE_KEY);
      if (saved === "ne" || saved === "en") {
        setLangState(saved);
      }
    } catch {
    }
  }, []);

  const setLang = (next: Lang) => {
    setLangState(next);
    try {
      localStorage.setItem(LANG_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  };

  const toggleLang = () => setLang(lang === "ne" ? "en" : "ne");

  const t = (neText: string, enText: string) =>
    lang === "ne" ? neText : enText;

  const formatLiveDateTime = (date: Date) => {
    if (lang === "ne") {
      const days = [
        "आइतबार",
        "सोमबार",
        "मंगलबार",
        "बुधबार",
        "बिहिबार",
        "शुक्रबार",
        "शनिबार",
      ];
      const months = [
        "जनवरी",
        "फेब्रुअरी",
        "मार्च",
        "अप्रिल",
        "मे",
        "जुन",
        "जुलाई",
        "अगस्ट",
        "सेप्टेम्बर",
        "अक्टोबर",
        "नोभेम्बर",
        "डिसेम्बर",
      ];
      const dayName = days[date.getDay()];
      const monthName = months[date.getMonth()];
      const dayNum = toNepaliDigits(date.getDate());
      const yearNum = toNepaliDigits(date.getFullYear());

      const h24 = date.getHours();
      const h12 = h24 % 12 || 12;
      const mins = String(date.getMinutes()).padStart(2, "0");
      const period =
        h24 < 12 ? "बिहान" : h24 < 17 ? "दिउँसो" : h24 < 20 ? "साँझ" : "राति";

      return {
        dateStr: `${dayName}, ${dayNum} ${monthName} ${yearNum}`,
        timeStr: `${period} ${toNepaliDigits(h12)}:${toNepaliDigits(mins)}`,
      };
    }

    return {
      dateStr: date.toLocaleDateString("en-US", {
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
      }),
      timeStr:
        date.toLocaleTimeString("en-US", {
          hour: "2-digit",
          minute: "2-digit",
        }) + " NST",
    };
  };

  return (
    <LanguageContext.Provider
      value={{ lang, setLang, toggleLang, t, formatLiveDateTime }}
    >
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  if (!ctx) {
    throw new Error("useLanguage must be used inside LanguageProvider");
  }
  return ctx;
}
