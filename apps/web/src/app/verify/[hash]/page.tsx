"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import {
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  QrCode,
  ArrowLeft,
} from "lucide-react";
import { apiFetch, formatNPR } from "@/lib/api";
import { DEFAULT_COOP_SLUG, FINANCE_THEME } from "@/lib/coops";
import { useLanguage } from "@/lib/i18n";
import {
  buildDemoVerifiedReceipt,
  ReceiptProofBundle,
  VerificationOutcome,
  verifyMerkleInclusionProof,
} from "@/lib/webcrypto";

export default function PublicVerifyQrPage() {
  const params = useParams();
  const { lang, setLang, t } = useLanguage();
  const hash = typeof params?.hash === "string" ? params.hash : "";

  const [loading, setLoading] = useState(true);
  const [bundle, setBundle] = useState<ReceiptProofBundle | null>(null);
  const [outcome, setOutcome] = useState<VerificationOutcome | null>(null);

  useEffect(() => {
    let active = true;

    async function checkHash() {
      setLoading(true);

      // 1. Try backend public verify endpoint first
      const apiRes = await apiFetch<ReceiptProofBundle>(
        `/audit/verify-receipt/${encodeURIComponent(hash)}`
      );

      if (active && apiRes.ok && apiRes.data) {
        const result = await verifyMerkleInclusionProof(apiRes.data);
        setBundle(apiRes.data);
        setOutcome(result);
        setLoading(false);
        return;
      }

      // 2. Offline / Demo local WebCrypto verification
      const demoBundle = await buildDemoVerifiedReceipt();
      if (!active) return;

      if (hash.toLowerCase() === demoBundle.leaf_hash.toLowerCase()) {
        const result = await verifyMerkleInclusionProof(demoBundle);
        setBundle(demoBundle);
        setOutcome(result);
      } else {
        setBundle(null);
        setOutcome({
          verified: false,
          recomputedLeaf: hash,
          recomputedRoot: "MISMATCH",
          anchoredRoot: demoBundle.anchored_merkle_root,
          stepsChecked: 0,
        });
      }
      setLoading(false);
    }

    if (hash) checkHash();
    return () => {
      active = false;
    };
  }, [hash]);

  return (
    <div className="min-h-screen bg-[#F5F5F0] px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-xl space-y-6">
        {/* Top Bar with Language Toggle (No Login Required) */}
        <div className="flex items-center justify-between">
          <Link
            href={`/c/${DEFAULT_COOP_SLUG}`}
            className="inline-flex items-center gap-1.5 text-sm font-extrabold text-[#111111] hover:underline"
          >
            <ArrowLeft className="h-4 w-4" />
            {t("सहकारी पोर्टलमा फर्कनुहोस्", "Back to Portal")}
          </Link>

          <div className="inline-flex rounded-full border-2 border-neutral-400 bg-white p-0.5 text-xs font-bold">
            <button
              type="button"
              onClick={() => setLang("ne")}
              className={`rounded-full px-3 py-1 ${
                lang === "ne" ? "bg-[#14532D] text-white" : "text-[#111111]"
              }`}
            >
              नेपाली
            </button>
            <button
              type="button"
              onClick={() => setLang("en")}
              className={`rounded-full px-3 py-1 ${
                lang === "en" ? "bg-[#14532D] text-white" : "text-[#111111]"
              }`}
            >
              EN
            </button>
          </div>
        </div>

        {/* Public Verification Card */}
        <div className="rounded-3xl border-2 border-neutral-300 bg-white p-6 shadow-sm sm:p-8">
          <div className="flex items-center gap-3 border-b-2 border-neutral-200 pb-4">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#14532D] text-white">
              <QrCode className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl font-extrabold text-[#111111]">
                {t(
                  "पासबुक QR सार्वजनिक प्रमाणिकरण",
                  "Public Passbook QR Verification"
                )}
              </h1>
              <p className="text-xs font-semibold text-neutral-700">
                {t(
                  "लग-इन बिना रसिदको सत्यता जाँच (WebCrypto SHA-256)",
                  "No-login cryptographic receipt check via browser WebCrypto"
                )}
              </p>
            </div>
          </div>

          {loading ? (
            <div className="py-10 text-center text-sm font-bold text-neutral-700">
              {t("रसिदको ह्यास प्रमाणित हुँदैछ...", "Verifying Merkle proof...")}
            </div>
          ) : outcome?.verified && bundle ? (
            <div className="mt-5 space-y-4">
              <div
                className={`flex items-start gap-3 rounded-2xl border-2 p-4 ${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder}`}
              >
                <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-[#14532D]" />
                <div>
                  <p className="text-base font-extrabold text-[#14532D]">
                    {t(
                      "✓ प्रमाणित आधिकारिक रसिद (VERIFIED)",
                      "✓ AUTHENTIC RECEIPT VERIFIED"
                    )}
                  </p>
                  <p className="mt-0.5 text-xs font-bold text-neutral-800">
                    {t(
                      "यो रसिद पाटन सामुदायिक सहकारीको अपरिवर्तनीय मर्कल लेजरमा सुरक्षित छ।",
                      "This receipt is mathematically included in Patan Samudayik SACCOS's sealed Merkle ledger."
                    )}
                  </p>
                </div>
              </div>

              <div className="space-y-2.5 rounded-2xl border-2 border-neutral-300 bg-[#FAFAF8] p-4 text-sm">
                <div className="flex justify-between">
                  <span className="font-bold text-neutral-700">
                    {t("रसिद नं.:", "Receipt ID:")}
                  </span>
                  <span className="font-mono font-extrabold text-[#111111]">
                    {bundle.receipt_id}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="font-bold text-neutral-700">
                    {t("प्रमाणित रकम:", "Verified Amount:")}
                  </span>
                  <span className="font-extrabold text-[#14532D]">
                    + {formatNPR(bundle.amount_paisa)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="font-bold text-neutral-700">
                    {t("मिति:", "Sealed Batch Date:")}
                  </span>
                  <span className="font-extrabold text-[#111111]">
                    {bundle.batch_date}
                  </span>
                </div>
                <div className="border-t border-neutral-300 pt-2.5">
                  <p className="text-xs font-bold text-neutral-700">
                    {t("रसिद ह्यास (SHA-256):", "Receipt Leaf Hash (SHA-256):")}
                  </p>
                  <p className="mt-0.5 break-all font-mono text-[11px] font-bold text-[#111111]">
                    {outcome.recomputedLeaf}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-bold text-neutral-700">
                    {t("मर्कल रुट:", "Anchored Merkle Root:")}
                  </p>
                  <p className="mt-0.5 break-all font-mono text-[11px] font-bold text-[#14532D]">
                    {outcome.recomputedRoot}
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div
              className={`mt-5 flex items-start gap-3 rounded-2xl border-2 p-5 ${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder}`}
            >
              <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-[#991B1B]" />
              <div>
                <p className="text-base font-extrabold text-[#991B1B]">
                  {t(
                    "⚠ रसिद प्रमाणित हुन सकेन (UNVERIFIED)",
                    "⚠ RECEIPT COULD NOT BE VERIFIED"
                  )}
                </p>
                <p className="mt-1 text-xs font-bold text-neutral-800">
                  {t(
                    "यो QR कोड आधिकारिक मर्कल लेजरसँग मिलेन। कृपया सहकारीको कार्यालय वा लेखा सुपरीवेक्षण समितिमा सम्पर्क गर्नुहोस्।",
                    "This QR hash does not match any sealed entry in the cooperative's Merkle ledger."
                  )}
                </p>
                <p className="mt-2 break-all font-mono text-[11px] text-[#991B1B]">
                  Hash: {hash}
                </p>
              </div>
            </div>
          )}

          <p className="mt-6 flex items-center justify-center gap-1.5 text-xs font-bold text-neutral-700">
            <ShieldCheck className="h-4 w-4 text-[#14532D]" />
            <span>Powered by SahakariShield</span>
          </p>
        </div>
      </div>
    </div>
  );
}
