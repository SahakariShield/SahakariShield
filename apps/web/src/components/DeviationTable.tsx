"use client";

import { ShieldAlert, X, AlertTriangle } from "lucide-react";
import { FlaggedField } from "@/lib/api";
import { useLanguage } from "@/lib/i18n";

interface DeviationTableProps {
  flaggedFields: FlaggedField[];
  summaryMessage?: string;
  onDismiss?: () => void;
}

export default function DeviationTable({
  flaggedFields,
  summaryMessage,
  onDismiss,
}: DeviationTableProps) {
  const { t } = useLanguage();

  if (!flaggedFields || flaggedFields.length === 0) return null;

  return (
    <div
      role="alert"
      className="rounded-3xl border-2 border-[#B91C1C] bg-[#FEF2F2] shadow-sm"
    >
      {/* High-Contrast Crimson Banner */}
      <div className="flex items-start justify-between gap-3 rounded-t-[22px] bg-[#991B1B] px-5 py-4 text-white">
        <div className="flex items-start gap-3">
          <ShieldAlert className="mt-0.5 h-6 w-6 shrink-0" />
          <div>
            <h3 className="text-sm font-extrabold tracking-wide uppercase sm:text-base">
              {t(
                "⚠ EMMA कानुनी रोक — कारोबार अस्वीकृत (HTTP 422)",
                "⚠ EMMA STATUTORY GATE — HARD BLOCK (HTTP 422)"
              )}
            </h3>
            <p className="mt-0.5 text-xs font-semibold text-red-100 sm:text-sm">
              {summaryMessage ||
                t(
                  "लेजरमा दर्ता हुनुअघि नै सहकारी ऐन उल्लंघन रोकियो (शून्य AI अनुमान)।",
                  "Blocked deterministically before ledger commit. Zero AI guesswork."
                )}
            </p>
          </div>
        </div>

        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={t("बन्द गर्नुहोस्", "Dismiss alert")}
            className="rounded-lg border border-red-300/60 p-1.5 text-white hover:bg-[#7F1D1D]"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Flagged-Fields Deviation Table */}
      <div className="overflow-x-auto p-5">
        <p className="mb-3 flex items-center gap-1.5 text-xs font-extrabold tracking-wide text-[#991B1B] uppercase">
          <AlertTriangle className="h-4 w-4" />
          {t(
            "Niural EMMA कानुनी उल्लंघन विवरण तालिका",
            "Niural EMMA Flagged-Fields Deviation Table"
          )}
        </p>

        <table className="w-full border-collapse overflow-hidden rounded-2xl border-2 border-[#B91C1C] bg-white text-left text-sm">
          <thead>
            <tr className="border-b-2 border-[#B91C1C] bg-[#FEE2E2] text-xs font-extrabold text-[#111111] uppercase">
              <th className="px-4 py-3">
                {t("उल्लंघन क्षेत्र (Field)", "Flagged Field")}
              </th>
              <th className="px-4 py-3">
                {t("प्रविष्ट मान (Actual)", "Actual Value")}
              </th>
              <th className="px-4 py-3">
                {t("कानुनी सीमा (Limit)", "Legal Limit")}
              </th>
              <th className="px-4 py-3">
                {t("नेपाल कानुन दफा", "Nepal Law Citation")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y-2 divide-red-100">
            {flaggedFields.map((item, idx) => (
              <tr key={`${item.field}-${idx}`} className="bg-white">
                <td className="px-4 py-3.5 font-mono text-xs font-extrabold text-[#111111]">
                  {item.field}
                </td>
                <td className="px-4 py-3.5 font-extrabold text-[#991B1B]">
                  ⚠ {String(item.actual)}
                </td>
                <td className="px-4 py-3.5 font-bold text-[#111111]">
                  {String(item.legal_limit)}
                </td>
                <td className="px-4 py-3.5 text-xs">
                  <span className="inline-block rounded-lg border border-[#B91C1C] bg-[#FEF2F2] px-2.5 py-1 font-extrabold text-[#991B1B]">
                    {item.law_citation}
                  </span>
                  {item.message && (
                    <p className="mt-1.5 font-semibold text-neutral-800">
                      {item.message}
                    </p>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
