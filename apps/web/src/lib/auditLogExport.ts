import { formatNPR, localizeDigits } from "@/lib/api";
import type { VerifiedCoop } from "@/lib/coops";
import type {
  CoopFraudAssessment,
  MemberFraudAssessment,
  TxFraudAssessment,
} from "@/lib/fraudEngine";
import { riskTierLabel } from "@/lib/fraudEngine";
import type { LiveTransaction, MemberRecord } from "@/lib/liveStore";
import type { StatementLang } from "@/lib/statementExport";

export interface PrintableAlertItem {
  id: string;
  tier: "IMMEDIATE" | "WEEKLY";
  title_en: string;
  title_ne: string;
  member_name: string;
  amount_paisa: number;
  fraud_probability: number;
  law_citation: string;
  verdict_label?: string;
  verdict_note?: string;
  sealed_hash?: string;
}

function escapeHtml(raw: string | number | undefined | null): string {
  const amp = "&";
  return String(raw ?? "")
    .replace(/&/g, `${amp}amp;`)
    .replace(/</g, `${amp}lt;`)
    .replace(/>/g, `${amp}gt;`)
    .replace(/"/g, `${amp}quot;`);
}

function riskColorClass(tier: string): string {
  if (tier === "CRITICAL" || tier === "HIGH") return "risk-high";
  if (tier === "MEDIUM") return "risk-med";
  return "risk-low";
}

/**
 * Exports full Cooperative Audit CSV (every member summary + every transaction + risk %).
 */
export function exportAuditLogCSV(
  coop: VerifiedCoop,
  members: MemberRecord[],
  memberScores: Map<string, MemberFraudAssessment>,
  txs: LiveTransaction[],
  txScores: Map<string, TxFraudAssessment>,
  lang: StatementLang
) {
  const isNe = lang === "ne";
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;

  const lines: string[] = [
    [
      isNe ? `सहकारी लेखापरीक्षण लग: ${coop.name_ne}` : `Cooperative Audit Log: ${coop.name_en}`,
      isNe ? `दर्ता नं.: ${localizeDigits(coop.reg_no, "ne")}` : `Reg No.: ${coop.reg_no}`,
    ]
      .map(esc)
      .join(","),
    "",
    [isNe ? "=== सबै सदस्यहरूको सारांश ===" : "=== MEMBER AUDIT DIRECTORY ==="]
      .map(esc)
      .join(","),
    (isNe
      ? [
          "सदस्य नं.",
          "नाम",
          "भूमिका",
          "फोन",
          "बचत",
          "ऋण",
          "कारोबार संख्या",
          "जडान (Collusion Links)",
          "जोखिम सम्भावना (%)",
          "स्थिति",
        ]
      : [
          "Member ID",
          "Name",
          "Role",
          "Phone",
          "Live Savings (NPR)",
          "Live Debt (NPR)",
          "Tx Count",
          "Collusion Links",
          "Anomaly Risk (%)",
          "Status",
        ]
    )
      .map(esc)
      .join(","),
    ...members.map((m) => {
      const sc = memberScores.get(m.member_id);
      return [
        localizeDigits(m.member_id, lang),
        isNe ? m.name_ne : m.name_en,
        m.role,
        localizeDigits(m.phone, lang),
        localizeDigits(((sc?.live_savings_paisa ?? 0) / 100).toFixed(2), lang),
        localizeDigits(((sc?.live_debt_paisa ?? 0) / 100).toFixed(2), lang),
        localizeDigits(sc?.tx_count ?? 0, lang),
        localizeDigits(sc?.collusion_degree ?? 0, lang),
        localizeDigits((sc?.fraud_probability ?? 0).toFixed(1), lang),
        sc ? riskTierLabel(sc.tier, lang) : "",
      ]
        .map(esc)
        .join(",");
    }),
    "",
    [isNe ? "=== सबै कारोबारहरूको विवरण ===" : "=== FULL TRANSACTION AUDIT LOG ==="]
      .map(esc)
      .join(","),
    (isNe
      ? [
          "रसिद नं.",
          "समय",
          "सदस्य नं.",
          "सदस्य नाम",
          "प्रकार",
          "माध्यम",
          "रकम",
          "भौचर नं.",
          "जमानतकर्ता",
          "जोखिम सम्भावना (%)",
          "कारण",
        ]
      : [
          "Tx ID",
          "Time",
          "Member ID",
          "Member Name",
          "Type",
          "Channel",
          "Amount (NPR)",
          "Ref No.",
          "Guarantor",
          "Anomaly Risk (%)",
          "Simple Audit Note",
        ]
    )
      .map(esc)
      .join(","),
    ...txs.map((tx) => {
      const sc = txScores.get(tx.id);
      return [
        localizeDigits(tx.id, lang),
        localizeDigits(tx.timestamp, lang),
        localizeDigits(tx.member_id, lang),
        tx.member_name,
        tx.transaction_type,
        tx.payment_channel,
        localizeDigits((tx.amount_paisa / 100).toFixed(2), lang),
        localizeDigits(tx.reference_no, lang),
        tx.guarantor_member_id || tx.guarantor_role,
        localizeDigits((sc?.fraud_probability ?? 0).toFixed(1), lang),
        isNe ? sc?.simple_note_ne || "" : sc?.simple_note_en || "",
      ]
        .map(esc)
        .join(",");
    }),
  ];

  const blob = new Blob(["\uFEFF" + lines.join("\n")], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Audit_Log_${coop.slug}_${lang.toUpperCase()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Opens a Print / Save-PDF Full-Sahakari Audit Log Report.
 */
export function openPrintableCoopAuditReport(
  coop: VerifiedCoop,
  stats: {
    depositsPaisa: number;
    liquidReservePaisa: number;
    liquidityPct: number;
  },
  coopScore: CoopFraudAssessment,
  members: MemberRecord[],
  memberScores: Map<string, MemberFraudAssessment>,
  txs: LiveTransaction[],
  txScores: Map<string, TxFraudAssessment>,
  tamperActive: boolean,
  alerts: PrintableAlertItem[],
  lang: StatementLang
) {
  const win = window.open("", "_blank", "width=1024,height=800");
  if (!win) return;

  const isNe = lang === "ne";
  const nowStr = localizeDigits(
    new Date().toLocaleString(isNe ? "ne-NP" : "en-NP"),
    lang
  );

  const memberRows = members
    .map((m) => {
      const sc = memberScores.get(m.member_id);
      const tier = sc?.tier ?? "LOW";
      return `
      <tr>
        <td class="mono">${escapeHtml(localizeDigits(m.member_id, lang))}</td>
        <td><strong>${escapeHtml(isNe ? m.name_ne : m.name_en)}</strong><br/><span class="muted">${escapeHtml(m.role)} • ${escapeHtml(localizeDigits(m.phone, lang))}</span></td>
        <td class="num credit">+ ${escapeHtml(formatNPR(sc?.live_savings_paisa ?? 0, lang))}</td>
        <td class="num debit">${(sc?.live_debt_paisa ?? 0) > 0 ? "- " : ""}${escapeHtml(formatNPR(sc?.live_debt_paisa ?? 0, lang))}</td>
        <td class="center">${escapeHtml(localizeDigits(sc?.tx_count ?? 0, lang))}</td>
        <td class="center">${escapeHtml(localizeDigits(sc?.collusion_degree ?? 0, lang))}</td>
        <td class="center ${riskColorClass(tier)}"><strong>${escapeHtml(localizeDigits((sc?.fraud_probability ?? 0).toFixed(1), lang))}%</strong><br/>${escapeHtml(riskTierLabel(tier, lang))}</td>
      </tr>`;
    })
    .join("");

  const txRows = txs
    .map((tx) => {
      const sc = txScores.get(tx.id);
      const tier = sc?.tier ?? "LOW";
      const isIn =
        tx.transaction_type === "DEPOSIT" ||
        tx.transaction_type === "LOAN_REPAYMENT";
      return `
      <tr>
        <td class="mono">${escapeHtml(localizeDigits(tx.id, lang))}<br/><span class="muted">${escapeHtml(localizeDigits(tx.timestamp, lang))}</span></td>
        <td><strong>${escapeHtml(tx.member_name)}</strong> (${escapeHtml(localizeDigits(tx.member_id, lang))})<br/><span class="muted">${escapeHtml(tx.purpose)}</span></td>
        <td>${escapeHtml(tx.payment_channel)}<br/><span class="mono muted">${escapeHtml(localizeDigits(tx.reference_no, lang))}</span></td>
        <td class="num ${isIn ? "credit" : "debit"}">${isIn ? "+" : "-"} ${escapeHtml(formatNPR(tx.amount_paisa, lang))}</td>
        <td class="center ${riskColorClass(tier)}"><strong>${escapeHtml(localizeDigits((sc?.fraud_probability ?? 0).toFixed(1), lang))}%</strong><br/>${escapeHtml(isNe ? sc?.simple_note_ne : sc?.simple_note_en)}</td>
      </tr>`;
    })
    .join("");

  const alertRows = alerts
    .map(
      (a) => `
      <tr>
        <td class="mono"><strong>${escapeHtml(localizeDigits(a.id, lang))}</strong><br/>${escapeHtml(a.tier)}</td>
        <td><strong>${escapeHtml(isNe ? a.title_ne : a.title_en)}</strong><br/><span class="muted">${escapeHtml(a.law_citation)}</span></td>
        <td>${escapeHtml(a.member_name)}</td>
        <td class="num debit">${escapeHtml(formatNPR(a.amount_paisa, lang))}</td>
        <td class="center"><strong>${escapeHtml(localizeDigits(a.fraud_probability.toFixed(1), lang))}%</strong></td>
        <td>${a.verdict_label ? `<strong>${escapeHtml(a.verdict_label)}</strong><br/><span class="muted">${escapeHtml(a.verdict_note)}</span>` : escapeHtml(isNe ? "बाँकी (Open)" : "Open")}</td>
      </tr>`
    )
    .join("");

  win.document.write(`<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(isNe ? `सहकारी लेखापरीक्षण प्रतिवेदन — ${coop.name_ne}` : `Full Cooperative Audit Report — ${coop.name_en}`)}</title>
  <style>
    body { font-family: Arial, "Noto Sans Devanagari", sans-serif; color: #0C2641; margin: 20px; font-size: 13px; line-height: 1.4; }
    .banner { background: linear-gradient(90deg, #0C2641, #1F3D61, #0C2641); color: #fff; border-bottom: 4px solid #C09840; border-radius: 10px; padding: 16px 20px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
    h1 { margin: 0; font-size: 20px; }
    h2 { font-size: 15px; margin: 18px 0 8px; padding-bottom: 4px; border-bottom: 2px solid #C09840; color: #0C2641; }
    .sub { margin: 4px 0 0; font-size: 12px; color: #F5E6C4; }
    .print-btn { background: #C09840; color: #0C2641; border: 2px solid #fff; padding: 8px 16px; font-weight: bold; border-radius: 8px; cursor: pointer; }
    .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 14px; }
    .kpi { border: 1.5px solid #1F3D61; border-radius: 8px; padding: 10px; background: #F8FAFC; }
    .kpi-label { font-size: 11px; font-weight: bold; color: #1F3D61; }
    .kpi-val { font-size: 16px; font-weight: bold; margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 12px; page-break-inside: auto; }
    tr { page-break-inside: avoid; }
    th, td { border: 1px solid #1F3D61; padding: 7px 8px; text-align: left; vertical-align: top; }
    th { background: #0C2641; color: #fff; font-size: 11px; }
    tr:nth-child(even) { background: #F8FAFC; }
    .num { text-align: right; white-space: nowrap; font-weight: bold; }
    .center { text-align: center; }
    .credit { color: #14532D; }
    .debit { color: #991B1B; }
    .risk-low { background: #ECFDF5; color: #14532D; }
    .risk-med { background: #FDF8EC; color: #0C2641; }
    .risk-high { background: #FEF2F2; color: #991B1B; }
    .mono { font-family: monospace; font-size: 11px; }
    .muted { font-size: 10.5px; color: #475569; }
    .sigs { display: grid; grid-template-columns: 1fr 1fr; gap: 36px; margin-top: 32px; page-break-inside: avoid; }
    .sig-line { border-top: 1.5px solid #0C2641; padding-top: 6px; font-size: 12px; font-weight: bold; }
    .note { margin-top: 14px; font-size: 11px; color: #475569; background: #FDF8EC; border: 1px solid #C09840; padding: 8px 10px; border-radius: 6px; }
    @media print { .no-print { display: none; } body { margin: 8px; } }
  </style>
</head>
<body>
  <div class="banner">
    <div>
      <h1>${escapeHtml(isNe ? coop.name_ne : coop.name_en)}</h1>
      <p class="sub">${escapeHtml(isNe ? coop.address_ne : coop.address_en)} • ${escapeHtml(isNe ? `दर्ता नं.: ${localizeDigits(coop.reg_no, lang)}` : `Reg: ${coop.reg_no}`)} • ${escapeHtml(nowStr)}</p>
    </div>
    <button class="print-btn no-print" onclick="window.print()">${isNe ? "प्रिन्ट / PDF सेभ" : "Print / Save PDF"}</button>
  </div>

  <div class="kpis">
    <div class="kpi">
      <div class="kpi-label">${isNe ? "कुल बचत कोष" : "Total Deposits"}</div>
      <div class="kpi-val credit">${escapeHtml(formatNPR(stats.depositsPaisa, lang))}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">${isNe ? "तरलता अनुपात (≥ १५%)" : "Liquidity Ratio (≥ 15%)"}</div>
      <div class="kpi-val ${stats.liquidityPct >= 15 ? "credit" : "debit"}">${escapeHtml(localizeDigits(stats.liquidityPct, lang))}%</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">${isNe ? "सहकारी जोखिम सङ्केत" : "Audit Risk Signal"}</div>
      <div class="kpi-val ${coopScore.tier === "LOW" ? "credit" : "debit"}">${escapeHtml(localizeDigits(coopScore.coop_fraud_probability.toFixed(1), lang))}% (${escapeHtml(riskTierLabel(coopScore.tier, lang))})</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">${isNe ? "ह्यास-चेन स्थिति" : "Ledger Integrity"}</div>
      <div class="kpi-val ${tamperActive ? "debit" : "credit"}">${tamperActive ? (isNe ? "⚠ छेडछाड!" : "⚠ TAMPERED") : (isNe ? "✓ सुरक्षित" : "✓ INTACT")}</div>
    </div>
  </div>

  <h2>${isNe ? `१. सबै सदस्यहरूको लेखापरीक्षण सूची (${localizeDigits(members.length, lang)} जना)` : `1. Full Member Audit Directory (${members.length} Accounts)`}</h2>
  <table>
    <thead>
      <tr>
        <th>${isNe ? "सदस्य नं." : "ID"}</th>
        <th>${isNe ? "नाम / भूमिका" : "Name / Role"}</th>
        <th class="num">${isNe ? "बचत" : "Savings"}</th>
        <th class="num">${isNe ? "ऋण" : "Debt"}</th>
        <th class="center">${isNe ? "कारोबार" : "Tx"}</th>
        <th class="center">${isNe ? "सम्बन्ध" : "Links"}</th>
        <th class="center">${isNe ? "जोखिम %" : "Risk %"}</th>
      </tr>
    </thead>
    <tbody>${memberRows}</tbody>
  </table>

  <h2>${isNe ? `२. पूर्ण कारोबार लेखापरीक्षण लग (${localizeDigits(txs.length, lang)} प्रविष्टि)` : `2. Full Transaction Audit Log (${txs.length} Entries)`}</h2>
  <table>
    <thead>
      <tr>
        <th>${isNe ? "रसिद नं. / समय" : "Tx ID / Time"}</th>
        <th>${isNe ? "सदस्य / विवरण" : "Member / Purpose"}</th>
        <th>${isNe ? "माध्यम / भौचर" : "Channel / Ref"}</th>
        <th class="num">${isNe ? "रकम" : "Amount"}</th>
        <th class="center">${isNe ? "जोखिम % / कारण" : "Risk % / Note"}</th>
      </tr>
    </thead>
    <tbody>${txRows}</tbody>
  </table>

  <h2>${isNe ? "३. लेखा अलर्ट तथा सिल गरिएका निर्णयहरू" : "3. Flagged Audit Cases & Verdicts"}</h2>
  <table>
    <thead>
      <tr>
        <th>${isNe ? "अलर्ट नं." : "Case ID"}</th>
        <th>${isNe ? "विषय / कानुन" : "Issue / Citation"}</th>
        <th>${isNe ? "सदस्य" : "Entity"}</th>
        <th class="num">${isNe ? "रकम" : "Amount"}</th>
        <th class="center">${isNe ? "जोखिम %" : "Risk %"}</th>
        <th>${isNe ? "निर्णय" : "Verdict"}</th>
      </tr>
    </thead>
    <tbody>${alertRows}</tbody>
  </table>

  <div class="note">
    <strong>${isNe ? "नोट:" : "Method Note:"}</strong>
    ${isNe
      ? "जोखिम प्रतिशत Isolation Forest + Collusion Graph + सहकारी ऐन २०७४ नियमको आधारमा लेखापरीक्षण प्राथमिकता छुट्याउन देखाइएको हो; यो कानुनी प्रमाण होइन।"
      : "Anomaly risk percentages combine Isolation Forest, Collusion Graph connection checks, and Cooperatives Act 2017 rules to prioritize audit reviews. They are screening signals, not legal proof of wrongdoing."}
  </div>

  <div class="sigs">
    <div class="sig-line">${isNe ? "लेखा सुपरीवेक्षण समिति (ASC Auditor) दस्तखत र मिति" : "ASC Auditor Signature & Date"}</div>
    <div class="sig-line">${isNe ? "सञ्चालक समिति अध्यक्ष / प्रबन्धक दस्तखत र छाप" : "Board Chair / Manager Signature & Stamp"}</div>
  </div>
</body>
</html>`);
  win.document.close();
}

/**
 * Opens a Print / Save-PDF Individual Member Audit Sheet.
 */
export function openPrintableMemberAuditReport(
  coop: VerifiedCoop,
  member: MemberRecord,
  score: MemberFraudAssessment,
  memberTxs: LiveTransaction[],
  txScores: Map<string, TxFraudAssessment>,
  lang: StatementLang
) {
  const win = window.open("", "_blank", "width=900,height=720");
  if (!win) return;

  const isNe = lang === "ne";
  const txRows =
    memberTxs.length === 0
      ? `<tr><td colspan="5" class="center">${escapeHtml(isNe ? "कुनै कारोबार अभिलेख छैन।" : "No transactions recorded yet.")}</td></tr>`
      : memberTxs
          .map((tx) => {
            const sc = txScores.get(tx.id);
            const isIn =
              tx.transaction_type === "DEPOSIT" ||
              tx.transaction_type === "LOAN_REPAYMENT";
            return `
            <tr>
              <td class="mono">${escapeHtml(localizeDigits(tx.id, lang))}<br/><span class="muted">${escapeHtml(localizeDigits(tx.timestamp, lang))}</span></td>
              <td>${escapeHtml(tx.purpose)}</td>
              <td>${escapeHtml(tx.payment_channel)} / <span class="mono">${escapeHtml(localizeDigits(tx.reference_no, lang))}</span></td>
              <td class="num ${isIn ? "credit" : "debit"}">${isIn ? "+" : "-"} ${escapeHtml(formatNPR(tx.amount_paisa, lang))}</td>
              <td class="center ${riskColorClass(sc?.tier ?? "LOW")}"><strong>${escapeHtml(localizeDigits((sc?.fraud_probability ?? 0).toFixed(1), lang))}%</strong><br/>${escapeHtml(isNe ? sc?.simple_note_ne : sc?.simple_note_en)}</td>
            </tr>`;
          })
          .join("");

  win.document.write(`<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(member.member_id)} — ${escapeHtml(isNe ? member.name_ne : member.name_en)}</title>
  <style>
    body { font-family: Arial, "Noto Sans Devanagari", sans-serif; color: #0C2641; margin: 22px; font-size: 14px; line-height: 1.45; }
    .banner { background: linear-gradient(90deg, #0C2641, #1F3D61); color: #fff; border-bottom: 4px solid #C09840; border-radius: 10px; padding: 14px 18px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
    .print-btn { background: #C09840; color: #0C2641; border: 2px solid #fff; padding: 8px 14px; font-weight: bold; border-radius: 8px; cursor: pointer; }
    .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; border: 1.5px solid #1F3D61; border-radius: 8px; padding: 12px; background: #F8FAFC; margin-bottom: 16px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { border: 1px solid #1F3D61; padding: 8px; text-align: left; }
    th { background: #0C2641; color: #fff; }
    .num { text-align: right; font-weight: bold; white-space: nowrap; }
    .center { text-align: center; }
    .credit { color: #14532D; }
    .debit { color: #991B1B; }
    .risk-low { background: #ECFDF5; color: #14532D; }
    .risk-med { background: #FDF8EC; color: #0C2641; }
    .risk-high { background: #FEF2F2; color: #991B1B; }
    .mono { font-family: monospace; font-size: 12px; }
    .muted { color: #475569; font-size: 11px; }
    @media print { .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="banner">
    <div>
      <h1 style="margin:0;font-size:19px;">${escapeHtml(isNe ? coop.name_ne : coop.name_en)}</h1>
      <p style="margin:4px 0 0;font-size:12px;color:#F5E6C4;">${isNe ? "व्यक्तिगत सदस्य लेखापरीक्षण विवरण" : "Individual Member Audit Dossier"}</p>
    </div>
    <button class="print-btn no-print" onclick="window.print()">${isNe ? "प्रिन्ट / PDF" : "Print / PDF"}</button>
  </div>
  <div class="meta">
    <div><strong>${isNe ? "सदस्य:" : "Member:"}</strong> ${escapeHtml(isNe ? member.name_ne : member.name_en)} (${escapeHtml(localizeDigits(member.member_id, lang))})</div>
    <div><strong>${isNe ? "फोन:" : "Phone:"}</strong> ${escapeHtml(localizeDigits(member.phone, lang))}</div>
    <div><strong>${isNe ? "हालको बचत:" : "Live Savings:"}</strong> <span class="credit">+ ${escapeHtml(formatNPR(score.live_savings_paisa, lang))}</span></div>
    <div><strong>${isNe ? "हालको ऋण:" : "Live Debt:"}</strong> <span class="debit">${escapeHtml(formatNPR(score.live_debt_paisa, lang))}</span></div>
    <div><strong>${isNe ? "जडान भएका खाता:" : "Linked Accounts:"}</strong> ${escapeHtml(localizeDigits(score.collusion_degree, lang))} (${escapeHtml(score.collusion_links.join(", ") || "—")})</div>
    <div><strong>${isNe ? "जोखिम सङ्केत:" : "Anomaly Risk:"}</strong> ${escapeHtml(localizeDigits(score.fraud_probability.toFixed(1), lang))}% — ${escapeHtml(riskTierLabel(score.tier, lang))}</div>
  </div>
  <table>
    <thead>
      <tr>
        <th>${isNe ? "रसिद / समय" : "Tx ID / Time"}</th>
        <th>${isNe ? "प्रयोजन" : "Purpose"}</th>
        <th>${isNe ? "माध्यम / भौचर" : "Channel / Ref"}</th>
        <th class="num">${isNe ? "रकम" : "Amount"}</th>
        <th class="center">${isNe ? "जोखिम % / नोट" : "Risk % / Note"}</th>
      </tr>
    </thead>
    <tbody>${txRows}</tbody>
  </table>
</body>
</html>`);
  win.document.close();
}
