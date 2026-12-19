/**
 * Graph lab browser runtime — model constants, icon glyphs, helpers, index, and state.
 */

export const RUNTIME_MODEL = String.raw`
  const DATA = JSON.parse(document.getElementById("pragma-data").textContent);
  const { graph, mermaid, diff, kindColors, typeColors } = DATA;
  const NS = "http://www.w3.org/2000/svg";

  const NODE_KINDS = [
    "service", "resource", "config_key", "flag", "dynamic_config",
    "contract", "pint_scope", "sri_resource", "chain_address", "event", "entrypoint",
  ];
  const EDGE_TYPES = ["calls", "consumes", "inherits", "shares_resource", "maps_to", "provides", "emits"];
  const KIND_WORD = {
    service: "service", resource: "resource", config_key: "config key", flag: "gate",
    dynamic_config: "variable", contract: "contract", pint_scope: "PINT scope",
    sri_resource: "SRI resource", chain_address: "chain address", event: "event", entrypoint: "entrypoint",
  };
  const KIND_PLURAL = {
    service: "services", resource: "resources", config_key: "config keys", flag: "gates",
    dynamic_config: "variables", contract: "contracts", pint_scope: "PINT scopes",
    sri_resource: "SRI resources", chain_address: "chain addresses", event: "events", entrypoint: "entrypoints",
  };
  const TYPE_WORD = {
    calls: "calls", consumes: "consumes", inherits: "inherits",
    shares_resource: "shares", maps_to: "maps to", provides: "provides", emits: "emits",
  };
  const KIND_ORDER = {
    entrypoint: 0, service: 1, event: 2, resource: 3, contract: 4, flag: 5, dynamic_config: 6, config_key: 7,
  };
  const ICON_PATHS = {
    service: '<rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/>',
    resource: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M 3 5v14a9 3 0 0 0 18 0V5"/><path d="M 3 12a9 3 0 0 0 18 0"/>',
    config_key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m 21 2-9.6 9.6"/><path d="m 15.5 7.5 3 3L22 7l-3-3"/>',
    secret: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M 7 11V7a5 5 0 0 1 10 0v4"/><circle cx="12" cy="16" r="1"/>',
    flag: '<path d="M 4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/>',
    dynamic_config: '<line x1="21" y1="4" x2="14" y2="4"/><line x1="10" y1="4" x2="3" y2="4"/><line x1="21" y1="12" x2="12" y2="12"/><line x1="8" y1="12" x2="3" y2="12"/><line x1="21" y1="20" x2="16" y2="20"/><line x1="12" y1="20" x2="3" y2="20"/><circle cx="12" cy="4" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="14" cy="20" r="2"/>',
    contract: '<path d="M 14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="m 10 13-2 2 2 2"/><path d="m 14 17 2-2-2-2"/>',
    event: '<circle cx="12" cy="12" r="2"/><path d="M 16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14"/>',
    entrypoint: '<path d="M 13 4h3a2 2 0 0 1 2 2v14"/><path d="M 2 20h3"/><path d="M 13 20h9"/><path d="M 10 12v.01"/><path d="M 13 4.562v16.157a1 1 0 0 1-1.242.97L5 20V5.562a2 2 0 0 1 1.515-1.94l4-1A2 2 0 0 1 13 4.561Z"/>',
    fold: '<path d="M 21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m 3.3 7 8.7 5 8.7-5"/><path d="M 12 22V12"/>',
    other: '<path d="M 10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M 14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  };

  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const asLabel = (w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : "");
  const trunc = (s, max) => (s.length > max ? s.slice(0, Math.max(1, max - 1)) + "…" : s);
  const f = (n) => n.toFixed(1);
  const cubicMid = (p0, c1, c2, p1) => 0.125 * p0 + 0.375 * c1 + 0.375 * c2 + 0.125 * p1;
  const append = (map, key, val) => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [val]);
    else list.push(val);
  };
  const dashOf = (type, via, provenance) => {
    if (via === "https") return "7 4";
    if (via === "queue") return "1.5 4";
    if (type === "inherits") return "5 3";
    if (provenance !== undefined && provenance !== "authored") return "2 4";
    return undefined;
  };
  const widthOf = (type) => (type === "calls" ? 1.8 : type === "consumes" ? 1.2 : 1.1);
  const elSvg = (tag, attrs) => {
    const el = document.createElementNS(NS, tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, String(v));
    return el;
  };

  const diffNodeMarks = new Map(Object.entries((diff && diff.nodes) || {}));
  const diffEdgeMarks = new Map(Object.entries((diff && diff.edges) || {}));
  const diffNodeFields = new Map(Object.entries((diff && diff.nodeFields) || {}));
  const diffEdgeFields = new Map(Object.entries((diff && diff.edgeFields) || {}));
  const diffTouchedNodes = new Set(diffNodeMarks.keys());
  for (const e of graph.edges) {
    if (diffEdgeMarks.has(e.id)) { diffTouchedNodes.add(e.from); diffTouchedNodes.add(e.to); }
  }

  function indexGraph(g) {
    const out = new Map(), inn = new Map(), nodes = new Map(), edges = new Map();
    for (const n of g.nodes) nodes.set(n.id, n);
    for (const e of g.edges) {
      edges.set(e.id, e);
      append(out, e.from, e);
      append(inn, e.to, e);
    }
    return { graph: g, nodes, edges, out, in: inn };
  }
  const idx = indexGraph(graph);
  const nameOf = (id) => idx.nodes.get(id)?.name || id;
  const presentKinds = NODE_KINDS.filter((k) => graph.nodes.some((n) => n.kind === k));
  const presentTypes = EDGE_TYPES.filter((t) => graph.edges.some((e) => e.type === t));

  const state = {
    root: null,
    dir: "both",
    depth: 2,
    layout: "bands",
    folding: true,
    diffOnly: Boolean(diff && diffTouchedNodes.size > 0),
    kinds: new Set(presentKinds.filter((k) => k !== "config_key" || presentKinds.length === 1 || (diff && [...diffNodeMarks.keys()].some((id) => idx.nodes.get(id)?.kind === "config_key")))),
    types: new Set(presentTypes),
    open: new Set(),
    query: "",
    selected: null,
    selectedEdge: null,
    hoveredNode: null,
    tab: diff ? "ask" : "inspector",
    ask: diff ? "diff" : "relies",
    filtersOpen: false,
    legendOpen: false,
    dark: false,
  };
  if (state.kinds.size === 0) for (const k of presentKinds) state.kinds.add(k);
`;
