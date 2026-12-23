#!/usr/bin/env node
// PAIR-5: /clarus-link:reset takes Relay off this computer. It always exits 0 and says what it did.
import { homedir } from "node:os";
import { join } from "node:path";
import { uninstallHelper } from "./helper.mjs";
import { resetComputer } from "./lib.mjs";

const dir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
try {
  // HELPER-4: the helper goes with the pairing.
  uninstallHelper({ dir });
} catch {
  // It was not installed.
}
try {
  console.log(resetComputer(dir));
} catch (e) {
  console.log(`Nothing was changed: ${e instanceof Error ? e.message : String(e)}`);
}
