import type { LiveTransaction, MemberRecord } from "@/lib/liveStore";
import { computeMemberLiveBalances } from "@/lib/liveStore";

export type RiskTier = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export interface FraudFactor {
  code: string;
  label_en: string;
  label_ne: string;
  weight_pts: number;
  severity: "INFO" | "WARN" | "CRITICAL";
}

export interface CollusionEdge {
  from_id: string;
  to_id: string;
  tx_id: string;
  edge_type:
    | "DIRECTOR_GUARANTEE"
    | "MUTUAL_LOOP"
    | "SELF_GUARANTEE"
    | "PEER_GUARANTEE";
  risk_label_en: string;
  risk_label_ne: string;
  risk_pts: number;
}

export interface CollusionGraphSignals {
  edges: CollusionEdge[];
  memberDegree: Map<string, number>;
  memberRiskPts: Map<string, number>;
  memberLinkedIds: Map<string, string[]>;
  memberEdgeReasons: Map<string, FraudFactor[]>;
  txRiskPts: Map<string, number>;
  txLinkCount: Map<string, number>;
  txReasons: Map<string, FraudFactor[]>;
  clusterCount: number;
}

export interface TxFraudAssessment {
  tx_id: string;
  isolation_score: number; // raw s(x, n) in (0, 1)
  collusion_links: number; // connected graph links on this tx
  collusion_risk_pts: number;
  fraud_probability: number; // screening signal 1–99 (%)
  tier: RiskTier;
  factors: FraudFactor[];
  simple_note_en: string;
  simple_note_ne: string;
  model_source: "IF_COLLUSION_LOCAL" | "IF_COLLUSION_BACKEND";
}

export interface MemberFraudAssessment {
  member_id: string;
  isolation_score: number;
  collusion_degree: number;
  collusion_links: string[];
  fraud_probability: number; // screening signal 1–99 (%)
  tier: RiskTier;
  tx_count: number;
  max_tx_paisa: number;
  total_inflow_paisa: number;
  total_outflow_paisa: number;
  live_savings_paisa: number;
  live_debt_paisa: number;
  cash_tx_ratio: number;
  max_tx_fraud_prob: number;
  factors: FraudFactor[];
  simple_status_en: string;
  simple_status_ne: string;
  model_source: "IF_COLLUSION_LOCAL" | "IF_COLLUSION_BACKEND";
}

export interface BenfordDigitStat {
  digit: number;
  expected_pct: number;
  observed_pct: number;
  observed_count: number;
  deviation_pct: number;
}

export interface CoopFraudAssessment {
  coop_fraud_probability: number; // screening signal 1–99 (%)
  avg_isolation_score: number;
  tier: RiskTier;
  high_risk_member_count: number;
  high_risk_tx_count: number;
  collusion_edge_count: number;
  collusion_cluster_count: number;
  benford_active: boolean;
  benford_mad_pct: number;
  benford_stats: BenfordDigitStat[];
  factors: FraudFactor[];
  model_meta: {
    trees: number;
    subsample_size: number;
    features_tx: number;
    features_member: number;
    engine_label: string;
  };
}

// ---------------------------------------------------------------------------
// Seeded PRNG (Mulberry32) for repeatable scores across renders
// ---------------------------------------------------------------------------
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Isolation Forest Core (Liu, Ting & Zhou 2008)
// ---------------------------------------------------------------------------
const EULER_GAMMA = 0.5772156649;

function averageBstPathLength(n: number): number {
  if (n <= 1) return 0;
  if (n === 2) return 1;
  return 2 * (Math.log(n - 1) + EULER_GAMMA) - (2 * (n - 1)) / n;
}

interface IsolationNode {
  leaf: boolean;
  size: number;
  featureIndex?: number;
  splitValue?: number;
  left?: IsolationNode;
  right?: IsolationNode;
}

