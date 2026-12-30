//! Parity: the crate must agree with the original `evaluateCohortExperiment` on every case of `fixtures/evaluate_cohort_experiment.json`.
use serde_json::Value;

/// One case. `args` holds the arguments of the original function, in order.
/// An input that the crate refuses must give `Err`.
fn run_case(args: &[Value]) -> Result<Value, String> {
    let raw_rows = args
        .first()
        .and_then(Value::as_array)
        .ok_or("assignments")?;
    let alpha = args.get(1).and_then(Value::as_f64).unwrap_or(0.05);
    let mut assignments = Vec::with_capacity(raw_rows.len());
    for item in raw_rows {
        let customer_id = item["customerId"].as_str().ok_or("customerId")?.to_string();
        let variant = item
            .get("variant")
            .and_then(Value::as_str)
            .map(str::to_string);
        let converted = item
            .get("converted")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        assignments.push(evaluate_cohort_experiment::Assignment {
            customer_id,
            variant,
            converted,
        });
    }
    let a = evaluate_cohort_experiment::evaluate_cohort_experiment(&assignments, alpha)
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "control": {
            "users": a.control.users,
            "conversions": a.control.conversions,
            "conversionRate": a.control.conversion_rate,
        },
        "treatment": {
            "users": a.treatment.users,
            "conversions": a.treatment.conversions,
            "conversionRate": a.treatment.conversion_rate,
        },
        "absoluteLift": a.absolute_lift,
        "relativeLift": a.relative_lift,
        "zScore": a.z_score,
        "pValue": a.p_value,
        "significant": a.significant,
        "sampleRatioMismatch": a.sample_ratio_mismatch,
    }))
}

fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) if x.is_f64() || y.is_f64() => {
            match (x.as_f64(), y.as_f64()) {
                (Some(x), Some(y)) => (x - y).abs() <= 1e-9 * x.abs().max(y.abs()).max(1.0),
                _ => false,
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

#[test]
fn parity_with_the_original_on_every_case() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../fixtures/evaluate_cohort_experiment.json"
    );
    let text = std::fs::read_to_string(path).expect("the fixtures file");
    let data: Value = serde_json::from_str(&text).expect("valid JSON");
    let cases = data["cases"].as_array().expect("a list of cases");
    assert!(cases.len() >= 10, "only {} cases", cases.len());
    for case in cases {
        let args = case["args"].as_array().expect("a list of arguments");
        match (run_case(args), case.get("expected")) {
            (Ok(got), Some(want)) => {
                assert!(same(&got, want), "{}: got {got}, want {want}", case["name"])
            }
            (Err(_), None) => {}
            (got, want) => panic!("{}: got {got:?}, want {want:?}", case["name"]),
        }
    }
}
