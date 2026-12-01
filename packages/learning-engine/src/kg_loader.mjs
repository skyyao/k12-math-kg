import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_KG_DATA_DIR = path.resolve(__dirname, '../../kg-data');

function listJsonFilesRecursive(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listJsonFilesRecursive(full));
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      out.push(full);
    }
  }
  return out.sort();
}

/**
 * Load and index the complete k12-math-kg repository (core modules, tracks,
 * Eedi diagnostic items, and 4-locale terminology glossary).
 *
 * @param {string} [dataDir]
 */
export function loadKnowledgeGraph(dataDir = DEFAULT_KG_DATA_DIR) {
  const coreFiles = listJsonFilesRecursive(path.join(dataDir, 'core'));
  const trackFiles = listJsonFilesRecursive(path.join(dataDir, 'tracks'));
  const itemFiles = listJsonFilesRecursive(path.join(dataDir, 'diagnostic_items'));
  const glossaryPath = path.join(dataDir, 'terminology', 'math_glossary_4locale.json');

  const modules = [];
  const conceptsByGuid = new Map();
  const misconceptionsById = new Map();
  const prereqsOf = new Map();
  const dependentsOf = new Map();

  for (const fp of coreFiles) {
    const mod = JSON.parse(fs.readFileSync(fp, 'utf8'));
    modules.push({
      module_id: mod.module_id,
      domain: mod.domain,
      version: mod.version,
      i18n_title: mod.i18n_title,
      concept_guids: mod.concepts.map((c) => c.guid),
    });
    for (const c of mod.concepts) {
      const enriched = { ...c, module_id: mod.module_id };
      conceptsByGuid.set(c.guid, enriched);
      prereqsOf.set(c.guid, c.prerequisites || []);
      if (!dependentsOf.has(c.guid)) dependentsOf.set(c.guid, []);
      for (const m of c.misconceptions || []) {
        misconceptionsById.set(m.misconception_id, {
          ...m,
          concept_guid: c.guid,
          module_id: mod.module_id,
        });
      }
    }
  }

  for (const [guid, edges] of prereqsOf.entries()) {
    for (const e of edges) {
      if (!dependentsOf.has(e.target_guid)) dependentsOf.set(e.target_guid, []);
      dependentsOf.get(e.target_guid).push({
        guid,
        strength: e.strength,
        encompassing_weight: e.encompassing_weight,
      });
    }
  }

  // Compute DAG topological depth (0 for roots)
  const depthOf = new Map();
  function computeDepth(guid, visiting = new Set()) {
    if (depthOf.has(guid)) return depthOf.get(guid);
    if (visiting.has(guid)) return 0;
    visiting.add(guid);
    const edges = prereqsOf.get(guid) || [];
    let d = 0;
    for (const e of edges) {
      if (conceptsByGuid.has(e.target_guid)) {
        d = Math.max(d, computeDepth(e.target_guid, visiting) + 1);
      }
    }
    visiting.delete(guid);
    depthOf.set(guid, d);
    return d;
  }
  for (const guid of conceptsByGuid.keys()) computeDepth(guid);

  // Compute transitive downstream reach (pedagogical leverage score)
  const reachOf = new Map();
  for (const guid of conceptsByGuid.keys()) {
    const visited = new Set();
    const stack = [guid];
    while (stack.length) {
      const curr = stack.pop();
      for (const dep of dependentsOf.get(curr) || []) {
        if (!visited.has(dep.guid)) {
          visited.add(dep.guid);
          stack.push(dep.guid);
        }
      }
    }
    reachOf.set(guid, visited.size);
  }

  // Load tracks
  const tracksById = new Map();
  const tracks = [];
  for (const fp of trackFiles) {
    const tr = JSON.parse(fs.readFileSync(fp, 'utf8'));
    tracksById.set(tr.track_id, tr);
    tracks.push(tr);
  }

  // Load diagnostic items
  const itemsById = new Map();
  const itemsByConcept = new Map();
  const items = [];
  for (const fp of itemFiles) {
    const bank = JSON.parse(fs.readFileSync(fp, 'utf8'));
    for (const item of bank.items || []) {
      const enriched = { ...item, bank_id: bank.bank_id };
      itemsById.set(item.item_id, enriched);
      items.push(enriched);
      if (!itemsByConcept.has(item.concept_guid)) {
        itemsByConcept.set(item.concept_guid, []);
      }
      itemsByConcept.get(item.concept_guid).push(enriched);
    }
  }

  const glossary = fs.existsSync(glossaryPath)
    ? JSON.parse(fs.readFileSync(glossaryPath, 'utf8')).entries || []
    : [];

  function getTrackConcepts(trackId) {
    const tr = tracksById.get(trackId);
    if (!tr) return [];
    const seen = new Set();
    const ordered = [];
    for (const u of tr.units || []) {
      for (const cm of u.concept_mappings || []) {
        if (!seen.has(cm.concept_guid) && conceptsByGuid.has(cm.concept_guid)) {
          seen.add(cm.concept_guid);
          ordered.push({
            ...cm,
            unit_id: u.unit_id,
            unit_title: u.i18n_title,
            grade_band: u.grade_band,
            term: u.term,
            sequence_order: u.sequence_order,
          });
        }
      }
    }
    return ordered;
  }

  function getHardPrerequisites(guid) {
    return (prereqsOf.get(guid) || []).filter((e) => e.strength === 'hard');
  }

  function getAncestors(guid, hardOnly = false) {
    const visited = new Set();
    const queue = [guid];
    while (queue.length) {
      const curr = queue.shift();
      for (const e of prereqsOf.get(curr) || []) {
        if (hardOnly && e.strength !== 'hard') continue;
        if (!visited.has(e.target_guid) && conceptsByGuid.has(e.target_guid)) {
          visited.add(e.target_guid);
          queue.push(e.target_guid);
        }
      }
    }
    return Array.from(visited);
  }

  return {
    modules,
    conceptsByGuid,
    misconceptionsById,
    prereqsOf,
    dependentsOf,
    depthOf,
    reachOf,
    tracks,
    tracksById,
    items,
    itemsById,
    itemsByConcept,
    glossary,
    getTrackConcepts,
    getHardPrerequisites,
    getAncestors,
  };
}
