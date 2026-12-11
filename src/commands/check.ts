export {
  findStaleReferences,
  removeStaleReferences,
  runStaleCheck,
  runStaleFix,
  formatStaleReport,
} from "../session/stale-references.js";
export type {
  StaleReference,
  StaleCheckResult,
  StaleFixResult,
  StaleCheckOptions,
  StaleFixOptions,
} from "../session/stale-references.js";