function buildIsolationTree(
  points: number[][],
  depth: number,
  maxDepth: number,
  rng: () => number
): IsolationNode {
  if (depth >= maxDepth || points.length <= 1) {
    return { leaf: true, size: points.length };
  }

  const dims = points[0].length;
  let featureIndex = Math.floor(rng() * dims);
  let minVal = Infinity;
  let maxVal = -Infinity;

  for (let attempt = 0; attempt < 4; attempt++) {
    const candidate = Math.floor(rng() * dims);
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of points) {
      if (p[candidate] < lo) lo = p[candidate];
      if (p[candidate] > hi) hi = p[candidate];
    }
    if (hi > lo) {
      featureIndex = candidate;
      minVal = lo;
      maxVal = hi;
      break;
    }
  }

  if (!(maxVal > minVal)) {
    return { leaf: true, size: points.length };
  }

  const splitValue = minVal + rng() * (maxVal - minVal);
  const leftPts: number[][] = [];
  const rightPts: number[][] = [];

  for (const p of points) {
    if (p[featureIndex] < splitValue) leftPts.push(p);
    else rightPts.push(p);
  }

  if (leftPts.length === 0 || rightPts.length === 0) {
    return { leaf: true, size: points.length };
  }

  return {
    leaf: false,
    size: points.length,
    featureIndex,
    splitValue,
    left: buildIsolationTree(leftPts, depth + 1, maxDepth, rng),
    right: buildIsolationTree(rightPts, depth + 1, maxDepth, rng),
  };
}

function pathLength(
  point: number[],
  node: IsolationNode,
  currentDepth: number
): number {
  if (
    node.leaf ||
    node.featureIndex === undefined ||
    node.splitValue === undefined
  ) {
    return currentDepth + averageBstPathLength(node.size);
  }
  const next = point[node.featureIndex] < node.splitValue ? node.left : node.right;
  if (!next) return currentDepth + averageBstPathLength(node.size);
  return pathLength(point, next, currentDepth + 1);
}

class IsolationForest {
  private trees: IsolationNode[] = [];
  private cNorm = 1;
  private subsampleSize = 1;

  constructor(
    data: number[][],
    opts: { nTrees?: number; maxSample?: number; seed?: number } = {}
  ) {
    const nTrees = opts.nTrees ?? 64;
    const rng = createRng(opts.seed ?? 20261226);
    this.subsampleSize = Math.min(data.length, opts.maxSample ?? 64);
    this.cNorm = averageBstPathLength(this.subsampleSize) || 1;
    const maxDepth = Math.max(1, Math.ceil(Math.log2(this.subsampleSize)));

    for (let t = 0; t < nTrees; t++) {
      const sample: number[][] = [];
      const indices = data.map((_, i) => i);
      for (let i = 0; i < this.subsampleSize; i++) {
        const j = i + Math.floor(rng() * (indices.length - i));
        const tmp = indices[i];
        indices[i] = indices[j];
        indices[j] = tmp;
        sample.push(data[indices[i]]);
      }
      this.trees.push(buildIsolationTree(sample, 0, maxDepth, rng));
    }
  }

  score(point: number[]): number {
    if (this.trees.length === 0) return 0.5;
    let totalPath = 0;
    for (const tree of this.trees) {
      totalPath += pathLength(point, tree, 0);
    }
    return Number(Math.pow(2, -(totalPath / this.trees.length) / this.cNorm).toFixed(4));
  }
}

// ---------------------------------------------------------------------------
// Benford's Law First-Digit Check (for Auditor view only)
// ---------------------------------------------------------------------------
function getLeadingDigit(amountPaisa: number): number | null {
  const npr = Math.abs(amountPaisa) / 100;
  if (npr <= 0) return null;
  const match = npr.toExponential(0).match(/[1-9]/);
  return match ? parseInt(match[0], 10) : null;
}

export function computeBenfordStats(txs: LiveTransaction[]): {
  stats: BenfordDigitStat[];
  madPct: number;
  active: boolean;
} {
  const counts = Array<number>(10).fill(0);
  let total = 0;
  for (const tx of txs) {
    const d = getLeadingDigit(tx.amount_paisa);
    if (d !== null) {
      counts[d] += 1;
      total += 1;
    }
  }

  let sumAbsDev = 0;
  const stats: BenfordDigitStat[] = [];
  for (let d = 1; d <= 9; d++) {
    const expectedPct = Number((Math.log10(1 + 1 / d) * 100).toFixed(2));
    const observedPct =
      total > 0 ? Number(((counts[d] / total) * 100).toFixed(2)) : 0;
    const deviationPct = Number((observedPct - expectedPct).toFixed(2));
    if (total > 0) sumAbsDev += Math.abs(deviationPct);
    stats.push({
      digit: d,
      expected_pct: expectedPct,
      observed_pct: observedPct,
      observed_count: counts[d],
      deviation_pct: deviationPct,
    });
  }

  const active = total >= 10;
  return {
    stats,
    madPct: active ? Number((sumAbsDev / 9).toFixed(2)) : 0,
    active,
  };
}

export function classifyRiskTier(probPct: number): RiskTier {
  if (probPct >= 75) return "CRITICAL";
  if (probPct >= 55) return "HIGH";
  if (probPct >= 30) return "MEDIUM";
  return "LOW";
}

