---
name: pulsenet
description: Run PulseNet's telemetry verification, lakehouse validation, governance audit, fault-tolerant ETL, and approval-gated payload repair workflow from an AI coding agent without reading source files.
---

# PulseNet Agent Skill

Use this skill whenever an AI coding agent (Claude Code, Codex, or Cursor) needs to inspect, validate, audit, transform, or safely repair privacy-preserving analytics payloads and lakehouse batches using PulseNet. Every CLI command delegates directly to compiled PulseNet modules, enforces row conservation (`rows_in === rows_out + rows_rejected`), prints timing (`duration_ms`), and stops for explicit human approval (`--approve`) before modifying any files on disk.

## Steps

1. **Inspect the input fixture (read-only):** Run `node scripts/pulsenet-agent.mjs inspect --input <fixture.json>` to detect payload vs batch mode and capture baseline row counts without touching disk. Good result: exit `0` with `"command": "inspect"`, `"rows_in"`, `"rows_out"`, `"rows_rejected": 0`, `"dry_run": true`, and `"duration_ms"`.
2. **Verify payload compliance against `rubric.json` (read-only):** Run `node scripts/pulsenet-agent.mjs verify --input <fixture.json> --rubric rubric.json` to score all 5 rubric checks (`app_id_format`, `required_containers`, `numeric_bounds`, `period_bounds`, `telemetry_semantics`). Good result: exit `0` with `"score"` (0–100), `"passed"`, `"failing_checks"`, and exact `"rows_in": 1` (`"rows_out": 1` if valid, `"rows_rejected": 1` if invalid).
3. **Audit lakehouse quality and governance (read-only):** Run `node scripts/pulsenet-agent.mjs audit --input <batch.json>` to validate `not_null`/`range`/`regex` rules and check lineage metadata, PII redaction, retention bounds, and cohort parity. Good result: exit `0` with `"rows_in": rows_out + rows_rejected`, `"controls_passed"`, `"controls_total"`, `"parity_ratio"`, and `"governance_passed"`.
4. **Run fault-tolerant ETL stage with dead-letter isolation (read-only preview):** Run `node scripts/pulsenet-agent.mjs etl --input <batch.json>` to execute the checkpointed pipeline over valid and poison rows with zero disk writes. Good result: exit `0` with `"status": "completed"`, `"rows_in" === "rows_out" + "rows_rejected"`, `"dead_letters"`, and `"dry_run": true`.
5. **Preview repairs and stop for human approval (no file changes):** Run `node scripts/pulsenet-agent.mjs repair --input <fixture.json> --out <repaired.json> --ledger <ledger.jsonl>` without `--approve` to inspect `score_before -> score_after` and planned file targets. Good result: exit `0` with `"dry_run": true`, `"requires_approval": true`, and `"APPROVAL REQUIRED: pass --approve to write repaired output and append repair ledger."`; pause for human confirmation before Step 6.
6. **Apply approved repair and verify repository checks:** After explicit human approval, run `node scripts/pulsenet-agent.mjs repair --input <fixture.json> --out <repaired.json> --ledger <ledger.jsonl> --approve` followed by `npm run typecheck && npm run build && npm test`. Good result: exit `0`, `"score_after": 100`, `"rows_out": 1`, `"rows_rejected": 0`, idempotent on repeat runs, and `0` test failures.
