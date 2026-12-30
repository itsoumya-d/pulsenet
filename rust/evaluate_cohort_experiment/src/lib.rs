//! Two-proportion cohort A/B experiment evaluator with SRM detection. The Rust version of `evaluateCohortExperiment` in `src/customer-cohort-experiment.ts`.
#![forbid(unsafe_code)]

use std::collections::HashMap;
use std::fmt;

/// Single customer assignment row for cohort experiment evaluation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Assignment {
    /// Non-empty unique customer identifier.
    pub customer_id: String,
    /// Optional variant label (`control` or `treatment`).
    pub variant: Option<String>,
    /// Whether the customer converted in this row.
    pub converted: bool,
}

/// Aggregated user and conversion totals for one experiment arm.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ArmSummary {
    /// Deduplicated user count in the arm.
    pub users: i64,
    /// Converted users in the arm.
    pub conversions: i64,
    /// Conversion rate (`conversions / users`, or `0.0` when empty).
    pub conversion_rate: f64,
}

/// Output metrics matching `ExperimentEvaluation` in TypeScript.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ExperimentEvaluation {
    /// Control arm summary.
    pub control: ArmSummary,
    /// Treatment arm summary.
    pub treatment: ArmSummary,
    /// Treatment minus control conversion rate.
    pub absolute_lift: f64,
    /// Relative lift over control (`0.0` when control rate is zero).
    pub relative_lift: f64,
    /// Pooled two-proportion z-score.
    pub z_score: f64,
    /// Two-sided normal p-value approximation.
    pub p_value: f64,
    /// True when `p_value < alpha`.
    pub significant: bool,
    /// True when chi-square SRM test exceeds `10.83` (for `total >= 20`).
    pub sample_ratio_mismatch: bool,
}

/// Errors returned on malformed experiment assignments or arithmetic overflow.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CohortExperimentError {
    /// Assignment had an empty or whitespace-only customer ID.
    InvalidCustomerId,
    /// Assignment had an unsupported variant string.
    InvalidVariant(String),
    /// Checked `i64` user or conversion counter overflowed.
    ArithmeticOverflow,
}

impl fmt::Display for CohortExperimentError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidCustomerId => write!(f, "Invalid customerId in assignment"),
            Self::InvalidVariant(v) => {
                write!(f, "Invalid variant \"{v}\": expected control or treatment")
            }
            Self::ArithmeticOverflow => write!(f, "checked i64 arithmetic overflow"),
        }
    }
}

impl std::error::Error for CohortExperimentError {}

#[derive(Clone, Copy)]
enum Variant {
    Control,
    Treatment,
}

fn two_sided_normal_p(z: f64) -> f64 {
    let ax = z.abs() / std::f64::consts::SQRT_2;
    let t = 1.0 / (1.0 + 0.327_591_1 * ax);
    let poly = ((((1.061_405_429 * t - 1.453_152_027) * t + 1.421_413_741) * t - 0.284_496_736)
        * t
        + 0.254_829_592)
        * t;
    let erf = 1.0 - poly * (-ax * ax).exp();
    (1.0 - erf).clamp(0.0, 1.0)
}

/// Evaluates control vs treatment conversion lift, significance, and SRM.
pub fn evaluate_cohort_experiment(
    assignments: &[Assignment],
    alpha: f64,
) -> Result<ExperimentEvaluation, CohortExperimentError> {
    let mut users: HashMap<&str, (Variant, bool)> = HashMap::new();
    for row in assignments {
        if row.customer_id.trim().is_empty() {
            return Err(CohortExperimentError::InvalidCustomerId);
        }
        let Some(ref raw_variant) = row.variant else {
            continue;
        };
        let variant = match raw_variant.as_str() {
            "control" => Variant::Control,
            "treatment" => Variant::Treatment,
            other => return Err(CohortExperimentError::InvalidVariant(other.to_string())),
        };
        users
            .entry(row.customer_id.as_str())
            .and_modify(|entry| {
                entry.1 = entry.1 || row.converted;
            })
            .or_insert((variant, row.converted));
    }

    let mut cu: i64 = 0;
    let mut cc: i64 = 0;
    let mut tu: i64 = 0;
    let mut tc: i64 = 0;
    for &(variant, converted) in users.values() {
        match variant {
            Variant::Control => {
                cu = cu
                    .checked_add(1)
                    .ok_or(CohortExperimentError::ArithmeticOverflow)?;
                if converted {
                    cc = cc
                        .checked_add(1)
                        .ok_or(CohortExperimentError::ArithmeticOverflow)?;
                }
            }
            Variant::Treatment => {
                tu = tu
                    .checked_add(1)
                    .ok_or(CohortExperimentError::ArithmeticOverflow)?;
                if converted {
                    tc = tc
                        .checked_add(1)
                        .ok_or(CohortExperimentError::ArithmeticOverflow)?;
                }
            }
        }
    }

    let cu_f = cu as f64;
    let cc_f = cc as f64;
    let tu_f = tu as f64;
    let tc_f = tc as f64;
    let cr = if cu > 0 { cc_f / cu_f } else { 0.0 };
    let tr = if tu > 0 { tc_f / tu_f } else { 0.0 };
    let abs_lift = tr - cr;
    let rel_lift = if cr > 0.0 { abs_lift / cr } else { 0.0 };

    let mut z_score = 0.0;
    let mut p_value = 1.0;
    let total = cu
        .checked_add(tu)
        .ok_or(CohortExperimentError::ArithmeticOverflow)?;
    if cu > 0 && tu > 0 {
        let total_f = total as f64;
        let pooled_c = cc
            .checked_add(tc)
            .ok_or(CohortExperimentError::ArithmeticOverflow)? as f64;
        let pooled = pooled_c / total_f;
        let se = (pooled * (1.0 - pooled) * (1.0 / cu_f + 1.0 / tu_f)).sqrt();
        if se > 0.0 {
            z_score = abs_lift / se;
            p_value = two_sided_normal_p(z_score);
        }
    }

    let total_f = total as f64;
    let chi2 = if total >= 20 {
        (cu_f - total_f / 2.0).powi(2) / (total_f / 4.0)
    } else {
        0.0
    };

    Ok(ExperimentEvaluation {
        control: ArmSummary {
            users: cu,
            conversions: cc,
            conversion_rate: cr,
        },
        treatment: ArmSummary {
            users: tu,
            conversions: tc,
            conversion_rate: tr,
        },
        absolute_lift: abs_lift,
        relative_lift: rel_lift,
        z_score,
        p_value,
        significant: p_value < alpha,
        sample_ratio_mismatch: chi2 > 10.83,
    })
}