function clampProb(value: number): number {
  return Math.max(1, Math.min(99, Math.round(value * 10) / 10));
}

export function riskTierLabel(tier: RiskTier, lang: "ne" | "en"): string {
  if (tier === "CRITICAL") return lang === "ne" ? "अति उच्च (तत्काल जाँच)" : "Urgent Check";
  if (tier === "HIGH") return lang === "ne" ? "उच्च जोखिम" : "High Risk";
  if (tier === "MEDIUM") return lang === "ne" ? "समीक्षा योग्य" : "Watch";
  return lang === "ne" ? "सुरक्षित" : "Low Risk";
}

// ---------------------------------------------------------------------------
// Collusion Graph Signal Extractor (Shared Guarantees, Loops, Insider Links)
// ---------------------------------------------------------------------------
export function buildCollusionSignals(
  members: MemberRecord[],
  txs: LiveTransaction[]
): CollusionGraphSignals {
  const memberMap = new Map(members.map((m) => [m.member_id.toUpperCase(), m]));
  const edges: CollusionEdge[] = [];
  const directedPairs = new Set<string>();

  for (const tx of txs) {
    if (tx.guarantor_role !== "NONE" && tx.guarantor_member_id) {
      directedPairs.add(
        `${tx.member_id.toUpperCase()}->${tx.guarantor_member_id.toUpperCase()}`
      );
    }
  }

  const memberLinksSet = new Map<string, Set<string>>();
  const memberRiskPts = new Map<string, number>();
  const memberEdgeReasons = new Map<string, FraudFactor[]>();
  const txRiskPts = new Map<string, number>();
  const txLinkCount = new Map<string, number>();
  const txReasons = new Map<string, FraudFactor[]>();

  const addLink = (a: string, b: string) => {
    if (!memberLinksSet.has(a)) memberLinksSet.set(a, new Set());
    memberLinksSet.get(a)!.add(b);
  };
  const pushMemberFactor = (id: string, f: FraudFactor) => {
    const arr = memberEdgeReasons.get(id) || [];
    if (!arr.some((x) => x.code === f.code && x.label_en === f.label_en)) {
      arr.push(f);
      memberEdgeReasons.set(id, arr);
    }
  };
  const pushTxFactor = (txId: string, f: FraudFactor) => {
    const arr = txReasons.get(txId) || [];
    arr.push(f);
    txReasons.set(txId, arr);
  };

  for (const tx of txs) {
    const borrowerId = tx.member_id.toUpperCase();
    const gId = tx.guarantor_member_id?.toUpperCase();
    if (tx.guarantor_role === "NONE" || !gId) {
      txRiskPts.set(tx.id, 0);
      txLinkCount.set(tx.id, 0);
      continue;
    }

    const gMember = memberMap.get(gId);
    const isSelf = borrowerId === gId;
    const isDirector =
      tx.guarantor_role === "BOARD_DIRECTOR" ||
      gMember?.role === "BOARD_DIRECTOR";
    const isMutual =
      !isSelf && directedPairs.has(`${gId}->${borrowerId}`);

    addLink(borrowerId, gId);
    addLink(gId, borrowerId);

    let pts = 0;
    let edgeType: CollusionEdge["edge_type"] = "PEER_GUARANTEE";
    let labelEn = `Guarantor link (${borrowerId} ↔ ${gId})`;
    let labelNe = `जमानत सम्बन्ध (${borrowerId} ↔ ${gId})`;

    if (isSelf) {
      pts = 32;
      edgeType = "SELF_GUARANTEE";
      labelEn = `Borrower listed as own guarantor (${borrowerId})`;
      labelNe = `ऋणी आफैँ जमानत बसेको (${borrowerId})`;
      const f: FraudFactor = {
        code: "COLLUSION_SELF",
        label_en: labelEn,
        label_ne: labelNe,
        weight_pts: 32,
        severity: "CRITICAL",
      };
      pushTxFactor(tx.id, f);
      pushMemberFactor(borrowerId, f);
    } else if (isDirector) {
      pts = 30;
      edgeType = "DIRECTOR_GUARANTEE";
      labelEn = `Board Director ${gId} linked to borrower ${borrowerId}`;
      labelNe = `सञ्चालक समिति (${gId}) ऋणी (${borrowerId}) सँग जोडिएको`;
      const f: FraudFactor = {
        code: "COLLUSION_DIRECTOR",
        label_en: labelEn,
        label_ne: labelNe,
        weight_pts: 30,
        severity: "CRITICAL",
      };
      pushTxFactor(tx.id, f);
      pushMemberFactor(borrowerId, f);
      pushMemberFactor(gId, f);
    } else if (isMutual) {
      pts = 22;
      edgeType = "MUTUAL_LOOP";
      labelEn = `Mutual guarantee loop between ${borrowerId} and ${gId}`;
      labelNe = `${borrowerId} र ${gId} बीच दोहोरो जमानत चक्र`;
      const f: FraudFactor = {
        code: "COLLUSION_LOOP",
        label_en: labelEn,
        label_ne: labelNe,
        weight_pts: 22,
        severity: "WARN",
      };
      pushTxFactor(tx.id, f);
      pushMemberFactor(borrowerId, f);
      pushMemberFactor(gId, f);
    } else {
      pts = 4;
      const f: FraudFactor = {
        code: "COLLUSION_PEER",
        label_en: `Standard peer guarantee link (${borrowerId} ↔ ${gId})`,
        label_ne: `सामान्य सदस्य जमानत सम्बन्ध (${borrowerId} ↔ ${gId})`,
        weight_pts: 4,
        severity: "INFO",
      };
      pushTxFactor(tx.id, f);
    }

    edges.push({
      from_id: borrowerId,
      to_id: gId,
      tx_id: tx.id,
      edge_type: edgeType,
      risk_label_en: labelEn,
      risk_label_ne: labelNe,
      risk_pts: pts,
    });

    txRiskPts.set(tx.id, (txRiskPts.get(tx.id) || 0) + pts);
    txLinkCount.set(tx.id, (txLinkCount.get(tx.id) || 0) + 1);
    memberRiskPts.set(borrowerId, Math.max(memberRiskPts.get(borrowerId) || 0, pts));
    memberRiskPts.set(gId, Math.max(memberRiskPts.get(gId) || 0, pts));
  }

  // Flag high-degree hubs (>= 3 linked accounts)
  const memberDegree = new Map<string, number>();
  for (const [id, set] of memberLinksSet.entries()) {
    const deg = set.size;
    memberDegree.set(id, deg);
    if (deg >= 3) {
      memberRiskPts.set(id, (memberRiskPts.get(id) || 0) + 14);
      pushMemberFactor(id, {
        code: "COLLUSION_HUB",
        label_en: `Connected to ${deg} loan accounts in Collusion Graph`,
        label_ne: `मिलेमतो ग्राफमा ${deg} वटा कर्जा खातासँग जोडिएको`,
        weight_pts: 14,
        severity: "WARN",
      });
    }
  }

  // Count connected components with >= 2 nodes
  const visited = new Set<string>();
  let clusterCount = 0;
  for (const nodeId of memberLinksSet.keys()) {
    if (visited.has(nodeId)) continue;
    clusterCount += 1;
    const queue = [nodeId];
    visited.add(nodeId);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const nxt of memberLinksSet.get(curr) || []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
  }

  const memberLinkedIds = new Map<string, string[]>();
  for (const [id, set] of memberLinksSet.entries()) {
    memberLinkedIds.set(id, Array.from(set));
  }

  return {
    edges,
    memberDegree,
    memberRiskPts,
    memberLinkedIds,
    memberEdgeReasons,
    txRiskPts,
    txLinkCount,
    txReasons,
    clusterCount,
  };
}

