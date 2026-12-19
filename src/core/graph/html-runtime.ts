/**
 * Combined standalone browser runtime for the interactive graph lab HTML explorer.
 */

import { RUNTIME_ASK } from "./html-lab/runtime-ask";
import { RUNTIME_ASIDE } from "./html-lab/runtime-aside";
import { RUNTIME_CANVAS } from "./html-lab/runtime-canvas";
import { RUNTIME_CONTROLS } from "./html-lab/runtime-controls";
import { RUNTIME_LAYOUT_BANDS } from "./html-lab/runtime-layout-bands";
import { RUNTIME_LAYOUT_WEB } from "./html-lab/runtime-layout-web";
import { RUNTIME_MODEL } from "./html-lab/runtime-model";
import { RUNTIME_SCENE } from "./html-lab/runtime-scene";

export const GRAPH_LAB_RUNTIME = [
  "(() => {",
  RUNTIME_MODEL,
  RUNTIME_SCENE,
  RUNTIME_LAYOUT_BANDS,
  RUNTIME_LAYOUT_WEB,
  RUNTIME_ASK,
  RUNTIME_CONTROLS,
  RUNTIME_ASIDE,
  RUNTIME_CANVAS,
  "})();",
].join("\n");
