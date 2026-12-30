# Notes: evaluate_cohort_experiment

Evaluates control versus treatment cohort assignments using pooled two-proportion z-tests, significance checks, and chi-square sample ratio mismatch (SRM) detection without external runtime dependencies.

## Design decisions

1. **First-variant deduplication with logical-OR conversion**: A `HashMap<&str, (Variant, bool)>` keeps the earliest assigned variant per `customer_id` while preserving any conversion event so duplicate logs never skew arm sizes or drop conversions.
2. **Checked `i64` arm counters**: User and conversion counts use `checked_add` and return `CohortExperimentError::ArithmeticOverflow` on overflow rather than wrapping silently.
3. **Standard-library normal approximation**: The two-sided p-value uses the same Abramowitz-Stegun polynomial `erf` approximation as the TypeScript implementation so parity matches within `1e-9` using zero crates beyond `std`.

## Interviewer questions

1. Q: How do you ensure duplicate customer rows cannot bias an experiment?
   A: Assignments are keyed by `customer_id`; repeated rows retain the first valid variant and OR the `converted` flag, preventing variant switching and double-counting.
2. Q: Why guard SRM only when total users reach 20?
   A: Below 20 users the chi-square approximation is noisy, so `sample_ratio_mismatch` stays false below that cutoff to mirror the TypeScript implementation and avoid false alarms on tiny cohorts.
3. Q: How is parity verified against TypeScript?
   A: `scripts/native_fixtures.mjs` runs `evaluateCohortExperiment` across 12 normal, boundary, duplicate, and invalid cases to generate `fixtures/evaluate_cohort_experiment.json`, which `tests/parity.rs` replays in Rust.
