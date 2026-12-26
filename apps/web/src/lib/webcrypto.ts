export interface MerkleProofStep {
  sibling_hash: string;
  position: "left" | "right";
}

export interface ReceiptProofBundle {
  receipt_id: string;
  member_id: string;
  member_name: string;
  amount_paisa: number;
  timestamp: string;
  payload_string: string;
  leaf_hash: string;
  proof_path: MerkleProofStep[];
  anchored_merkle_root: string;
  batch_date: string;
}

export interface VerificationOutcome {
  verified: boolean;
  recomputedLeaf: string;
  recomputedRoot: string;
  anchoredRoot: string;
  stepsChecked: number;
}

function bufferToHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function sha256Hex(input: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(input);
  const hashBuffer = await window.crypto.subtle.digest("SHA-256", data);
  return bufferToHex(hashBuffer);
}

export async function verifyMerkleInclusionProof(
  bundle: ReceiptProofBundle
): Promise<VerificationOutcome> {
  const recomputedLeaf = await sha256Hex(bundle.payload_string);
  let currentHash = recomputedLeaf;

  for (const step of bundle.proof_path) {
    const combined =
      step.position === "left"
        ? `${step.sibling_hash}:${currentHash}`
        : `${currentHash}:${step.sibling_hash}`;
    currentHash = await sha256Hex(combined);
  }

  const verified =
    recomputedLeaf.toLowerCase() === bundle.leaf_hash.toLowerCase() &&
    currentHash.toLowerCase() === bundle.anchored_merkle_root.toLowerCase();

  return {
    verified,
    recomputedLeaf,
    recomputedRoot: currentHash,
    anchoredRoot: bundle.anchored_merkle_root,
    stepsChecked: bundle.proof_path.length,
  };
}

export async function buildDemoVerifiedReceipt(): Promise<ReceiptProofBundle> {
  const payload =
    "SAHAKARISHIELD|PATAN-SACCOS-01|RCPT-2026-0841|M0014|SITA_TAMANG|10000000|2026-12-25";
  const leafHash = await sha256Hex(payload);
  const sibling1 = await sha256Hex("TX-PEER-M0031|35000000|2026-12-25");
  const sibling2 = await sha256Hex("SUBTREE-BRANCH-02|2026-12-25");

  const level1 = await sha256Hex(`${leafHash}:${sibling1}`);
  const root = await sha256Hex(`${sibling2}:${level1}`);

  return {
    receipt_id: "RCPT-2026-0841",
    member_id: "M0014",
    member_name: "Sita Tamang",
    amount_paisa: 10000000, // NPR 1,00,000.00
    timestamp: "2026-12-25 10:15 NST",
    payload_string: payload,
    leaf_hash: leafHash,
    proof_path: [
      { sibling_hash: sibling1, position: "right" },
      { sibling_hash: sibling2, position: "left" },
    ],
    anchored_merkle_root: root,
    batch_date: "2026-12-25",
  };
}
