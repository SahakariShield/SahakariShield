import { formatNPR } from "@/lib/api";

export interface StatementRow {
  date: string;
  refNo: string;
  particulars: string;
  debitPaisa: number; // Outflow / Withdrawal / Loan
  creditPaisa: number; // Inflow / Deposit / Repayment
  balancePaisa: number;
}

export interface StatementMeta {
  coopName: string;
  coopAddress: string;
  accountHolder: string;
  accountId: string;
  phone: string;
  statementTitle: string;
  closingBalancePaisa: number;
}

/**
 * 1. Downloads a clean CSV file (opens in Excel / Google Sheets).
 */
export function downloadStatementCSV(
  meta: StatementMeta,
  rows: StatementRow[],
  filename: string
) {
  const escapeCsv = (val: string | number) => {
    const str = String(val).replace(/"/g, '""');
    return `"${str}"`;
  };

  const headers = [
    "Date",
    "Reference No.",
    "Particulars",
    "Debit (NPR)",
    "Credit (NPR)",
    "Balance (NPR)",
  ];

  const lines = [
    [`Cooperative: ${meta.coopName}`, `Account: ${meta.accountHolder} (${meta.accountId})`].map(escapeCsv).join(","),
    headers.map(escapeCsv).join(","),
    ...rows.map((r) =>
      [
        r.date,
        r.refNo,
        r.particulars,
        r.debitPaisa > 0 ? (r.debitPaisa / 100).toFixed(2) : "",
        r.creditPaisa > 0 ? (r.creditPaisa / 100).toFixed(2) : "",
        (r.balancePaisa / 100).toFixed(2),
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
  a.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * 2. Opens an Elderly-Friendly, Large-Font Bank Passbook Statement Sheet
 *    (ready to Print or Save as PDF — just like a Nepali bank passbook).
 */
export function openPrintableBankStatement(
  meta: StatementMeta,
  rows: StatementRow[]
) {
  const win = window.open("", "_blank", "width=900,height=720");
  if (!win) return;

  const today = new Date().toLocaleDateString("en-NP", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  const rowsHtml = rows
    .map(
      (r) => `
      <tr>
        <td>${r.date}</td>
        <td class="mono">${r.refNo}</td>
        <td><strong>${r.particulars}</strong></td>
        <td class="num debit">${r.debitPaisa > 0 ? "- " + formatNPR(r.debitPaisa) : "—"}</td>
        <td class="num credit">${r.creditPaisa > 0 ? "+ " + formatNPR(r.creditPaisa) : "—"}</td>
        <td class="num bal">${formatNPR(r.balancePaisa)}</td>
      </tr>
    `
    )
    .join("");

  win.document.write(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${meta.statementTitle} — ${meta.accountHolder}</title>
  <style>
    body { font-family: Arial, sans-serif; color: #111; margin: 28px; background: #fff; font-size: 16px; line-height: 1.5; }
    .header { border-bottom: 3px solid #111; padding-bottom: 14px; margin-bottom: 18px; display: flex; justify-content: space-between; align-items: flex-start; }
    h1 { margin: 0; font-size: 24px; }
    .sub { margin: 4px 0 0; font-size: 14px; color: #333; }
    .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; background: #f8f8f5; border: 2px solid #222; border-radius: 10px; padding: 14px; margin-bottom: 20px; font-size: 15px; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 15px; }
    th, td { border: 1.5px solid #333; padding: 10px 12px; text-align: left; }
    th { background: #111; color: #fff; font-size: 14px; text-transform: uppercase; }
    tr:nth-child(even) { background: #fafaf7; }
    .num { text-align: right; font-weight: bold; white-space: nowrap; }
    .credit { color: #14532D; }
    .debit { color: #991B1B; }
    .bal { color: #111; background: #f1f5f9; }
    .mono { font-family: monospace; font-size: 13px; }
    .footer { margin-top: 24px; border-top: 2px dashed #555; padding-top: 12px; font-size: 13px; color: #333; display: flex; justify-content: space-between; }
    .print-btn { background: #14532D; color: #fff; border: 2px solid #111; padding: 10px 18px; font-size: 15px; font-weight: bold; border-radius: 8px; cursor: pointer; }
    @media print { .no-print { display: none; } body { margin: 12px; } }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1>${meta.coopName}</h1>
      <p class="sub">${meta.coopAddress} • <strong>${meta.statementTitle}</strong></p>
    </div>
    <button class="print-btn no-print" onclick="window.print()">Print / Save PDF</button>
  </div>

  <div class="meta">
    <div><strong>Account Holder:</strong> ${meta.accountHolder}</div>
    <div><strong>Member / Group ID:</strong> ${meta.accountId}</div>
    <div><strong>Phone Number:</strong> ${meta.phone}</div>
    <div><strong>Statement Date:</strong> ${today}</div>
    <div><strong>Closing Balance:</strong> <span class="credit">${formatNPR(meta.closingBalancePaisa)}</span></div>
    <div><strong>Verification:</strong> SahakariShield Append-Only Ledger</div>
  </div>

  <table>
    <thead>
      <tr>
        <th>Date</th>
        <th>Ref No.</th>
        <th>Particulars (विवरण)</th>
        <th class="num">Debit (झिकेको)</th>
        <th class="num">Credit (जम्मा)</th>
        <th class="num">Balance (बाँकी)</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>

  <div class="footer">
    <span>Powered by SahakariShield — Tamper-Evident Cooperative Passbook</span>
    <span>Printed for Member Records</span>
  </div>
</body>
</html>`);
  win.document.close();
}
