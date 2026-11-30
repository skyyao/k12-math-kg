#!/usr/bin/env python3
"""
Graph Analytics, Cross-Region Pacing Diff, SHA-256 Manifest Generator &
Self-Contained Interactive HTML Explorer for k12-math-kg.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def load_graph(repo_root: Path) -> tuple[dict[str, dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    data_dir = repo_root / "packages" / "kg-data"
    modules = []
    concepts: dict[str, dict[str, Any]] = {}
    for fp in sorted((data_dir / "core").glob("*.json")):
        mod = json.loads(fp.read_text(encoding="utf-8"))
        modules.append(mod)
        for c in mod["concepts"]:
            c["_module_id"] = mod["module_id"]
            concepts[c["guid"]] = c

    tracks = [
        json.loads(fp.read_text(encoding="utf-8"))
        for fp in sorted((data_dir / "tracks").rglob("*.json"))
    ]
    items = []
    items_dir = data_dir / "diagnostic_items"
    if items_dir.exists():
        for fp in sorted(items_dir.glob("*.json")):
            bank = json.loads(fp.read_text(encoding="utf-8"))
            items.extend(bank.get("items", []))
    return concepts, modules, tracks, items


def compute_dag_metrics(concepts: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Compute topological depth, direct out-degree, and total transitive downstream reach."""
    downstream: dict[str, list[str]] = defaultdict(list)
    for guid, c in concepts.items():
        for p in c["prerequisites"]:
            downstream[p["target_guid"]].append(guid)

    depth_cache: dict[str, int] = {}

    def get_depth(g: str) -> int:
        if g in depth_cache:
            return depth_cache[g]
        prereqs = [p["target_guid"] for p in concepts[g]["prerequisites"] if p["target_guid"] in concepts]
        d = 0 if not prereqs else 1 + max(get_depth(p) for p in prereqs)
        depth_cache[g] = d
        return d

    reach_cache: dict[str, set[str]] = {}

    def get_reach(g: str) -> set[str]:
        if g in reach_cache:
            return reach_cache[g]
        acc: set[str] = set()
        for child in downstream.get(g, []):
            acc.add(child)
            acc.update(get_reach(child))
        reach_cache[g] = acc
        return acc

    metrics: dict[str, dict[str, Any]] = {}
    for guid in concepts:
        reach = get_reach(guid)
        metrics[guid] = {
            "depth": get_depth(guid),
            "in_degree": len(concepts[guid]["prerequisites"]),
            "out_degree": len(downstream.get(guid, [])),
            "downstream_reach": len(reach),
            "downstream_guids": sorted(downstream.get(guid, [])),
        }
    return metrics


def build_manifest(repo_root: Path, concepts: dict[str, dict[str, Any]], tracks: list[dict[str, Any]], items: list[dict[str, Any]], metrics: dict[str, dict[str, Any]]) -> dict[str, Any]:
    data_dir = repo_root / "packages" / "kg-data"
    hard_edges = sum(
        1 for c in concepts.values() for p in c["prerequisites"] if p["strength"] == "hard"
    )
    soft_edges = sum(
        1 for c in concepts.values() for p in c["prerequisites"] if p["strength"] == "soft"
    )
    total_misconceptions = sum(len(c["misconceptions"]) for c in concepts.values())
    regions = sorted({sr["region"] for c in concepts.values() for sr in c["standard_refs"]})

    files_meta = []
    for fp in sorted(data_dir.rglob("*.json")):
        if fp.name == "manifest.json":
            continue
        rel = fp.relative_to(data_dir).as_posix()
        files_meta.append(
            {
                "path": rel,
                "sha256": sha256_file(fp),
                "bytes": fp.stat().st_size,
            }
        )

    return {
        "$schema": "../kg-schema/schemas/manifest.schema.json",
        "schema_version": "0.1.0",
        "kg_version": "0.1.0",
        "generated_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "summary": {
            "total_concepts": len(concepts),
            "total_edges": hard_edges + soft_edges,
            "hard_edges": hard_edges,
            "soft_edges": soft_edges,
            "total_misconceptions": total_misconceptions,
            "total_tracks": len(tracks),
            "total_diagnostic_items": len(items),
            "max_dag_depth": max((m["depth"] for m in metrics.values()), default=0),
            "regions_covered": regions,
        },
        "files": files_meta,
    }


