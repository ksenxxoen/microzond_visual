// Ядро программы: расчеты и проверка лицензии в одном модуле.
// Без действующей лицензии расчеты не выполняются.
mod fingerprint;
mod gcode;
mod guard;
mod sim;
mod spc;

use napi::{Error, Result};
use napi_derive::napi;
use serde_json::json;

fn denied() -> Error {
    Error::from_reason("license")
}

#[napi]
pub fn license_status(base: String) -> String {
    let s = guard::status(&base);
    json!({
        "valid": s.valid,
        "kind": s.kind,
        "customer": s.customer,
        "plan": s.plan,
        "maxParts": s.max_parts,
        "maxMachines": s.max_machines,
        "pcs": s.pcs,
        "expires": s.expires,
        "daysLeft": s.days_left,
        "reason": s.reason,
        "code": s.code,
    })
    .to_string()
}

#[napi]
pub fn license_refresh() {
    guard::refresh();
}

// Модель детали по тексту программы. machine: номер станка по порядку с 1.
#[napi]
pub fn build_model(base: String, machine: u32, text: String) -> Result<String> {
    if !guard::allowed(&base, machine, 0) {
        return Err(denied());
    }
    let program = gcode::parse(&text);
    let out = match sim::simulate(&program) {
        None => json!({ "name": program.name, "profile": null }),
        Some(m) => json!({
            "name": program.name,
            "profile": m.profile.iter().map(|p| [p.0, p.1]).collect::<Vec<_>>(),
            "length": m.length,
            "maxDia": m.max_dia,
            "warnings": m.warnings,
        }),
    };
    Ok(out.to_string())
}

// Карта Шухарта по ряду значений
#[napi]
pub fn chart_stats(base: String, machine: u32, values: Vec<f64>) -> Result<String> {
    if !guard::allowed(&base, machine, values.len()) {
        return Err(denied());
    }
    let out = match spc::chart(&values) {
        None => json!(null),
        Some(c) => json!({
            "n": c.n,
            "mean": c.mean,
            "sigma": c.sigma,
            "ucl": c.ucl,
            "lcl": c.lcl,
            "signals": c.signals,
        }),
    };
    Ok(out.to_string())
}