// ---------------------------------------------------------------------------
// Baseline Reference Cohorts (prevents cold-start noise with small demo sets)
// ---------------------------------------------------------------------------
function buildTxBaselineCohort(): number[][] {
  const rng = createRng(11002026);
  const rows: number[][] = [];
  for (let i = 0; i < 42; i++) {
    const normalNPR = 5000 + rng() * 45000;
    const isLoan = rng() < 0.15 ? 1 : 0;
    const isCash = rng() < 0.45 ? 1 : 0;
    rows.push([
      Math.log1p(normalNPR),
      isCash,
      isLoan,
      0, // director link
      isLoan ? 3.5 + rng() * 1.8 : 0, // interest spread
      normalNPR / 630000, // ratio to 15% capital cap
      isCash ? normalNPR / 500000 : 0, // cash limit proximity
      0, // collusion graph link count
    ]);
  }
  return rows;
}

function buildMemberBaselineCohort(): number[][] {
  const rng = createRng(22002026);
  const rows: number[][] = [];
  for (let i = 0; i < 36; i++) {
    const savingsNPR = 30000 + rng() * 240000;
    const debtNPR = rng() < 0.35 ? rng() * 90000 : 0;
    rows.push([
      Math.log1p(savingsNPR),
      Math.log1p(debtNPR),
      debtNPR / Math.max(1000, savingsNPR),
      1 + Math.floor(rng() * 5),
      Math.log1p(10000 + rng() * 35000),
      rng() * 0.6,
      0, // board director
      0, // collusion degree
      Math.log1p(5000 + rng() * 20000),
    ]);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// 1. Score Every Transaction
// ---------------------------------------------------------------------------
export function scoreTransactions(
  txs: LiveTransaction[],
  members: MemberRecord[],
  primaryCapitalPaisa: number,
  collusionSignals?: CollusionGraphSignals
): Map<string, TxFraudAssessment> {
  const signals = collusionSignals ?? buildCollusionSignals(members, txs);
  const capPaisa = Math.floor((primaryCapitalPaisa * 15) / 100);
  const baseline = buildTxBaselineCohort();

  const vectors = txs.map((tx) => {
    const amountNPR = Math.max(0, tx.amount_paisa / 100);
    const isCash = tx.payment_channel === "CASH" ? 1 : 0;
    const isLoan = tx.transaction_type === "LOAN_DISBURSEMENT" ? 1 : 0;
    const isDirector = tx.guarantor_role === "BOARD_DIRECTOR" ? 1 : 0;
    const links = signals.txLinkCount.get(tx.id) || 0;
    return [
      Math.log1p(amountNPR),
      isCash,
      isLoan,
      isDirector,
      tx.interest_spread_pct ?? 0,
      capPaisa > 0 ? tx.amount_paisa / capPaisa : 0,
      isCash ? amountNPR / 500000 : 0,
      links,
    ];
  });

  const forest = new IsolationForest([...baseline, ...vectors], {
    nTrees: 64,
    maxSample: 64,
    seed: 20261226,
  });

  const results = new Map<string, TxFraudAssessment>();

  txs.forEach((tx, idx) => {
    const isoScore = forest.score(vectors[idx]);
    const collusionPts = signals.txRiskPts.get(tx.id) || 0;
    const collusionLinks = signals.txLinkCount.get(tx.id) || 0;
    const factors: FraudFactor[] = [];

    const isoPts = Math.max(0, Math.min(44, ((isoScore - 0.35) / 0.45) * 44));
    if (isoScore >= 0.6) {
      factors.push({
        code: "IF_UNUSUAL",
        label_en: `Unusual size/pattern (Isolation Forest ${isoScore.toFixed(2)})`,
        label_ne: `असामान्य रकम/ढाँचा (Isolation Forest ${isoScore.toFixed(2)})`,
        weight_pts: Math.round(isoPts),
        severity: isoScore >= 0.7 ? "CRITICAL" : "WARN",
      });
    }

    // Add Collusion Graph reasons
    for (const f of signals.txReasons.get(tx.id) || []) {
      factors.push(f);
    }

    let rulePts = 0;

    if (tx.payment_channel === "CASH" && tx.amount_paisa > 50000000) {
      rulePts += 32;
      factors.push({
        code: "CASH_OVER_5L",
        label_en: "Cash exceeds NPR 5,00,000 legal limit",
        label_ne: "रु. ५,००,००० नगद सीमा नाघेको",
        weight_pts: 32,
        severity: "CRITICAL",
      });
    } else if (
      tx.payment_channel === "CASH" &&
      tx.amount_paisa >= 42500000 &&
      tx.amount_paisa <= 50000000
    ) {
      rulePts += 18;
      factors.push({
        code: "CASH_NEAR_5L",
        label_en: "Cash deposit very close to NPR 5 lakh limit",
        label_ne: "रु. ५ लाख नगद सीमा नजिकको कारोबार",
        weight_pts: 18,
        severity: "WARN",
      });
    }

    if (tx.transaction_type === "LOAN_DISBURSEMENT" && tx.amount_paisa > capPaisa) {
      rulePts += 26;
      factors.push({
        code: "LOAN_OVER_CAP",
        label_en: "Loan exceeds 15% Primary Capital rule (Sec. 125)",
        label_ne: "१५% पूँजी कर्जा सीमा नाघेको (दफा १२५)",
        weight_pts: 26,
        severity: "CRITICAL",
      });
    }

    if (
      tx.transaction_type === "LOAN_DISBURSEMENT" &&
      (tx.interest_spread_pct ?? 0) > 6.0
    ) {
      rulePts += 20;
      factors.push({
        code: "HIGH_SPREAD",
        label_en: `Interest gap ${tx.interest_spread_pct}% exceeds 6% cap`,
        label_ne: `ब्याजदर अन्तर ${tx.interest_spread_pct}% (अधिकतम ६% नाघेको)`,
        weight_pts: 20,
        severity: "CRITICAL",
      });
    }

    if (factors.length === 0) {
      factors.push({
        code: "NORMAL_TX",
        label_en: "Matches normal everyday savings/loan activity",
        label_ne: "नियमित र सामान्य कारोबार",
        weight_pts: 0,
        severity: "INFO",
      });
    }

    const fraudProbability = clampProb(isoPts + collusionPts + rulePts);
    const tier = classifyRiskTier(fraudProbability);
    const topFactor = [...factors].sort((a, b) => b.weight_pts - a.weight_pts)[0];

    results.set(tx.id, {
      tx_id: tx.id,
      isolation_score: isoScore,
      collusion_links: collusionLinks,
      collusion_risk_pts: collusionPts,
      fraud_probability: fraudProbability,
      tier,
      factors,
      simple_note_en:
        tier === "LOW" ? "Looks normal" : topFactor.label_en,
      simple_note_ne:
        tier === "LOW" ? "सामान्य र सुरक्षित" : topFactor.label_ne,
      model_source: "IF_COLLUSION_LOCAL",
    });
  });

  return results;
}

// ---------------------------------------------------------------------------
// 2. Score Every Member Account
// ---------------------------------------------------------------------------
export function scoreMembers(
  members: MemberRecord[],
  txs: LiveTransaction[],
  txScores: Map<string, TxFraudAssessment>,
  collusionSignals?: CollusionGraphSignals
): Map<string, MemberFraudAssessment> {
  const signals = collusionSignals ?? buildCollusionSignals(members, txs);
  const baseline = buildMemberBaselineCohort();

  const stats = members.map((m) => {
    const live = computeMemberLiveBalances(
      m.member_id,
      m.base_savings_paisa,
      m.base_debt_paisa,
      txs
    );
    const history = live.memberHistory;
    const txCount = history.length;
    const cashCount = history.filter((t) => t.payment_channel === "CASH").length;
    const maxTxPaisa = history.reduce((mx, t) => Math.max(mx, t.amount_paisa), 0);
    const totalInflowPaisa = history
      .filter(
        (t) =>
          t.transaction_type === "DEPOSIT" ||
          t.transaction_type === "LOAN_REPAYMENT"
      )
      .reduce((s, t) => s + t.amount_paisa, 0);
    const totalOutflowPaisa = history
      .filter(
        (t) =>
          t.transaction_type === "WITHDRAWAL" ||
          t.transaction_type === "LOAN_DISBURSEMENT"
      )
      .reduce((s, t) => s + t.amount_paisa, 0);

    const probs = history.map((t) => txScores.get(t.id)?.fraud_probability ?? 6);
    const maxTxProb = probs.length > 0 ? Math.max(...probs) : 4;
    const savingsNPR = Math.max(0, live.savingsPaisa / 100);
    const debtNPR = Math.max(0, live.debtPaisa / 100);
    const debtToSavings =
      savingsNPR > 0 ? debtNPR / savingsNPR : debtNPR > 0 ? 5 : 0;
    const cashRatio = txCount > 0 ? cashCount / txCount : 0;
    const collusionDeg = signals.memberDegree.get(m.member_id.toUpperCase()) || 0;

    return {
      member: m,
      live,
      txCount,
      maxTxPaisa,
      totalInflowPaisa,
      totalOutflowPaisa,
      cashRatio,
      maxTxProb,
      debtToSavings,
      collusionDeg,
      vector: [
        Math.log1p(savingsNPR),
        Math.log1p(debtNPR),
        Math.min(10, debtToSavings),
        txCount,
        Math.log1p(maxTxPaisa / 100),
        cashRatio,
        m.role === "BOARD_DIRECTOR" ? 1 : 0,
        collusionDeg,
        Math.log1p(Math.max(0, m.share_capital_paisa / 100)),
      ],
    };
  });

  const forest = new IsolationForest(
    [...baseline, ...stats.map((s) => s.vector)],
    { nTrees: 64, maxSample: 64, seed: 33002026 }
  );

  const results = new Map<string, MemberFraudAssessment>();

  for (const s of stats) {
    const idKey = s.member.member_id.toUpperCase();
    const isoScore = forest.score(s.vector);
    const collusionPts = signals.memberRiskPts.get(idKey) || 0;
    const linkedIds = signals.memberLinkedIds.get(idKey) || [];
    const factors: FraudFactor[] = [];

    const isoPts = Math.max(0, Math.min(42, ((isoScore - 0.36) / 0.44) * 42));
    if (isoScore >= 0.58) {
      factors.push({
        code: "MEM_IF_ANOMALY",
        label_en: `Unusual account activity (IF ${isoScore.toFixed(2)})`,
        label_ne: `असामान्य खाता गतिविधि (IF ${isoScore.toFixed(2)})`,
        weight_pts: Math.round(isoPts),
        severity: isoScore >= 0.68 ? "CRITICAL" : "WARN",
      });
    }

    for (const f of signals.memberEdgeReasons.get(idKey) || []) {
      factors.push(f);
    }

    let extraPts = 0;
    if (s.txCount > 0 && s.maxTxProb >= 45) {
      const txContrib = s.maxTxProb * 0.3;
      extraPts += txContrib;
      factors.push({
        code: "MEM_LINKED_TX",
        label_en: `Linked transaction needs review (${Math.round(s.maxTxProb)}%)`,
        label_ne: `जाँच गर्नुपर्ने कारोबार संलग्न (${Math.round(s.maxTxProb)}%)`,
        weight_pts: Math.round(txContrib),
        severity: s.maxTxProb >= 70 ? "CRITICAL" : "WARN",
      });
    }

    if (s.debtToSavings >= 2.5 && s.live.debtPaisa > 0) {
      extraPts += 16;
      factors.push({
        code: "HIGH_DEBT",
        label_en: `Loan is ${s.debtToSavings.toFixed(1)}× higher than savings`,
        label_ne: `ऋण बचतभन्दा ${s.debtToSavings.toFixed(1)} गुणा बढी`,
        weight_pts: 16,
        severity: "WARN",
      });
    }

    if (s.member.role === "BOARD_DIRECTOR") {
      extraPts += 14;
      factors.push({
        code: "BOARD_INSIDER",
        label_en: "Committee member — extra audit oversight",
        label_ne: "सञ्चालक समिति सदस्य — विशेष लेखा निगरानी",
        weight_pts: 14,
        severity: "WARN",
      });
    }

    if (factors.length === 0) {
      factors.push({
        code: "SAFE_ACCOUNT",
        label_en:
          s.member.is_fresh_signup && s.txCount === 0
            ? "New account with no transactions yet"
            : "Normal savings and clean record",
        label_ne:
          s.member.is_fresh_signup && s.txCount === 0
            ? "नयाँ खाता — कारोबार बाँकी छ"
            : "नियमित बचत र सफा अभिलेख",
        weight_pts: 0,
        severity: "INFO",
      });
    }

    const rawScore =
      s.member.is_fresh_signup && s.txCount === 0
        ? Math.min(12, isoPts * 0.4)
        : isoPts + collusionPts + extraPts;
    const fraudProbability = clampProb(rawScore);
    const tier = classifyRiskTier(fraudProbability);

    results.set(s.member.member_id, {
      member_id: s.member.member_id,
      isolation_score: isoScore,
      collusion_degree: s.collusionDeg,
      collusion_links: linkedIds,
      fraud_probability: fraudProbability,
      tier,
      tx_count: s.txCount,
      max_tx_paisa: s.maxTxPaisa,
      total_inflow_paisa: s.totalInflowPaisa,
      total_outflow_paisa: s.totalOutflowPaisa,
      live_savings_paisa: s.live.savingsPaisa,
      live_debt_paisa: s.live.debtPaisa,
      cash_tx_ratio: s.cashRatio,
      max_tx_fraud_prob: s.maxTxProb,
      factors,
      simple_status_en:
        tier === "LOW"
          ? "Account looks safe & clean"
          : tier === "MEDIUM"
          ? "Routine auditor check suggested"
          : "Flagged for closer audit review",
      simple_status_ne:
        tier === "LOW"
          ? "खाता सुरक्षित र सामान्य छ"
          : tier === "MEDIUM"
          ? "सामान्य लेखा जाँच आवश्यक"
          : "थप लेखा जाँचको लागि चिह्नित",
      model_source: "IF_COLLUSION_LOCAL",
    });
  }

  return results;
}

// ---------------------------------------------------------------------------
// 3. Score Overall Cooperative Health & Anomaly Probability
// ---------------------------------------------------------------------------
export function scoreCooperative(
  members: MemberRecord[],
  txs: LiveTransaction[],
  txScores: Map<string, TxFraudAssessment>,
  memberScores: Map<string, MemberFraudAssessment>,
  collusionSignals: CollusionGraphSignals,
  opts: { liquidityPct: number; nplPct: number; tamperActive?: boolean }
): CoopFraudAssessment {
  const benford = computeBenfordStats(txs);
  const txArr = Array.from(txScores.values());
  const memArr = Array.from(memberScores.values());

  const avgIso =
    txArr.length > 0
      ? txArr.reduce((s, t) => s + t.isolation_score, 0) / txArr.length
      : 0.4;
  const highRiskTxCount = txArr.filter((t) => t.fraud_probability >= 55).length;
  const highRiskMemberCount = memArr.filter((m) => m.fraud_probability >= 55).length;
  const riskyEdges = collusionSignals.edges.filter((e) => e.risk_pts >= 20);

  const factors: FraudFactor[] = [];
  let score = 10 + Math.max(0, (avgIso - 0.38) * 65);

  if (highRiskTxCount > 0) {
    const pts = Math.min(26, highRiskTxCount * 10);
    score += pts;
    factors.push({
      code: "COOP_FLAGGED_TX",
      label_en: `${highRiskTxCount} transaction(s) flagged for review`,
      label_ne: `${highRiskTxCount} वटा कारोबार जाँचको लागि चिह्नित`,
      weight_pts: pts,
      severity: highRiskTxCount >= 2 ? "CRITICAL" : "WARN",
    });
  }

  if (riskyEdges.length > 0) {
    const pts = Math.min(24, riskyEdges.length * 12);
    score += pts;
    factors.push({
      code: "COOP_COLLUSION_LINKS",
      label_en: `${riskyEdges.length} risky Collusion Graph link(s) detected`,
      label_ne: `मिलेमतो ग्राफमा ${riskyEdges.length} जोखिमपूर्ण सम्बन्ध फेला परेको`,
      weight_pts: pts,
      severity: "CRITICAL",
    });
  }

  if (opts.liquidityPct < 15) {
    score += 24;
    factors.push({
      code: "COOP_LOW_LIQ",
      label_en: `Cash reserve (${opts.liquidityPct}%) below 15% legal floor`,
      label_ne: `तरलता (${opts.liquidityPct}%) न्यूनतम १५% भन्दा कम`,
      weight_pts: 24,
      severity: "CRITICAL",
    });
  }

  if (opts.nplPct >= 5) {
    score += 18;
    factors.push({
      code: "COOP_HIGH_NPL",
      label_en: `Overdue loans (${opts.nplPct}%) at or above 5% limit`,
      label_ne: `निष्क्रिय कर्जा (${opts.nplPct}%) ५% सीमाभन्दा बढी`,
      weight_pts: 18,
      severity: "WARN",
    });
  }

  if (benford.active && benford.madPct >= 4.5) {
    score += 12;
    factors.push({
      code: "COOP_BENFORD",
      label_en: `Unusual first-digit distribution (Benford MAD ${benford.madPct}%)`,
      label_ne: `रकमको पहिलो अङ्क ढाँचा असामान्य (Benford ${benford.madPct}%)`,
      weight_pts: 12,
      severity: "WARN",
    });
  }

  if (opts.tamperActive) {
    score += 42;
    factors.push({
      code: "COOP_TAMPER",
      label_en: "Database hash-chain mismatch detected!",
      label_ne: "डाटाबेस ह्यास-चेन छेडछाड पत्ता लाग्यो!",
      weight_pts: 42,
      severity: "CRITICAL",
    });
  }

  if (factors.length === 0) {
    factors.push({
      code: "COOP_CLEAN",
      label_en: "All cooperative ratios & ledger checks are healthy",
      label_ne: "सहकारीका सबै अनुपात र लेजर जाँच सुरक्षित छन्",
      weight_pts: 0,
      severity: "INFO",
    });
  }

  const finalProb = clampProb(score);

  return {
    coop_fraud_probability: finalProb,
    avg_isolation_score: Number(avgIso.toFixed(4)),
    tier: classifyRiskTier(finalProb),
    high_risk_member_count: highRiskMemberCount,
    high_risk_tx_count: highRiskTxCount,
    collusion_edge_count: collusionSignals.edges.length,
    collusion_cluster_count: collusionSignals.clusterCount,
    benford_active: benford.active,
    benford_mad_pct: benford.madPct,
    benford_stats: benford.stats,
    factors,
    model_meta: {
      trees: 64,
      subsample_size: Math.min(64, txs.length + 42),
      features_tx: 8,
      features_member: 9,
      engine_label: "Isolation Forest + Collusion Graph",
    },
  };
}
