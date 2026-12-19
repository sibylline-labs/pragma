/**
 * Theme tokens (paper/night), categorical OKLCH palette, header, and filter bar CSS.
 * Pure (zero I/O, zero external assets).
 */

export const STYLES_CHROME = `
:root {
  --color-ground: #f5f2ee;
  --color-sunken: #f0ede8;
  --color-panel: #fdfcfb;
  --color-raised: #fdfcfb;
  --color-ink: #0a0a0a;
  --color-ink-2: rgb(10 10 10 / 0.72);
  --color-ink-3: rgb(10 10 10 / 0.6);
  --color-rule: rgb(10 10 10 / 0.3);
  --color-hairline: rgb(10 10 10 / 0.1);
  --color-hairline-strong: rgb(10 10 10 / 0.2);
  --color-gold: #1a6b3c;
  --color-danger: #b92d1b;
  --color-added: #15803d;
  --color-removed: #b92d1b;
  --color-changed: #b45309;
  --gl-l: 0.44;
  --font-sans: "DM Sans", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --font-serif: "Playfair Display", Georgia, Cambria, serif;
  --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color-scheme: light;
}

html[data-theme="dark"] {
  --color-ground: #0e1116;
  --color-sunken: #0a0c10;
  --color-panel: #151a21;
  --color-raised: #1b212a;
  --color-ink: #f5f2ee;
  --color-ink-2: rgb(245 242 238 / 0.82);
  --color-ink-3: rgb(245 242 238 / 0.66);
  --color-rule: rgb(245 242 238 / 0.34);
  --color-hairline: rgb(245 242 238 / 0.12);
  --color-hairline-strong: rgb(245 242 238 / 0.26);
  --color-gold: #8bc540;
  --color-danger: #ff8a66;
  --color-added: #4ade80;
  --color-removed: #ff8a66;
  --color-changed: #fbbf24;
  --gl-l: 0.8;
  color-scheme: dark;
}

.graph-lab {
  --gl-calls: oklch(var(--gl-l) 0.12 52);
  --gl-consumes: oklch(var(--gl-l) 0.12 248);
  --gl-inherits: oklch(calc(var(--gl-l) - 0.01) 0.13 305);
  --gl-shares: oklch(calc(var(--gl-l) - 0.01) 0.11 162);
  --gl-maps: oklch(calc(var(--gl-l) + 0.01) 0.15 22);
  --gl-provides: oklch(var(--gl-l) 0.11 128);
  --gl-emits: oklch(var(--gl-l) 0.14 345);
  --gl-service: oklch(var(--gl-l) 0.12 52);
  --gl-resource: oklch(calc(var(--gl-l) - 0.01) 0.09 205);
  --gl-key: oklch(calc(var(--gl-l) - 0.02) 0.015 72);
  --gl-secret: oklch(var(--gl-l) 0.12 78);
  --gl-flag: oklch(calc(var(--gl-l) - 0.01) 0.12 152);
  --gl-var: oklch(var(--gl-l) 0.12 248);
  --gl-entrypoint: oklch(calc(var(--gl-l) - 0.01) 0.13 278);
}

* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  font-family: var(--font-sans);
  background: var(--color-ground);
  color: var(--color-ink);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  -webkit-font-smoothing: antialiased;
}

.gl-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--color-hairline);
  background: var(--color-panel);
  z-index: 10;
}
.gl-title {
  font-family: var(--font-serif);
  font-size: 16px;
  font-weight: 600;
  margin: 0;
  white-space: nowrap;
  letter-spacing: -0.01em;
}
.gl-pill {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-ink-3);
  background: var(--color-sunken);
  border: 1px solid var(--color-hairline);
  padding: 3px 8px;
  border-radius: 999px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.gl-pill-diff { display: inline-flex; gap: 6px; align-items: center; }
.gl-diff-add { color: var(--color-added); font-weight: 600; }
.gl-diff-rem { color: var(--color-removed); font-weight: 600; }
.gl-diff-chg { color: var(--color-changed); font-weight: 600; }

.gl-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.gl-input, .gl-select {
  height: 28px;
  background: var(--color-sunken);
  color: var(--color-ink);
  border: 1px solid var(--color-hairline-strong);
  border-radius: 7px;
  padding: 0 9px;
  font-family: var(--font-sans);
  font-size: 12px;
}
.gl-input { width: 190px; }
.gl-input:focus, .gl-select:focus {
  outline: 1.5px solid var(--color-gold);
  outline-offset: -1px;
}
.gl-select { max-width: 190px; }

.gl-seg {
  display: inline-flex;
  border: 1px solid var(--color-hairline-strong);
  border-radius: 7px;
  background: var(--color-sunken);
  padding: 2px;
  gap: 1px;
}
.gl-seg button {
  border: 0;
  background: transparent;
  color: var(--color-ink-3);
  font-size: 11.5px;
  font-weight: 500;
  padding: 3px 8px;
  border-radius: 5px;
  cursor: pointer;
}
.gl-seg button:hover { color: var(--color-ink); }
.gl-seg button.active {
  background: var(--color-panel);
  color: var(--color-ink);
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.08);
}

.gl-btn {
  height: 28px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  background: var(--color-panel);
  color: var(--color-ink-2);
  border: 1px solid var(--color-hairline-strong);
  border-radius: 7px;
  padding: 0 9px;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.gl-btn:hover { color: var(--color-ink); border-color: var(--color-rule); }
.gl-btn.active {
  border-color: var(--color-gold);
  color: var(--color-gold);
  background: color-mix(in oklab, var(--color-gold) 10%, var(--color-panel));
}

.gl-filterbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 14px;
  padding: 6px 14px;
  border-bottom: 1px solid var(--color-hairline);
  background: var(--color-ground);
  font-size: 11.5px;
}
.gl-filterbar.hidden { display: none; }
.gl-filter-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.gl-filter-label {
  font-family: var(--font-mono);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--color-ink-3);
  margin-right: 2px;
}
.gl-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--color-hairline-strong);
  background: var(--color-panel);
  color: var(--color-ink-2);
  font-size: 11px;
  cursor: pointer;
  user-select: none;
}
.gl-chip.off { opacity: 0.42; background: transparent; }
.gl-chip-dot { width: 7px; height: 7px; border-radius: 999px; flex-shrink: 0; }
.gl-chip-count {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--color-ink-3);
  font-variant-numeric: tabular-nums;
}
`;
