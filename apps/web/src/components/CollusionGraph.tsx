"use client";

import { useEffect, useState } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  MarkerType,
  useNodesState,
  useEdgesState,
  type Node,
  type Edge,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  AlertTriangle,
  CheckCircle2,
  Network,
  ShieldAlert,
  UserCheck,
  UserX,
  Link2,
} from "lucide-react";
import { formatNPR, localizeDigits } from "@/lib/api";
import { FINANCE_THEME } from "@/lib/coops";
import { useLanguage } from "@/lib/i18n";

export interface CollusionNodeMeta {
  id: string;
  name_en: string;
  name_ne: string;
  role_en: string;
  role_ne: string;
  risk: "CRITICAL" | "WARNING" | "CLEAN";
  exposure_paisa: number;
  fraud_probability: number;
  flags_en: string[];
  flags_ne: string[];
}

export interface CollusionGraphPayload {
  nodes?: Node[];
  edges?: Edge[];
}

const NODE_META: Record<string, CollusionNodeMeta> = {
  M0002: {
    id: "M0002",
    name_en: "Narayan Shrestha",
    name_ne: "नारायण श्रेष्ठ",
    role_en: "Board Director (Insider Hub)",
    role_ne: "सञ्चालक समिति (मुख्य केन्द्र)",
    risk: "CRITICAL",
    exposure_paisa: 145000000, // NPR 14,50,000.00
    fraud_probability: 91.2,
    flags_en: [
      "Prohibited insider guarantor on 3 linked loans (Cooperatives Act Sec. 46)",
      "Shared beneficiary bank account with M0088 & M0091",
      "Linked to NPR 3,20,000 off-ledger bank sweep (Ref: NABIL-9930)",
    ],
    flags_ne: [
      "३ वटा सम्बन्धित कर्जामा गैरकानुनी सञ्चालक जमानत (सहकारी ऐन दफा ४६)",
      "M0088 र M0091 सँग एउटै बैंक खाता विवरण मेल खाएको",
      "रु. ३,२०,००० अभिलेख बाहिरको बैंक चुहावटसँग जोडिएको (Ref: NABIL-9930)",
    ],
  },
  M0088: {
    id: "M0088",
    name_en: "Prakash Karki",
    name_ne: "प्रकाश कार्की",
    role_en: "Related Borrower (Ring Member)",
    role_ne: "सम्बन्धित ऋणी (सञ्जाल सदस्य)",
    risk: "CRITICAL",
    exposure_paisa: 75000000,
    fraud_probability: 84.5,
    flags_en: [
      "Requested loan exceeding 15% single-obligor cap (Sec. 125)",
      "Same residential address & phone prefix as Director M0002",
    ],
    flags_ne: [
      "प्राथमिक पूँजीको १५% सीमाभन्दा बढी कर्जा माग (दफा १२५)",
      "सञ्चालक M0002 सँग ठेगाना र सम्पर्क विवरण मेल खाएको",
    ],
  },
  M0091: {
    id: "M0091",
    name_en: "Bikram Adhikari",
    name_ne: "बिक्रम अधिकारी",
    role_en: "Shell Borrower (Split Loan)",
    role_ne: "नक्कली ऋणी (विभाजित कर्जा)",
    risk: "CRITICAL",
    exposure_paisa: 42000000,
    fraud_probability: 78.0,
    flags_en: [
      "Account opened 4 days before NPR 4.2L loan disbursement",
      "Duplicate land collateral parcel reused from M0088",
    ],
    flags_ne: [
      "रु. ४.२ लाख कर्जा लिनुभन्दा ४ दिनअघि मात्र खाता खोलिएको",
      "M0088 को जग्गा धितो कागजात दोहोर्याएर प्रयोग गरिएको",
    ],
  },
  BANK_SWEEP: {
    id: "BANK_SWEEP",
    name_en: "Unlinked External A/C #4419",
    name_ne: "असम्बन्धित बाह्य खाता #४४१९",
    role_en: "Off-Ledger Cash Destination",
    role_ne: "अभिलेख बाहिरको नगद गन्तव्य",
    risk: "WARNING",
    exposure_paisa: 77000000,
    fraud_probability: 82.0,
    flags_en: [
      "Received 2 unrecorded Nabil Bank outflows (NABIL-9922 & NABIL-9930)",
      "Not registered as an approved cooperative vendor or borrower",
    ],
    flags_ne: [
      "अभिलेख नभएका २ नबिल बैंक भुक्तानी प्राप्त गरेको (NABIL-9922 र NABIL-9930)",
      "सहकारीको स्वीकृत ऋणी वा साझेदार सूचीमा दर्ता नभएको",
    ],
  },
  M0014: {
    id: "M0014",
    name_en: "Sita Tamang",
    name_ne: "सीता तामाङ",
    role_en: "Verified Clean Depositor (Control)",
    role_ne: "प्रमाणित स्वच्छ बचतकर्ता (तुलना)",
    risk: "CLEAN",
    exposure_paisa: 10000000,
    fraud_probability: 8.5,
    flags_en: [
      "Zero insider ties; independent verified peer guarantor (M0021)",
      "Normal monthly savings velocity (Z-score 0.4σ)",
    ],
    flags_ne: [
      "सञ्चालकसँग कुनै सम्बन्ध नभएको; स्वतन्त्र सहकर्मी जमानत (M0021)",
      "सामान्य मासिक बचत गतिविधि (Z-score 0.4σ)",
    ],
  },
  M0021: {
    id: "M0021",
    name_en: "Kamala Rai",
    name_ne: "कमला राई",
    role_en: "Verified Peer Guarantor",
    role_ne: "प्रमाणित सहकर्मी जमानतकर्ता",
    risk: "CLEAN",
    exposure_paisa: 18000000,
    fraud_probability: 6.0,
    flags_en: [
      "5-year clean repayment & regular savings record",
      "Compliant independent peer guarantee",
    ],
    flags_ne: [
      "५ वर्षको स्वच्छ बचत तथा समयमै किस्ता भुक्तानी इतिहास",
      "सहकारी ऐन अनुसार पूर्ण रूपमा मान्य सहकर्मी जमानत",
    ],
  },
};

