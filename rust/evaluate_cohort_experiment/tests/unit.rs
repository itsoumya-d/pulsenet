use evaluate_cohort_experiment::*;

fn row(id: &str, variant: Option<&str>, converted: bool) -> Assignment {
    Assignment {
        customer_id: id.to_string(),
        variant: variant.map(str::to_string),
        converted,
    }
}

#[test]
fn normal_significant_positive_lift() {
    let mut rows = Vec::new();
    for i in 0..100 {
        rows.push(row(&format!("c-{i}"), Some("control"), i < 10));
        rows.push(row(&format!("t-{i}"), Some("treatment"), i < 30));
    }
    let res = evaluate_cohort_experiment(&rows, 0.05).expect("valid evaluation");
    assert_eq!(res.control.users, 100);
    assert_eq!(res.treatment.users, 100);
    assert!(res.significant);
    assert!(!res.sample_ratio_mismatch);
    assert!((res.absolute_lift - 0.2).abs() < 1e-9);
}

#[test]
fn empty_assignments_returns_neutral_result() {
    let res = evaluate_cohort_experiment(&[], 0.05).expect("empty allowed");
    assert_eq!(res.control.users, 0);
    assert_eq!(res.treatment.users, 0);
    assert_eq!(res.p_value, 1.0);
    assert!(!res.significant);
}

#[test]
fn invalid_customer_id_and_variant_are_refused() {
    assert_eq!(
        evaluate_cohort_experiment(&[row("  ", Some("control"), true)], 0.05),
        Err(CohortExperimentError::InvalidCustomerId)
    );
    assert_eq!(
        evaluate_cohort_experiment(&[row("u1", Some("holdout"), true)], 0.05),
        Err(CohortExperimentError::InvalidVariant("holdout".to_string()))
    );
}

#[test]
fn duplicate_customer_preserves_first_variant_and_or_conversion() {
    let rows = vec![
        row("dup-1", Some("control"), false),
        row("dup-1", Some("treatment"), true),
        row("t-1", Some("treatment"), false),
    ];
    let res = evaluate_cohort_experiment(&rows, 0.05).expect("dedup valid");
    assert_eq!(res.control.users, 1);
    assert_eq!(res.control.conversions, 1);
    assert_eq!(res.treatment.users, 1);
    assert_eq!(res.treatment.conversions, 0);
}

#[test]
fn zero_control_rate_sets_relative_lift_to_zero() {
    let rows = vec![
        row("c-1", Some("control"), false),
        row("t-1", Some("treatment"), true),
    ];
    let res = evaluate_cohort_experiment(&rows, 0.05).expect("zero control");
    assert_eq!(res.relative_lift, 0.0);
    assert_eq!(res.absolute_lift, 1.0);
}

#[test]
fn limit_srm_triggers_above_chi_square_threshold() {
    let mut rows = Vec::new();
    for i in 0..2 {
        rows.push(row(&format!("c-{i}"), Some("control"), true));
    }
    for i in 0..18 {
        rows.push(row(&format!("t-{i}"), Some("treatment"), true));
    }
    let res = evaluate_cohort_experiment(&rows, 0.05).expect("srm check");
    assert!(res.sample_ratio_mismatch);
}
