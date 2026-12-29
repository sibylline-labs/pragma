import { defineArchetype, defineEstate, defineService } from "./src/contracts/v2/define";

/** A developer tool: it owns no state, holds no keys and calls no service. */
export const DevTool = defineArchetype("DevTool", {
  summary: "Command-line tool and CI action with no state, vendors or keys of its own.",
  graph: { vendors: "none", owns: "none", keys: { allowCategories: [] } },
  overrides: { mode: "deny" },
});

export const estate = defineEstate({ name: "pragma", archetypes: [DevTool] });

export default defineService("pragma", { archetype: DevTool });