function buildInitialNodes(lang: "ne" | "en"): Node[] {
  const mkLabel = (id: string, badge: string) => {
    const m = NODE_META[id];
    return `${badge} ${id}\n${lang === "ne" ? m.name_ne : m.name_en}\n(${
      lang === "ne" ? m.role_ne : m.role_en
    })`;
  };

  return [
    {
      id: "M0002",
      position: { x: 260, y: 20 },
      data: { label: mkLabel("M0002", "⚠") },
      style: {
        background: "#FEF2F2",
        color: "#111111",
        border: "3px solid #991B1B",
        borderRadius: "16px",
        fontWeight: 800,
        fontSize: "12px",
        padding: "10px",
        width: 220,
        whiteSpace: "pre-line",
        textAlign: "center",
      },
    },
    {
      id: "M0088",
      position: { x: 30, y: 185 },
      data: { label: mkLabel("M0088", "⚠") },
      style: {
        background: "#FEF2F2",
        color: "#111111",
        border: "2px solid #B91C1C",
        borderRadius: "16px",
        fontWeight: 700,
        fontSize: "12px",
        padding: "10px",
        width: 205,
        whiteSpace: "pre-line",
        textAlign: "center",
      },
    },
    {
      id: "M0091",
      position: { x: 270, y: 215 },
      data: { label: mkLabel("M0091", "⚠") },
      style: {
        background: "#FEF2F2",
        color: "#111111",
        border: "2px solid #B91C1C",
        borderRadius: "16px",
        fontWeight: 700,
        fontSize: "12px",
        padding: "10px",
        width: 205,
        whiteSpace: "pre-line",
        textAlign: "center",
      },
    },
    {
      id: "BANK_SWEEP",
      position: { x: 515, y: 185 },
      data: { label: mkLabel("BANK_SWEEP", "▲") },
      style: {
        background: "#FFFBEB",
        color: "#111111",
        border: "3px dashed #B45309",
        borderRadius: "16px",
        fontWeight: 800,
        fontSize: "12px",
        padding: "10px",
        width: 215,
        whiteSpace: "pre-line",
        textAlign: "center",
      },
    },
    {
      id: "M0014",
      position: { x: 90, y: 365 },
      data: { label: mkLabel("M0014", "✓") },
      style: {
        background: "#ECFDF5",
        color: "#111111",
        border: "2px solid #15803D",
        borderRadius: "16px",
        fontWeight: 700,
        fontSize: "12px",
        padding: "10px",
        width: 215,
        whiteSpace: "pre-line",
        textAlign: "center",
      },
    },
    {
      id: "M0021",
      position: { x: 430, y: 365 },
      data: { label: mkLabel("M0021", "✓") },
      style: {
        background: "#ECFDF5",
        color: "#111111",
        border: "2px solid #15803D",
        borderRadius: "16px",
        fontWeight: 700,
        fontSize: "12px",
        padding: "10px",
        width: 215,
        whiteSpace: "pre-line",
        textAlign: "center",
      },
    },
  ];
}

