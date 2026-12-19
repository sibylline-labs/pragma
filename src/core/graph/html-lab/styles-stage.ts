/**
 * Dot-grid canvas stage, minimap, zoom bar, legend, inspector, and Ask sidebar CSS.
 * Pure (zero I/O, zero external assets).
 */

export const STYLES_STAGE = `
.gl-main { flex: 1; min-height: 0; display: flex; }
.graph-lab-canvas {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  cursor: grab;
  touch-action: none;
  background:
    radial-gradient(circle at 1px 1px, var(--color-hairline) 1px, transparent 0) 0 0 / 22px 22px,
    var(--color-sunken);
}
.graph-lab-canvas:active { cursor: grabbing; }
.graph-lab-canvas > svg { display: block; width: 100%; height: 100%; user-select: none; }

.graph-lab-chip {
  translate: var(--chip-x) var(--chip-y);
  scale: calc(1 / max(1, var(--gl-k, 1)));
}

.gl-seam-tip {
  position: absolute;
  z-index: 20;
  pointer-events: none;
  max-width: 320px;
  border-radius: 10px;
  border: 1px solid var(--color-hairline-strong);
  background: var(--color-raised);
  padding: 8px 11px;
  font-size: 11.5px;
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.14);
}
.gl-seam-tip.hidden { display: none; }
.gl-seam-tip-title { font-weight: 500; color: var(--color-ink); }
.gl-seam-tip-meta { margin-top: 3px; color: var(--color-ink-3); }
.gl-seam-tip-site {
  margin-top: 3px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--color-ink-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gl-corner-br {
  position: absolute;
  right: 12px;
  bottom: 12px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  z-index: 5;
}
.gl-minimap {
  width: 168px;
  height: 108px;
  border-radius: 10px;
  border: 1px solid var(--color-hairline-strong);
  background: var(--color-panel);
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.08);
  cursor: crosshair;
  display: block;
}
.gl-zoom-bar {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  border-radius: 8px;
  border: 1px solid var(--color-hairline-strong);
  background: var(--color-panel);
  padding: 2px;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.08);
}
.gl-zoom-bar button {
  width: 26px;
  height: 24px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-ink-2);
  font-family: var(--font-mono);
  font-size: 12px;
  cursor: pointer;
}
.gl-zoom-bar button:hover { background: var(--color-sunken); color: var(--color-ink); }
.gl-zoom-pct {
  width: 42px;
  text-align: center;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-ink-3);
  font-variant-numeric: tabular-nums;
}

.gl-legend {
  position: absolute;
  left: 12px;
  bottom: 12px;
  border-radius: 10px;
  border: 1px solid var(--color-hairline-strong);
  background: var(--color-panel);
  color: var(--color-ink-3);
  font-size: 11px;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.08);
  z-index: 5;
  max-width: 250px;
}
.gl-legend-toggle {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 6px 11px;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}
.gl-legend-toggle:hover { color: var(--color-ink); }
.gl-legend-body { display: flex; flex-direction: column; gap: 4px; padding: 0 11px 10px; }
.gl-legend-body.hidden { display: none; }
.gl-legend-row { display: flex; align-items: center; gap: 8px; }
.gl-legend-hint { padding-top: 4px; opacity: 0.78; font-size: 10.5px; }

.gl-aside {
  width: 340px;
  flex-shrink: 0;
  border-left: 1px solid var(--color-hairline);
  background: var(--color-panel);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.gl-aside-tabs {
  display: flex;
  border-bottom: 1px solid var(--color-hairline);
  padding: 6px 10px;
  gap: 4px;
}
.gl-aside-tabs button {
  flex: 1;
  border: 1px solid transparent;
  background: transparent;
  color: var(--color-ink-3);
  font-size: 12px;
  font-weight: 500;
  padding: 5px 8px;
  border-radius: 7px;
  cursor: pointer;
}
.gl-aside-tabs button:hover { color: var(--color-ink); }
.gl-aside-tabs button.active {
  background: var(--color-sunken);
  color: var(--color-ink);
  border-color: var(--color-hairline);
}
.gl-aside-body { flex: 1; overflow: auto; padding: 12px 14px; font-size: 12.5px; }
.gl-aside h2 {
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
  margin: 14px 0 6px;
  color: var(--color-ink-3);
  text-transform: uppercase;
  letter-spacing: 0.07em;
}
.gl-aside h2:first-child { margin-top: 0; }
.gl-kv {
  display: grid;
  grid-template-columns: 88px 1fr;
  gap: 4px 8px;
  margin-bottom: 10px;
  word-break: break-word;
}
.gl-k { color: var(--color-ink-3); font-size: 11.5px; }
.gl-mono { font-family: var(--font-mono); font-size: 11px; }
.gl-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
  border: 1px solid var(--color-hairline-strong);
}
.gl-badge-added { color: var(--color-added); border-color: color-mix(in oklab, var(--color-added) 45%, transparent); background: color-mix(in oklab, var(--color-added) 10%, transparent); }
.gl-badge-removed { color: var(--color-removed); border-color: color-mix(in oklab, var(--color-removed) 45%, transparent); background: color-mix(in oklab, var(--color-removed) 10%, transparent); }
.gl-badge-changed { color: var(--color-changed); border-color: color-mix(in oklab, var(--color-changed) 45%, transparent); background: color-mix(in oklab, var(--color-changed) 10%, transparent); }

.gl-list { list-style: none; padding: 0; margin: 4px 0 10px; display: flex; flex-direction: column; gap: 4px; }
.gl-list li {
  padding: 6px 8px;
  border: 1px solid var(--color-hairline);
  border-radius: 7px;
  background: var(--color-sunken);
  font-size: 11.5px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.gl-list li:hover { border-color: var(--color-gold); }
.gl-list li.static { cursor: default; }
.gl-list li.static:hover { border-color: var(--color-hairline); }
.gl-list-meta { font-family: var(--font-mono); font-size: 10.5px; color: var(--color-ink-3); }
.gl-ask-btns { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 10px; }
.gl-ask-btn {
  border: 1px solid var(--color-hairline-strong);
  background: var(--color-sunken);
  color: var(--color-ink-2);
  border-radius: 999px;
  padding: 4px 9px;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}
.gl-ask-btn:hover { color: var(--color-ink); border-color: var(--color-rule); }
.gl-ask-btn.active { background: var(--color-gold); color: var(--color-ground); border-color: var(--color-gold); }
.gl-ask-summary { color: var(--color-ink-2); line-height: 1.45; margin: 0 0 10px; font-size: 12px; }
.gl-actions-row { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 10px; }
.gl-field-diff { display: flex; flex-direction: column; gap: 2px; font-family: var(--font-mono); font-size: 10.5px; }
.gl-field-name { font-weight: 600; color: var(--color-ink); }
.gl-field-old { color: var(--color-removed); }
.gl-field-new { color: var(--color-added); }

@media (max-width: 900px) {
  .gl-main { flex-direction: column; }
  .gl-aside { width: 100%; height: 42%; border-left: 0; border-top: 1px solid var(--color-hairline); }
  .gl-minimap { display: none; }
}
`;
