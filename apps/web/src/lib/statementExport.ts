import { formatNPR, localizeDigits } from "@/lib/api";

export type StatementLang = "ne" | "en";

export interface StatementRow {
  date: string;
  refNo: string;
  particulars_en: string;
  particulars_ne?: string;
  debitPaisa: number; // Outflow / Withdrawal / Loan (Red)
  creditPaisa: number; // Inflow / Deposit / Repayment (Green)
  balancePaisa: number;
}

export interface StatementMeta {
  coopName_en: string;
  coopName_ne: string;
  coopAddress_en: string;
  coopAddress_ne: string;
  accountHolder_en: string;
  accountHolder_ne: string;
  accountId: string;
  phone: string;
  statementTitle_en: string;
  statementTitle_ne: string;
  closingBalancePaisa: number;
}

function paisaToDecimalString(paisa: number, lang: StatementLang): string {
  const safe = Math.max(0, Math.round(paisa));
  const whole = Math.floor(safe / 100);
  const frac = String(safe % 100).padStart(2, "0");
  return localizeDigits(`${whole}.${frac}`, lang);
}

/**
 * 1. Downloads an exact CSV statement in either English or Nepali.
 */
export function downloadStatementCSV(
  meta: StatementMeta,
  rows: StatementRow[],
  filename: string,
  statementLang: StatementLang = "en"
) {
  const isNe = statementLang === "ne";
  const escapeCsv = (val: string | number) =>
    `"${String(val).replace(/"/g, '""')}"`;

  const headers = isNe
    ? [
        "मिति",
        "भौचर / रिफरेन्स नं.",
        "विवरण",
        "झिकेको / ऋण (रु.)",
        "जम्मा / आय (रु.)",
        "बाँकी मौज्दात (रु.)",
      ]
    : [
        "Date",
        "Reference No.",
        "Particulars",
        "Debit / Outflow (NPR)",
        "Credit / Inflow (NPR)",
        "Running Balance (NPR)",
      ];

  const metaLine = isNe
    ? [
        `संस्था: ${meta.coopName_ne}`,
        `खातावाला: ${meta.accountHolder_ne} (${localizeDigits(meta.accountId, "ne")})`,
        `फोन: ${localizeDigits(meta.phone, "ne")}`,
      ]
    : [
        `Cooperative: ${meta.coopName_en}`,
        `Account Holder: ${meta.accountHolder_en} (${meta.accountId})`,
        `Phone: ${meta.phone}`,
      ];

  const lines = [
    metaLine.map(escapeCsv).join(","),
    headers.map(escapeCsv).join(","),
    ...rows.map((r) =>
      [
        localizeDigits(r.date, statementLang),
        localizeDigits(r.refNo, statementLang),
        isNe ? r.particulars_ne || r.particulars_en : r.particulars_en,
        r.debitPaisa > 0 ? paisaToDecimalString(r.debitPaisa, statementLang) : "",
        r.creditPaisa > 0 ? paisaToDecimalString(r.creditPaisa, statementLang) : "",
        paisaToDecimalString(r.balancePaisa, statementLang),
      ]
        .map(escapeCsv)
        .join(",")
    ),
  ];

  const blob = new Blob(["\uFEFF" + lines.join("\n")], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const suffix = isNe ? "_NE" : "_EN";
  a.download = filename.replace(/\.csv$/i, "") + `${suffix}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * 2. Opens an Elderly-Friendly, Large-Font Bank Passbook Statement Sheet
 *    in the user's chosen language (Nepali or English) with Navy & Gold header
 *    and Green Credit / Red Debit rows.
 */
export function openPrintableBankStatement(
  meta: StatementMeta,
  rows: StatementRow[],
  statementLang: StatementLang = "en"
) {
  const win = window.open("", "_blank", "width=940,height=760");
  if (!win) return;

  const isNe = statementLang === "ne";
  const todayRaw = new Date().toLocaleDateString(isNe ? "ne-NP" : "en-NP", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  const today = localizeDigits(todayRaw, statementLang);

  const coopName = isNe ? meta.coopName_ne : meta.coopName_en;
  const coopAddress = isNe ? meta.coopAddress_ne : meta.coopAddress_en;
  const holder = isNe ? meta.accountHolder_ne : meta.accountHolder_en;
  const title = isNe ? meta.statementTitle_ne : meta.statementTitle_en;

  const rowsHtml = rows
    .map(
      (r) => `
      <tr>
        <td>${localizeDigits(r.date, statementLang)}</td>
        <td class="mono">${localizeDigits(r.refNo, statementLang)}</td>
        <td><strong>${isNe ? r.particulars_ne || r.particulars_en : r.particulars_en}</strong></td>
        <td class="num debit">${r.debitPaisa > 0 ? "- " + formatNPR(r.debitPaisa, statementLang) : "—"}</td>
        <td class="num credit">${r.creditPaisa > 0 ? "+ " + formatNPR(r.creditPaisa, statementLang) : "—"}</td>
        <td class="num bal">${formatNPR(r.balancePaisa, statementLang)}</td>
      </tr>
    `
    )
    .join("");

  win.document.write(`<!DOCTYPE html>
<html lang="${statementLang}">
<head>
  <meta charset="utf-8" />
  <title>${title} — ${holder}</title>
  <style>
    body { font-family: Arial, "Noto Sans Devanagari", sans-serif; color: #0C2641; margin: 24px; background: #fff; font-size: 16px; line-height: 1.5; }
    .banner { background: linear-gradient(90deg, #0C2641 0%, #1F3D61 60%, #0C2641 100%); color: #fff; border-bottom: 4px solid #C09840; border-radius: 12px; padding: 18px 22px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 18px; }
    h1 { margin: 0; font-size: 22px; }
    .sub { margin: 4px 0 0; font-size: 14px; color: #F5E6C4; }
    .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; background: #F4F6FA; border: 2px solid #1F3D61; border-radius: 10px; padding: 14px; margin-bottom: 20px; font-size: 15px; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 15px; }
    th, td { border: 1.5px solid #1F3D61; padding: 10px 12px; text-align: left; }
    th { background: #0C2641; color: #fff; font-size: 14px; }
    tr:nth-child(even) { background: #F8FAFC; }
    .num { text-align: right; font-weight: bold; white-space: nowrap; }
    .credit { color: #14532D; background: #ECFDF5; }
    .debit { color: #991B1B; background: #FEF2F2; }
    .bal { color: #0C2641; background: #EEF3F9; }
    .mono { font-family: monospace; font-size: 13px; }
    .footer { margin-top: 24px; border-top: 2px solid #C09840; padding-top: 12px; font-size: 13px; color: #1F3D61; display: flex; justify-content: space-between; font-weight: bold; }
    .print-btn { background: #C09840; color: #0C2641; border: 2px solid #fff; padding: 10px 18px; font-size: 15px; font-weight: bold; border-radius: 8px; cursor: pointer; }
    @media print { .no-print { display: none; } body { margin: 10px; } }
  </style>
</head>
<body>
  <div class="banner">
    <div>
      <h1>${coopName}</h1>
      <p class="sub">${coopAddress} • <strong>${title}</strong></p>
    </div>
    <button class="print-btn no-print" onclick="window.print()">
      ${isNe ? "प्रिन्ट / PDF सेभ गर्नुहोस्" : "Print / Save PDF"}
    </button>
  </div>

  <div class="meta">
    <div><strong>${isNe ? "खातावाला:" : "Account Holder:"}</strong> ${holder}</div>
    <div><strong>${isNe ? "सदस्य / समूह नं.:" : "Member / Group ID:"}</strong> ${localizeDigits(meta.accountId, statementLang)}</div>
    <div><strong>${isNe ? "फोन नम्बर:" : "Phone Number:"}</strong> ${localizeDigits(meta.phone, statementLang)}</div>
    <div><strong>${isNe ? "स्टेटमेन्ट मिति:" : "Statement Date:"}</strong> ${today}</div>
    <div><strong>${isNe ? "हालको बाँकी मौज्दात:" : "Closing Balance:"}</strong> <span style="color:#14532D;font-weight:bold;">${formatNPR(meta.closingBalancePaisa, statementLang)}</span></div>
    <div><strong>${isNe ? "प्रमाणिकरण:" : "Verification:"}</strong> ${isNe ? "SahakariShield सुरक्षित लेजर" : "SahakariShield Tamper-Evident Ledger"}</div>
  </div>

  <table>
    <thead>
      <tr>
        <th>${isNe ? "मिति" : "Date"}</th>
        <th>${isNe ? "भौचर नं." : "Ref No."}</th>
        <th>${isNe ? "विवरण" : "Particulars"}</th>
        <th class="num">${isNe ? "झिकेको (-)" : "Debit (-)"}</th>
        <th class="num">${isNe ? "जम्मा (+)" : "Credit (+)"}</th>
        <th class="num">${isNe ? "बाँकी मौज्दात" : "Balance"}</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>

  <div class="footer">
    <span>${isNe ? "Powered by SahakariShield — प्रमाणित सहकारी पासबुक विवरण" : "Powered by SahakariShield — Tamper-Evident Cooperative Passbook"}</span>
    <span>${isNe ? "सदस्य अभिलेखको लागि" : "Printed for Member Records"}</span>
  </div>
</body>
</html>`);
  win.document.close();
}