function buildInitialEdges(lang: "ne" | "en"): Edge[] {
  return [
    {
      id: "e-dir-m88",
      source: "M0002",
      target: "M0088",
      animated: true,
      label:
        lang === "ne"
          ? "⚠ गैरकानुनी जमानत (रु. ७.५ लाख)"
          : "⚠ Insider Guarantee (NPR 7.5L)",
      style: { stroke: "#991B1B", strokeWidth: 3 },
      labelStyle: { fill: "#991B1B", fontWeight: 800, fontSize: 11 },
      markerEnd: { type: MarkerType.ArrowClosed, color: "#991B1B" },
    },
    {
      id: "e-dir-m91",
      source: "M0002",
      target: "M0091",
      animated: true,
      label:
        lang === "ne"
          ? "⚠ विभाजित कर्जा (रु. ४.२ लाख)"
          : "⚠ Split Loan (NPR 4.2L)",
      style: { stroke: "#991B1B", strokeWidth: 3 },
      labelStyle: { fill: "#991B1B", fontWeight: 800, fontSize: 11 },
      markerEnd: { type: MarkerType.ArrowClosed, color: "#991B1B" },
    },
    {
      id: "e-m88-m91",
      source: "M0088",
      target: "M0091",
      label:
        lang === "ne" ? "⚠ एउटै जग्गा धितो" : "⚠ Reused Collateral",
      style: { stroke: "#B91C1C", strokeWidth: 2, strokeDasharray: "6 4" },
      labelStyle: { fill: "#991B1B", fontWeight: 700, fontSize: 10 },
      markerEnd: { type: MarkerType.ArrowClosed, color: "#B91C1C" },
    },
    {
      id: "e-dir-bank",
      source: "M0002",
      target: "BANK_SWEEP",
      animated: true,
      label:
        lang === "ne"
          ? "▲ बैंक चुहावट (रु. ७.७ लाख)"
          : "▲ Off-Ledger Sweep (NPR 7.7L)",
      style: { stroke: "#B45309", strokeWidth: 3 },
      labelStyle: { fill: "#78350F", fontWeight: 800, fontSize: 11 },
      markerEnd: { type: MarkerType.ArrowClosed, color: "#B45309" },
    },
    {
      id: "e-clean-peer",
      source: "M0021",
      target: "M0014",
      label:
        lang === "ne"
          ? "✓ प्रमाणित सहकर्मी जमानत"
          : "✓ Clean Peer Guarantee",
      style: { stroke: "#15803D", strokeWidth: 2.5 },
      labelStyle: { fill: "#14532D", fontWeight: 800, fontSize: 11 },
      markerEnd: { type: MarkerType.ArrowClosed, color: "#15803D" },
    },
  ];
}

