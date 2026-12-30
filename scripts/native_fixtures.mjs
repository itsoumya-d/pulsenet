// Runs the original `evaluateCohortExperiment` of this repo and writes fixtures/evaluate_cohort_experiment.json.
// The Rust core in rust/evaluate_cohort_experiment must give the same answer for every case.
import { mkdirSync, writeFileSync } from "node:fs";
import * as original from "../src/customer-cohort-experiment.ts";

const evaluateCohortExperiment = original.evaluateCohortExperiment ?? original.default?.evaluateCohortExperiment;

function mkGroup(prefix, variant, total, converted) {
  const rows = [];
  for (let i = 0; i < total; i++) {
    rows.push({ customerId: `${prefix}-${i}`, variant, converted: i < converted });
  }
  return rows;
}

// Each case: ["short_name", [first argument, second argument, ...]].
const CASES = [
  ["normal_balanced_significant", [[...mkGroup("c", "control", 100, 10), ...mkGroup("t", "treatment", 100, 30)], 0.05]],
  ["normal_no_lift", [[...mkGroup("c", "control", 50, 10), ...mkGroup("t", "treatment", 50, 10)], 0.05]],
  ["normal_negative_lift", [[...mkGroup("c", "control", 80, 20), ...mkGroup("t", "treatment", 80, 8)], 0.05]],
  ["normal_strict_alpha", [[...mkGroup("c", "control", 40, 6), ...mkGroup("t", "treatment", 40, 14)], 0.01]],
  ["normal_ignores_unassigned", [[{ customerId: "u1" }, { customerId: "c1", variant: "control", converted: true }, { customerId: "t1", variant: "treatment", converted: false }], 0.05]],
  ["normal_srm_detected", [[...mkGroup("c", "control", 10, 2), ...mkGroup("t", "treatment", 40, 8)], 0.05]],
  ["empty_assignments", [[], 0.05]],
  ["zero_control_conversions", [[...mkGroup("c", "control", 10, 0), ...mkGroup("t", "treatment", 10, 5)], 0.05]],
  ["limit_srm_threshold_twenty", [[...mkGroup("c", "control", 2, 1), ...mkGroup("t", "treatment", 18, 9)], 0.05]],
  ["duplicate_user_keeps_first_variant_and_or_conversion", [[
    { customerId: "dup-1", variant: "control", converted: false },
    { customerId: "dup-1", variant: "treatment", converted: true },
    { customerId: "t-1", variant: "treatment", converted: false },
  ], 0.05]],
  ["invalid_blank_customer_id", [[{ customerId: "   ", variant: "control", converted: true }], 0.05]],
  ["invalid_variant_name", [[{ customerId: "bad-1", variant: "holdout", converted: true }], 0.05]],
];

// Calls the original function with the arguments of one case.
function call(args) {
  return evaluateCohortExperiment(...args);
}

const cases = CASES.map(([name, args]) => {
  const given = JSON.parse(JSON.stringify(args));
  try {
    return { name, args: given, expected: call(args) ?? null };
  } catch (error) {
    return { name, args: given, error: error.name };
  }
});
const data = { unit: "evaluate_cohort_experiment", source: "src/customer-cohort-experiment.ts:evaluateCohortExperiment", cases };
mkdirSync(new URL("../fixtures/", import.meta.url), { recursive: true });
writeFileSync(new URL("../fixtures/evaluate_cohort_experiment.json", import.meta.url), JSON.stringify(data, null, 2) + "\n");
process.stdout.write(`${cases.length} cases written to fixtures/evaluate_cohort_experiment.json\n`);