def generate_html_explorer(
    out_path: Path,
    concepts: dict[str, dict[str, Any]],
    modules: list[dict[str, Any]],
    tracks: list[dict[str, Any]],
    items: list[dict[str, Any]],
    metrics: dict[str, dict[str, Any]],
) -> None:
    payload = {
        "modules": [
            {"module_id": m["module_id"], "domain": m["domain"], "i18n_title": m["i18n_title"]}
            for m in modules
        ],
        "concepts": [
            {
                **{k: v for k, v in c.items() if not k.startswith("_")},
                "module_id": c["_module_id"],
                "metrics": metrics[c["guid"]],
            }
            for c in concepts.values()
        ],
        "tracks": tracks,
        "items": items,
    }
    json_blob = json.dumps(payload, ensure_ascii=False)

    html = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>k12.kai.sarl — Tri-Region K-12 Math Knowledge Graph Explorer</title>
  <style>
    :root {{ --bg:#0f172a; --card:#1e293b; --border:#334155; --text:#f1f5f9; --muted:#94a3b8; --accent:#38bdf8; --hard:#f43f5e; --soft:#f59e0b; --ok:#10b981; }}
    * {{ box-sizing:border-box; }}
    body {{ margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--text); }}
    header {{ padding:16px 24px; border-bottom:1px solid var(--border); display:flex; flex-wrap:wrap; gap:12px; align-items:center; justify-content:space-between; }}
    header h1 {{ margin:0; font-size:18px; }}
    .controls {{ display:flex; flex-wrap:wrap; gap:8px; align-items:center; }}
    select, input {{ background:#0b1220; color:var(--text); border:1px solid var(--border); border-radius:8px; padding:7px 10px; font-size:13px; }}
    .stats {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(140px,1fr)); gap:10px; padding:16px 24px 0; }}
    .stat {{ background:var(--card); border:1px solid var(--border); border-radius:10px; padding:12px; }}
    .stat .val {{ font-size:22px; font-weight:700; color:var(--accent); }}
    .stat .lbl {{ font-size:12px; color:var(--muted); }}
    main {{ display:grid; grid-template-columns:380px 1fr; gap:16px; padding:16px 24px; height:calc(100vh - 150px); }}
    .panel {{ background:var(--card); border:1px solid var(--border); border-radius:12px; overflow:auto; padding:14px; }}
    .node-item {{ padding:10px; border:1px solid var(--border); border-radius:8px; margin-bottom:8px; cursor:pointer; transition:border-color .15s; }}
    .node-item:hover, .node-item.active {{ border-color:var(--accent); background:#162032; }}
    .badge {{ display:inline-block; font-size:11px; padding:2px 7px; border-radius:999px; background:#0b1220; border:1px solid var(--border); margin-right:5px; color:var(--muted); }}
    .badge.hard {{ border-color:var(--hard); color:#fda4af; }}
    .badge.soft {{ border-color:var(--soft); color:#fcd34d; }}
    .badge.ok {{ border-color:var(--ok); color:#6ee7b7; }}
    .section {{ margin-top:16px; padding-top:12px; border-top:1px solid var(--border); }}
    .misc-card {{ background:#0b1220; border-left:3px solid var(--hard); padding:10px 12px; border-radius:6px; margin-bottom:8px; }}
    .link-btn {{ background:#0b1220; color:var(--accent); border:1px solid var(--border); border-radius:6px; padding:4px 8px; cursor:pointer; margin:3px; font-size:12px; }}
    .link-btn:hover {{ border-color:var(--accent); }}
    code {{ background:#0b1220; padding:2px 5px; border-radius:4px; font-size:12px; }}
    @media (max-width: 900px) {{ main {{ grid-template-columns:1fr; height:auto; }} }}
  </style>
</head>
<body>
  <header>
    <h1>k12.kai.sarl — Tri-Region Math Knowledge Graph Explorer</h1>
    <div class="controls">
      <input id="search" type="search" placeholder="Search concept / term / GUID..." />
      <select id="locale">
        <option value="en-US">English (US)</option>
        <option value="zh-Hans">简体中文 (中国大陆)</option>
        <option value="zh-Hant-HK">繁體中文 (香港)</option>
        <option value="en-HK">English (HK EMI)</option>
      </select>
      <select id="track"><option value="">All Modules (Canonical Core)</option></select>
      <select id="module"><option value="">All Modules</option></select>
    </div>
  </header>
  <div class="stats" id="stats"></div>
  <main>
    <div class="panel" id="list"></div>
    <div class="panel" id="detail"><p style="color:var(--muted)">Select a concept on the left to inspect its 4-locale terminology, prerequisite DAG, misconceptions, tri-region standards, textbook placements, and Eedi diagnostic probes.</p></div>
  </main>
  <script>
    const DATA = {json_blob};
    const byGuid = Object.fromEntries(DATA.concepts.map(c => [c.guid, c]));
    let curLocale = 'en-US';
    let curGuid = DATA.concepts[0]?.guid || null;

    const modSel = document.getElementById('module');
    DATA.modules.forEach(m => {{
      const o = document.createElement('option');
      o.value = m.module_id;
      o.textContent = m.module_id + ' — ' + m.i18n_title['en-US'];
      modSel.appendChild(o);
    }});

    const trackSel = document.getElementById('track');
    DATA.tracks.forEach(t => {{
      const o = document.createElement('option');
      o.value = t.track_id;
      o.textContent = '[' + t.region + '] ' + t.i18n_name['en-US'];
      trackSel.appendChild(o);
    }});

    function renderStats() {{
      const edges = DATA.concepts.reduce((a, c) => a + c.prerequisites.length, 0);
      const miscs = DATA.concepts.reduce((a, c) => a + c.misconceptions.length, 0);
      const maxD = Math.max(...DATA.concepts.map(c => c.metrics.depth));
      document.getElementById('stats').innerHTML = [
        ['Canonical Concepts', DATA.concepts.length],
        ['Prerequisite Edges', edges],
        ['Misconceptions (Eedi-Grade)', miscs],
        ['Textbook Tracks (CN/HK/US)', DATA.tracks.length],
        ['Diagnostic Probes', DATA.items.length],
        ['Max DAG Depth', maxD]
      ].map(([l, v]) => `<div class="stat"><div class="val">${{v}}</div><div class="lbl">${{l}}</div></div>`).join('');
    }}

    function getFiltered() {{
      const q = document.getElementById('search').value.trim().toLowerCase();
      const mod = modSel.value;
      const tid = trackSel.value;
      let allowed = null;
      if (tid) {{
        const tr = DATA.tracks.find(t => t.track_id === tid);
        allowed = new Set(tr.units.flatMap(u => u.concept_mappings.map(cm => cm.concept_guid)));
      }}
      return DATA.concepts.filter(c => {{
        if (mod && c.module_id !== mod) return false;
        if (allowed && !allowed.has(c.guid)) return false;
        if (!q) return true;
        const hay = [
          c.guid,
          ...Object.values(c.i18n).flatMap(x => [x.title, x.summary, ...x.key_terms]),
          ...c.standard_refs.map(s => s.code)
        ].join(' ').toLowerCase();
        return hay.includes(q);
      }}).sort((a, b) => a.metrics.depth - b.metrics.depth || b.metrics.downstream_reach - a.metrics.downstream_reach);
    }}

    function renderList() {{
      const listEl = document.getElementById('list');
      const rows = getFiltered();
      listEl.innerHTML = rows.map(c => `
        <div class="node-item ${{c.guid === curGuid ? 'active' : ''}}" onclick="selectNode('${{c.guid}}')">
          <div style="font-weight:600;margin-bottom:4px">${{c.i18n[curLocale].title}}</div>
          <div>
            <span class="badge">${{c.domain}}</span>
            <span class="badge">Depth ${{c.metrics.depth}}</span>
            <span class="badge ok">Unlocks ${{c.metrics.downstream_reach}}</span>
            <span class="badge">US-Acc: ${{c.typical_grade_span.US_ACC}}</span>
            <span class="badge">CN: ${{c.typical_grade_span.CN}}</span>
            <span class="badge">HK: ${{c.typical_grade_span.HK}}</span>
          </div>
        </div>
      `).join('') || '<p style="color:var(--muted)">No matching concepts.</p>';
    }}

    window.selectNode = function(guid) {{
      curGuid = guid;
      renderList();
      const c = byGuid[guid];
      if (!c) return;
      const trackHits = DATA.tracks.flatMap(t =>
        t.units.flatMap(u =>
          u.concept_mappings.filter(cm => cm.concept_guid === guid).map(cm => ({{
            track: t.i18n_name[curLocale], region: t.region, grade: u.grade_label, unit: u.i18n_title[curLocale], depth: cm.target_depth, ref: cm.textbook_ref || ''
          }}))
        )
      );
      const itemHits = DATA.items.filter(it => it.concept_guid === guid);
      document.getElementById('detail').innerHTML = `
        <h2 style="margin-top:0">${{c.i18n[curLocale].title}}</h2>
        <div style="margin-bottom:8px">
          <code>${{c.guid}}</code>
          <span class="badge">${{c.module_id}}</span>
          <span class="badge">Bloom: ${{c.bloom_level}}</span>
          <span class="badge">${{c.estimated_mastery_minutes}} min</span>
          <span class="badge">Grading: ${{c.symbolic_grading.engine}} (${{c.symbolic_grading.equivalence_mode}})</span>
        </div>
        <p>${{c.i18n[curLocale].summary}}</p>
        <div class="section">
          <h3>4-Locale Terminology Bridge</h3>
          <ul>
            <li><b>zh-Hans (中国大陆):</b> ${{c.i18n['zh-Hans'].title}} — ${{c.i18n['zh-Hans'].key_terms.join(', ')}}</li>
            <li><b>zh-Hant-HK (香港繁中):</b> ${{c.i18n['zh-Hant-HK'].title}} — ${{c.i18n['zh-Hant-HK'].key_terms.join(', ')}}</li>
            <li><b>en-US (US / CA):</b> ${{c.i18n['en-US'].title}} — ${{c.i18n['en-US'].key_terms.join(', ')}}</li>
            <li><b>en-HK (HK EMI):</b> ${{c.i18n['en-HK'].title}} — ${{c.i18n['en-HK'].key_terms.join(', ')}}</li>
          </ul>
        </div>
        <div class="section">
          <h3>Prerequisites (Backtrack Chain)</h3>
          ${{c.prerequisites.map(p => `
            <div style="margin-bottom:6px">
              <button class="link-btn" onclick="selectNode('${{p.target_guid}}')">← ${{byGuid[p.target_guid]?.i18n[curLocale].title || p.target_guid}}</button>
              <span class="badge ${{p.strength}}">${{p.strength.toUpperCase()}}</span>
              <span class="badge">FSRS Credit: ${{p.encompassing_weight}}</span>
              <span style="color:var(--muted);font-size:12px">${{p.rationale[curLocale.startsWith('zh') ? 'zh-Hans' : 'en-US']}}</span>
            </div>
          `).join('') || '<span style="color:var(--muted)">Foundational root node</span>'}}
        </div>
        <div class="section">
          <h3>Downstream Concepts Unlocked (Direct: ${{c.metrics.out_degree}} | Total Reach: ${{c.metrics.downstream_reach}})</h3>
          <div>${{c.metrics.downstream_guids.map(g => `<button class="link-btn" onclick="selectNode('${{g}}')">→ ${{byGuid[g]?.i18n[curLocale].title || g}}</button>`).join('') || '<span style="color:var(--muted)">Frontier leaf node in Wave 0</span>'}}</div>
        </div>
        <div class="section">
          <h3>Eedi-Grade Misconceptions (${{c.misconceptions.length}})</h3>
          ${{c.misconceptions.map(m => `
            <div class="misc-card">
              <div><b><code>${{m.misconception_id}}</code> ${{m.i18n_label[curLocale]}}</b></div>
              <div style="font-size:13px;margin-top:4px"><span style="color:#fda4af">Wrong:</span> ${{m.wrong_example}} &nbsp;|&nbsp; <span style="color:#6ee7b7">Right:</span> ${{m.right_example}}</div>
              <div style="font-size:12px;color:var(--muted);margin-top:4px"><b>LearnLM Socratic Probe:</b> ${{m.socratic_probe[curLocale.startsWith('zh') ? 'zh-Hans' : 'en-US']}}</div>
            </div>
          `).join('')}}
        </div>
        <div class="section">
          <h3>Tri-Region Standards & Textbook Placements</h3>
          <div>${{c.standard_refs.map(s => `<span class="badge">[${{s.region}}] ${{s.framework}}: ${{s.code}}</span>`).join('')}}</div>
          <ul style="margin-top:8px">${{trackHits.map(th => `<li><b>[${{th.region}}] ${{th.track}}</b> (${{th.grade}} — ${{th.unit}} ${{th.ref}}) · Depth: <code>${{th.depth}}</code></li>`).join('') || '<li style="color:var(--muted)">Not yet projected into a textbook unit</li>'}}</ul>
        </div>
        ${{itemHits.length ? `<div class="section"><h3>Diagnostic Probes (${{itemHits.length}})</h3>${{itemHits.map(it => `<div style="background:#0b1220;padding:10px;border-radius:8px;margin-bottom:8px"><div><b>${{it.item_id}}</b> (IRT b=${{it.difficulty_irt}})</div><p>${{it.i18n_stem[curLocale]}}</p>${{(it.options || []).map(o => `<div style="font-size:13px;margin:3px 0">${{o.is_correct ? '✅' : '❌'}} <b>${{o.key}}.</b> ${{o.content}} ${{o.misconception_id ? '<code>' + o.misconception_id + '</code>' : ''}}</div>`).join('')}}</div>`).join('')}}</div>` : ''}}
      `;
    }};

    document.getElementById('locale').addEventListener('change', e => {{ curLocale = e.target.value; renderList(); selectNode(curGuid); }});
    document.getElementById('search').addEventListener('input', renderList);
    modSel.addEventListener('change', renderList);
    trackSel.addEventListener('change', renderList);
    renderStats();
    renderList();
    if (curGuid) selectNode(curGuid);
  </script>
</body>
</html>
"""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(html, encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Analyze k12-math-kg, update manifest, and build explorer.")
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--check-only", action="store_true", help="Verify manifest matches current files without rewriting.")
    parser.add_argument("--explorer-out", type=Path, default=None, help="Path to write interactive HTML explorer.")
    args = parser.parse_args(argv)

    concepts, modules, tracks, items = load_graph(args.repo_root)
    metrics = compute_dag_metrics(concepts)
    manifest = build_manifest(args.repo_root, concepts, tracks, items, metrics)
    manifest_path = args.repo_root / "packages" / "kg-data" / "manifest.json"

    if args.check_only:
        if not manifest_path.exists():
            print("ERROR: manifest.json missing. Run analyze.py to generate it.")
            return 1
        existing = json.loads(manifest_path.read_text(encoding="utf-8"))
        if existing.get("files") != manifest["files"] or existing.get("summary") != manifest["summary"]:
            print("ERROR: manifest.json is stale. Run `python3 packages/kg-pipeline/analyze.py` to refresh.")
            return 1
        print("OK: manifest.json is up-to-date.")
        return 0

    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    explorer_path = args.explorer_out or (args.repo_root / "outputs" / "kg_explorer.html")
    generate_html_explorer(explorer_path, concepts, modules, tracks, items, metrics)

    # Print rich analytics report
    s = manifest["summary"]
    print("=== k12-math-kg Graph Analytics ===")
    print(f"Concepts: {s['total_concepts']} | Edges: {s['total_edges']} (hard={s['hard_edges']}, soft={s['soft_edges']})")
    print(f"Misconceptions: {s['total_misconceptions']} ({s['total_misconceptions']/max(1,s['total_concepts']):.2f}/concept)")
    print(f"Tracks: {s['total_tracks']} | Diagnostic Items: {s['total_diagnostic_items']} | Max DAG Depth: {s['max_dag_depth']}")
    print("\nTop 10 Highest-Leverage Foundational Nodes (by Transitive Downstream Reach):")
    ranked = sorted(
        concepts.values(),
        key=lambda c: (metrics[c["guid"]]["downstream_reach"], metrics[c["guid"]]["out_degree"]),
        reverse=True,
    )[:10]
    for i, c in enumerate(ranked, 1):
        m = metrics[c["guid"]]
        print(
            f"  {i:2d}. {c['guid']} ({c['i18n']['en-US']['title']} / {c['i18n']['zh-Hans']['title']}) "
            f"— direct={m['out_degree']}, reach={m['downstream_reach']}, depth={m['depth']}"
        )
    print(f"\nManifest updated: {manifest_path}")
    print(f"Interactive Explorer generated: {explorer_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
