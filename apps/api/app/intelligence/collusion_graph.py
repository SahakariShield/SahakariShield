"""High-precision NetworkX collusion graph with exact-paisa SOL breach checks
and direct React Flow (@xyflow/react) JSON formatting.
"""

from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import dataclass

import networkx as nx

from app.intelligence.features import LoanRecord, MemberRecord

EDGE_COLORS: dict[str, str] = {
    "SHARED_PHONE_HASH": "#dc2626",           # Crimson
    "SHARED_HOUSEHOLD_ID": "#b91c1c",         # Deep crimson
    "SHARED_COLLATERAL_PARCEL_ID": "#ea580c", # Burnt orange
    "SHARED_BANK_ACCOUNT_HASH": "#991b1b",    # Dark red
    "GUARANTOR_CYCLE": "#7c3aed",             # Violet
}

EDGE_LABELS: dict[str, str] = {
    "SHARED_PHONE_HASH": "Shared Phone",
    "SHARED_HOUSEHOLD_ID": "Shared Household",
    "SHARED_COLLATERAL_PARCEL_ID": "Shared Collateral",
    "SHARED_BANK_ACCOUNT_HASH": "Shared Bank Acct",
    "GUARANTOR_CYCLE": "Guarantor Cycle",
}


@dataclass(frozen=True, slots=True)
class CollusionCluster:
    cluster_id: str
    member_ids: list[str]
    node_count: int
    loan_ids: list[str]
    combined_exposure_paisa: int
    capital_share_bps: int  # Exact integer basis points (2304 == 23.04%)
    is_sol_breach: bool
    has_director: bool
    has_guarantor_cycle: bool
    edge_types: list[str]
    alert_code: str | None

    def to_dict(self) -> dict[str, object]:
        return {
            "cluster_id": self.cluster_id,
            "member_ids": self.member_ids,
            "node_count": self.node_count,
            "loan_ids": self.loan_ids,
            "combined_exposure_paisa": self.combined_exposure_paisa,
            "capital_share_bps": self.capital_share_bps,
            "capital_share_pct": f"{self.capital_share_bps / 100:.2f}%",
            "is_sol_breach": self.is_sol_breach,
            "has_director": self.has_director,
            "has_guarantor_cycle": self.has_guarantor_cycle,
            "edge_types": self.edge_types,
            "alert_code": self.alert_code,
        }


@dataclass(frozen=True, slots=True)
class CollusionGraphResult:
    nodes: list[dict[str, object]]
    edges: list[dict[str, object]]
    clusters: list[CollusionCluster]
    breach_clusters: list[CollusionCluster]

    def to_react_flow_json(self) -> dict[str, object]:
        return {
            "nodes": self.nodes,
            "edges": self.edges,
            "clusters": [c.to_dict() for c in self.clusters],
            "breaches": [c.to_dict() for c in self.breach_clusters],
            "summary": {
                "total_linked_nodes": len(self.nodes),
                "total_linked_edges": len(self.edges),
                "total_clusters": len(self.clusters),
                "breach_cluster_count": len(self.breach_clusters),
            },
        }


def _add_star_links(
    graph: nx.MultiGraph,
    members_by_id: dict[str, MemberRecord],
    groups: dict[str, set[str]],
    edge_type: str,
) -> None:
    """Connects members sharing a high-precision identifier.

    Uses a director/CEO hub if present (keeps React Flow visually clear for
    13-node rings instead of a cluttered 78-edge complete clique).
    """
    for shared_val, member_set in groups.items():
        if not shared_val or len(member_set) < 2:
            continue
        ordered = sorted(
            member_set,
            key=lambda mid: (
                not (members_by_id[mid].is_director or members_by_id[mid].is_ceo)
                if mid in members_by_id
                else True,
                mid,
            ),
        )
        hub = ordered[0]
        for other in ordered[1:]:
            graph.add_edge(hub, other, edge_type=edge_type, shared_key=shared_val)