export default function CollusionGraph({
  externalGraph,
}: {
  externalGraph?: CollusionGraphPayload | null;
}) {
  const { lang, t } = useLanguage();
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(
    buildInitialNodes(lang)
  );
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(
    buildInitialEdges(lang)
  );
  const [selectedId, setSelectedId] = useState<string>("M0002");

  useEffect(() => {
    if (
      externalGraph &&
      Array.isArray(externalGraph.nodes) &&
      externalGraph.nodes.length > 0 &&
      Array.isArray(externalGraph.edges)
    ) {
      setNodes(externalGraph.nodes);
      setEdges(externalGraph.edges);
    } else {
      setNodes(buildInitialNodes(lang));
      setEdges(buildInitialEdges(lang));
    }
  }, [lang, externalGraph, setNodes, setEdges]);

  const selectedMeta = NODE_META[selectedId] || NODE_META.M0002;

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      {/* INTERACTIVE REACT FLOW CANVAS */}
      <div className="overflow-hidden rounded-3xl border-2 border-neutral-300 bg-white shadow-xs lg:col-span-8">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-neutral-200 bg-[#FAFAF8] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Network className="h-5 w-5 text-[#991B1B]" />
            <h2 className="text-base font-extrabold text-[#111111]">
              {t(
                "मिलेमतो तथा स्वार्थ द्वन्द्व सञ्जाल ग्राफ (React Flow)",
                "Insider Collusion & Related-Party Graph (Interactive)"
              )}
            </h2>
          </div>

          {/* Color-Blind Safe Legend (Symbols + Borders + Labels) */}
          <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold">
            <span className="rounded-full border-2 border-[#991B1B] bg-[#FEF2F2] px-2.5 py-0.5 text-[#991B1B]">
              ⚠ {t("मिलेमतो जोखिम", "Collusion Ring")}
            </span>
            <span className="rounded-full border-2 border-dashed border-[#B45309] bg-[#FFFBEB] px-2.5 py-0.5 text-[#78350F]">
              ▲ {t("बाह्य चुहावट", "Off-Ledger A/C")}
            </span>
            <span className="rounded-full border-2 border-[#15803D] bg-[#ECFDF5] px-2.5 py-0.5 text-[#14532D]">
              ✓ {t("स्वच्छ सदस्य", "Clean Peer")}
            </span>
          </div>
        </div>

        <div className="h-[470px] w-full bg-[#FCFBF8]">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeClick={(_, node) => setSelectedId(node.id)}
            fitView
            attributionPosition="bottom-left"
          >
            <Background color="#D6D3CD" gap={20} />
            <Controls />
            <MiniMap
              nodeStrokeWidth={3}
              nodeColor={(n) => {
                const m = NODE_META[n.id];
                if (m?.risk === "CRITICAL") return "#B91C1C";
                if (m?.risk === "WARNING") return "#B45309";
                return "#15803D";
              }}
            />
          </ReactFlow>
        </div>

        <div className="border-t-2 border-neutral-200 bg-[#FAFAF8] px-5 py-2.5 text-xs font-bold text-neutral-700">
          {t(
            "सुझाव: कुनै पनि सदस्यको विस्तृत फोरेन्सिक विवरण हेर्न ग्राफको बक्समा थिच्नुहोस् (ड्र्याग र जुम गर्न मिल्छ)।",
            "Tip: Click any node in the graph to inspect forensic flags (drag nodes or zoom freely)."
          )}
        </div>
      </div>

      {/* CLICKED ENTITY FORENSIC INSPECTOR */}
      <div className="flex flex-col justify-between rounded-3xl border-2 border-neutral-300 bg-white p-6 shadow-xs lg:col-span-4">
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-2 border-b-2 border-neutral-200 pb-4">
            <div>
              <p className="font-mono text-xs font-extrabold text-neutral-700">
                {t("छानिएको निकाय:", "INSPECTED ENTITY:")} {selectedMeta.id}
              </p>
              <h3 className="mt-1 text-lg font-extrabold text-[#111111]">
                {lang === "ne" ? selectedMeta.name_ne : selectedMeta.name_en}
              </h3>
              <p className="text-xs font-bold text-neutral-700">
                {lang === "ne" ? selectedMeta.role_ne : selectedMeta.role_en}
              </p>
            </div>

            <span
              className={`inline-flex items-center gap-1 rounded-full border-2 px-2.5 py-1 text-xs font-extrabold ${
                selectedMeta.risk === "CRITICAL"
                  ? `${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder} ${FINANCE_THEME.debtText}`
                  : selectedMeta.risk === "WARNING"
                  ? `${FINANCE_THEME.warningBg} ${FINANCE_THEME.warningBorder} ${FINANCE_THEME.warningText}` : `${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder} ${FINANCE_THEME.incomeText}`
              }`}
            >
              {selectedMeta.risk === "CRITICAL" ? (
                <UserX className="h-3.5 w-3.5" />
              ) : selectedMeta.risk === "WARNING" ? (
                <AlertTriangle className="h-3.5 w-3.5" />
              ) : (
                <UserCheck className="h-3.5 w-3.5" />
              )}
              {selectedMeta.risk}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-2xl border-2 border-neutral-200 bg-[#FAFAF8] p-3">
              <p className="text-[11px] font-bold text-neutral-700">
                {t("सम्बन्धित जोखिम रकम", "Linked Exposure")}
              </p>
              <p
                className={`mt-1 text-sm font-extrabold ${
                  selectedMeta.risk === "CLEAN"
                    ? "text-[#14532D]"
                    : "text-[#991B1B]"
                }`}
              >
                {formatNPR(selectedMeta.exposure_paisa, lang)}
              </p>
            </div>

                       <div className="rounded-2xl border-2 border-neutral-200 bg-[#FAFAF8] p-3">
              <p className="text-[11px] font-bold text-neutral-700">
                {t("जोखिम सम्भावना (IF + Graph)", "Risk Probability (IF + Graph)")}
              </p>
              <p
                className={`mt-1 text-sm font-extrabold ${
                  selectedMeta.fraud_probability >= 55
                    ? "text-[#991B1B]"
                    : "text-[#14532D]"
                }`}
              >
                {selectedMeta.fraud_probability >= 55 ? "⚠ " : "✓ "}
                {localizeDigits(selectedMeta.fraud_probability.toFixed(1), lang)}%
              </p>
            </div>
          </div>

          <div>
            <p className="mb-2 flex items-center gap-1.5 text-xs font-extrabold tracking-wide text-[#111111] uppercase">
              <Link2 className="h-4 w-4" />
              {t("लेखा फोरेन्सिक संकेतहरू", "Forensic Graph Signals")}
            </p>
            <ul className="space-y-2">
              {(lang === "ne"
                ? selectedMeta.flags_ne
                : selectedMeta.flags_en
              ).map((flag, i) => (
                <li
                  key={i}
                  className={`flex items-start gap-2 rounded-xl border-2 p-3 text-xs font-bold ${
                    selectedMeta.risk === "CLEAN"
                      ? `${FINANCE_THEME.incomeBg} ${FINANCE_THEME.incomeBorder} text-[#14532D]`
                      : selectedMeta.risk === "WARNING"
                      ? `${FINANCE_THEME.warningBg} ${FINANCE_THEME.warningBorder} text-[#78350F]`
                      : `${FINANCE_THEME.debtBg} ${FINANCE_THEME.debtBorder} text-[#991B1B]`
                  }`}
                >
                  {selectedMeta.risk === "CLEAN" ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                  ) : (
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  )}
                  <span>{flag}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* Quick Node Jump Buttons (Keyboard & Elderly Friendly) */}
        <div className="mt-5 border-t-2 border-neutral-200 pt-4">
          <p className="mb-2 text-[11px] font-extrabold text-neutral-700 uppercase">
            {t("छिटो निकाय छान्नुहोस्:", "Quick Entity Focus:")}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {Object.values(NODE_META).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedId(item.id)}
                className={`rounded-lg border-2 px-2.5 py-1 font-mono text-xs font-extrabold transition ${
                  selectedId === item.id
                    ? "border-[#111111] bg-[#111111] text-white"
                    : "border-neutral-300 bg-[#FAFAF8] text-[#111111] hover:border-[#111111]"
                }`}
              >
                {item.id}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