def build_collusion_graph(
    members: list[MemberRecord],
    loans: list[LoanRecord],
    primary_capital_paisa: int,
) -> CollusionGraphResult:
    """Builds identity-overlap + guarantor-cycle graph and detects >15% SOL ring breaches."""
    members_by_id = {m.member_id: m for m in members}
    graph = nx.MultiGraph()
    for m in members:
        graph.add_node(m.member_id)

    # 1. Exact high-precision identity buckets
    by_phone: dict[str, set[str]] = defaultdict(set)
    by_household: dict[str, set[str]] = defaultdict(set)
    by_bank_acct: dict[str, set[str]] = defaultdict(set)
    by_collateral: dict[str, set[str]] = defaultdict(set)

    for m in members:
        if m.phone_hash:
            by_phone[m.phone_hash].add(m.member_id)
        if m.household_id:
            by_household[m.household_id].add(m.member_id)
        if m.bank_acct_hash:
            by_bank_acct[m.bank_acct_hash].add(m.member_id)

    exposure_by_member: dict[str, int] = defaultdict(int)
    loans_by_member: dict[str, list[LoanRecord]] = defaultdict(list)
    guarantor_digraph = nx.DiGraph()

    for loan in loans:
        exposure_by_member[loan.borrower_id] += loan.principal_paisa
        loans_by_member[loan.borrower_id].append(loan)
        if loan.borrower_id not in graph:
            graph.add_node(loan.borrower_id)

        if loan.collateral_parcel_id:
            by_collateral[loan.collateral_parcel_id].add(loan.borrower_id)

        for gid in (loan.guarantor_1_id, loan.guarantor_2_id):
            if gid and gid != loan.borrower_id:
                guarantor_digraph.add_edge(loan.borrower_id, gid)

    _add_star_links(graph, members_by_id, by_phone, "SHARED_PHONE_HASH")
    _add_star_links(graph, members_by_id, by_household, "SHARED_HOUSEHOLD_ID")
    _add_star_links(graph, members_by_id, by_bank_acct, "SHARED_BANK_ACCOUNT_HASH")
    _add_star_links(graph, members_by_id, by_collateral, "SHARED_COLLATERAL_PARCEL_ID")

    # 2. Directed guarantor cycles of length >= 3 (round-tripping guarantees)
    cycle_members: set[str] = set()
    cycle_edges_seen: set[tuple[str, str]] = set()
    for cycle in nx.simple_cycles(guarantor_digraph):
        if len(cycle) < 3:
            continue
        cycle_members.update(cycle)
        for i in range(len(cycle)):
            u = cycle[i]
            v = cycle[(i + 1) % len(cycle)]
            pair = (min(u, v), max(u, v))
            if pair not in cycle_edges_seen:
                cycle_edges_seen.add(pair)
                graph.add_edge(u, v, edge_type="GUARANTOR_CYCLE", shared_key="cycle")

    # 3. Evaluate connected components with >= 2 linked members
    clusters: list[CollusionCluster] = []
    breach_clusters: list[CollusionCluster] = []
    breach_member_ids: set[str] = set()
    linked_components: list[tuple[list[str], bool]] = []

    components = [
        sorted(comp)
        for comp in nx.connected_components(graph)
        if len(comp) >= 2
    ]
    # Sort largest / highest-exposure components first for deterministic layout
    components.sort(
        key=lambda comp: (-sum(exposure_by_member[m] for m in comp), -len(comp), comp[0])
    )

    for idx, comp in enumerate(components, start=1):
        combined_paisa = sum(exposure_by_member[m] for m in comp)
        if primary_capital_paisa > 0:
            capital_share_bps = (combined_paisa * 10_000) // primary_capital_paisa
            is_sol_breach = combined_paisa * 100 > primary_capital_paisa * 15
        else:
            capital_share_bps = 10_000 if combined_paisa > 0 else 0
            is_sol_breach = combined_paisa > 0

        comp_loans = [
            loan.loan_id
            for mid in comp
            for loan in loans_by_member.get(mid, [])
        ]
        sub = graph.subgraph(comp)
        edge_types = sorted({data["edge_type"] for _, _, data in sub.edges(data=True)})
        has_director = any(
            members_by_id[m].is_director or members_by_id[m].is_ceo
            for m in comp
            if m in members_by_id
        )
        has_cycle = any(m in cycle_members for m in comp)
        alert_code = "CRITICAL_COLLUSION_SOL_BREACH" if is_sol_breach else None

        cluster = CollusionCluster(
            cluster_id=f"CLUSTER_{idx:02d}",
            member_ids=comp,
            node_count=len(comp),
            loan_ids=comp_loans,
            combined_exposure_paisa=combined_paisa,
            capital_share_bps=capital_share_bps,
            is_sol_breach=is_sol_breach,
            has_director=has_director,
            has_guarantor_cycle=has_cycle,
            edge_types=edge_types,
            alert_code=alert_code,
        )
        clusters.append(cluster)
        linked_components.append((comp, is_sol_breach))
        if is_sol_breach:
            breach_clusters.append(cluster)
            breach_member_ids.update(comp)

    # 4. Build deterministic React Flow (@xyflow/react) nodes & edges
    rf_nodes: list[dict[str, object]] = []
    rf_edges: list[dict[str, object]] = []

    for c_idx, (comp, is_breach) in enumerate(linked_components):
        center_x = 360 + c_idx * 720
        center_y = 320

        # Place director/CEO hub in the center; ring members around a clean circle
        ordered = sorted(
            comp,
            key=lambda mid: (
                not (members_by_id[mid].is_director or members_by_id[mid].is_ceo)
                if mid in members_by_id
                else True,
                mid,
            ),
        )
        hub_id = ordered[0]
        spokes = ordered[1:]
        radius = max(180, min(280, 24 * len(spokes)))

        positions: dict[str, tuple[int, int]] = {hub_id: (center_x, center_y)}
        for s_idx, mid in enumerate(spokes):
            angle = (2.0 * math.pi * s_idx) / max(len(spokes), 1)
            positions[mid] = (
                int(round(center_x + radius * math.cos(angle))),
                int(round(center_y + radius * math.sin(angle))),
            )

        for mid in ordered:
            m_rec = members_by_id.get(mid)
            is_dir = bool(m_rec and m_rec.is_director)
            is_ceo = bool(m_rec and m_rec.is_ceo)
            name = m_rec.full_name if m_rec else mid
            exp_paisa = exposure_by_member[mid]
            role_tag = " [DIRECTOR]" if is_dir else (" [CEO]" if is_ceo else "")

            if is_dir or is_ceo:
                style = {
                    "background": "#7f1d1d",
                    "color": "#ffffff",
                    "border": "2px solid #ef4444",
                    "fontWeight": 700,
                    "borderRadius": 8,
                    "padding": 10,
                }
            elif mid in breach_member_ids:
                style = {
                    "background": "#fef2f2",
                    "color": "#991b1b",
                    "border": "2px solid #dc2626",
                    "borderRadius": 8,
                    "padding": 8,
                }
            else:
                style = {
                    "background": "#fffbeb",
                    "color": "#92400e",
                    "border": "1px solid #d97706",
                    "borderRadius": 8,
                    "padding": 8,
                }

            x_pos, y_pos = positions[mid]
            rf_nodes.append(
                {
                    "id": mid,
                    "type": "default",
                    "position": {"x": x_pos, "y": y_pos},
                    "data": {
                        "label": f"{mid}: {name}{role_tag}",
                        "member_id": mid,
                        "full_name": name,
                        "is_director": is_dir,
                        "is_ceo": is_ceo,
                        "exposure_paisa": exp_paisa,
                        "loan_count": len(loans_by_member.get(mid, [])),
                        "in_breach_cluster": is_breach,
                    },
                    "style": style,
                }
            )

        sub = graph.subgraph(comp)
        for e_idx, (u, v, data) in enumerate(sub.edges(data=True)):
            etype = data["edge_type"]
            color = EDGE_COLORS.get(etype, "#dc2626") if is_breach else "#d97706"
            rf_edges.append(
                {
                    "id": f"e-{c_idx}-{e_idx}-{u}-{v}-{etype}",
                    "source": u,
                    "target": v,
                    "label": EDGE_LABELS.get(etype, etype),
                    "animated": is_breach,
                    "data": {"edge_type": etype},
                    "style": {"stroke": color, "strokeWidth": 2.5 if is_breach else 1.5},
                    "labelStyle": {"fill": color, "fontWeight": 600, "fontSize": 11},
                }
            )

    return CollusionGraphResult(
        nodes=rf_nodes,
        edges=rf_edges,
        clusters=clusters,
        breach_clusters=breach_clusters,
    )
