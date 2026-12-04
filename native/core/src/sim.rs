// Симуляция съема материала на токарном станке.
// Деталь хранится как два массива по оси Z: наружный и внутренний радиус.
use crate::gcode::{arc_points, Kind, Move, Program, Section};

const INNER_WORDS: [&str; 4] = ["RASTOCH", "РАСТОЧ", "BORING", "ВНУТР"];
const DRILL_WORDS: [&str; 3] = ["SVERL", "СВЕРЛ", "DRILL"];
const GROOVE_WORDS: [&str; 6] = ["OTREZ", "ОТРЕЗ", "KANAV", "КАНАВ", "GROOV", "CUT"];
const DZ: f64 = 0.02;

#[derive(Clone, Copy, PartialEq)]
enum Tool {
    Outer,
    Inner,
    Drill,
}

pub struct Model {
    pub profile: Vec<(f64, f64)>,
    pub length: f64,
    pub max_dia: f64,
    pub warnings: Vec<String>,
    #[allow(dead_code)]
    pub kinds: Vec<&'static str>,
}

fn has(comment: &str, list: &[&str]) -> bool {
    let up = comment.to_uppercase();
    list.iter().any(|w| up.contains(w))
}

// Число после буквы в комментарии, например D20 или H3
fn number_after(comment: &str, letter: char) -> Option<f64> {
    let chars: Vec<char> = comment.to_uppercase().chars().collect();
    for i in 0..chars.len() {
        if chars[i] != letter {
            continue;
        }
        let mut j = i + 1;
        while j < chars.len() && chars[j] == ' ' {
            j += 1;
        }
        if let Some(v) = number_at(&chars, j) {
            return Some(v);
        }
    }
    None
}

fn number_at(chars: &[char], start: usize) -> Option<f64> {
    let mut end = start;
    while end < chars.len() && (chars[end].is_ascii_digit() || chars[end] == '.') {
        end += 1;
    }
    let text: String = chars[start..end].iter().collect();
    text.trim_end_matches('.').parse().ok()
}

fn tool_diameter(comment: &str) -> f64 {
    if let Some(v) = number_after(comment, 'D') {
        return v;
    }
    let chars: Vec<char> = comment.chars().collect();
    (0..chars.len()).filter(|&i| chars[i].is_ascii_digit()).find_map(|i| number_at(&chars, i)).unwrap_or(0.0)
}

pub fn simulate(program: &Program) -> Option<Model> {
    let cuts = |s: &Section| -> Vec<Move> { s.moves.iter().filter(|m| m.kind != Kind::Rapid).copied().collect() };
    let all: Vec<Move> = program.sections.iter().flat_map(cuts).collect();
    if all.is_empty() {
        return None;
    }
    let mut z_min = 0.0f64;
    let mut stock = 0.0f64;
    for m in &all {
        z_min = z_min.min(m.z1).min(m.z2);
        stock = stock.max(m.r1).max(m.r2);
    }
    let n = ((-z_min + 6.0) / DZ).ceil() as usize + 1;
    let mut rout = vec![stock; n];
    let mut rin = vec![0.0f64; n];
    let idx = |z: f64| ((-z / DZ).round().max(0.0) as usize).min(n - 1);

    let mut warnings = Vec::new();
    let mut kinds = Vec::new();
    let mut z_cut: Option<f64> = None;

    for s in &program.sections {
        let sc = cuts(s);
        if sc.is_empty() {
            continue;
        }
        let kind = classify(s, &sc, &rin, &rout, &idx);
        kinds.push(match kind {
            Tool::Outer => "outer",
            Tool::Inner => "inner",
            Tool::Drill => "drill",
        });

        if kind == Tool::Drill {
            let d = tool_diameter(&s.comment);
            if d <= 0.0 {
                warnings.push(format!("Инструмент T{}: не найден диаметр в комментарии", s.tool.unwrap_or(0)));
                continue;
            }
            let cone = if has(&s.comment, &DRILL_WORDS) { d / 2.0 / 59f64.to_radians().tan() } else { 0.0 };
            let tip = sc.iter().fold(0.0f64, |a, m| a.min(m.z1).min(m.z2));
            for i in 0..=idx(tip) {
                let up = -(i as f64) * DZ - tip;
                let rr = if cone > 0.0 && up < cone { d / 2.0 * up / cone } else { d / 2.0 };
                if rr > rin[i] {
                    rin[i] = rr;
                }
            }
            continue;
        }

        let width = if kind == Tool::Outer && has(&s.comment, &GROOVE_WORDS) { number_after(&s.comment, 'H').unwrap_or(0.0) } else { 0.0 };
        let band = (width / DZ).round() as usize;
        let mut plunge: Option<(f64, f64)> = None;

        for m in &sc {
            let radial = m.kind == Kind::Line && (m.z1 - m.z2).abs() < 1e-6 && m.r2 < m.r1;
            let i0 = idx(m.z1);
            let through = kind == Tool::Outer && radial && m.r2 <= rin[i0] + 0.01;
            // Подрезка торца: снять все перед резцом
            if through && m.z1 >= -3.0 && m.z1 <= 0.0 {
                for v in rout.iter_mut().take(i0) {
                    *v = v.min(m.r2.max(0.0));
                }
                continue;
            }
            let pts = if m.kind == Kind::Arc { arc_points(m, DZ / 2.0) } else { vec![(m.z1, m.r1), (m.z2, m.r2)] };
            for k in 1..pts.len() {
                cut_line(pts[k - 1], pts[k], kind, n, &mut |i, rr| {
                    if kind == Tool::Inner {
                        if rr > rin[i] {
                            rin[i] = rr;
                        }
                        return;
                    }
                    let v = rr.max(0.0);
                    for j in i..=(i + band).min(n - 1) {
                        if v < rout[j] {
                            rout[j] = v;
                        }
                    }
                });
            }
            let deep = through || (kind == Tool::Outer && radial && m.r2 < 3.0);
            if deep && m.z1 < -3.0 && plunge.map_or(true, |p| m.r2 < p.1) {
                plunge = Some((m.z1, m.r2));
            }
        }
        z_cut = plunge.map(|p| p.0);
    }

    // Плоскость торца берем по соседнему узлу
    rout[0] = rout[1];
    rin[0] = rin[1];

    // Конец детали: отрезка последним инструментом или конец обработки
    let z_end = z_cut.unwrap_or(z_min);
    let last = (((-z_end / DZ - 1e-6).ceil() as usize).saturating_sub(1)).max(1);
    let mut outer = Vec::new();
    let mut inner = Vec::new();
    let mut max_r = 0.0f64;
    for i in 0..=last {
        outer.push((-(i as f64) * DZ, rout[i]));
        inner.push((-(i as f64) * DZ, rin[i].min(rout[i])));
        max_r = max_r.max(rout[i]);
    }
    outer.push((z_end, rout[last]));
    inner.push((z_end, rin[last].min(rout[last])));

    let mut profile = simplify(&outer, 0.02);
    let mut back = simplify(&inner, 0.02);
    back.reverse();
    profile.extend(back);
    let len = profile.len();
    let profile: Vec<(f64, f64)> = (0..len)
        .filter(|&i| {
            let (p, q) = (profile[i], profile[(i + len - 1) % len]);
            (p.0 - q.0).hypot(p.1 - q.1) > 1e-6
        })
        .map(|i| profile[i])
        .collect();

    if z_cut.is_none() {
        warnings.push("Отрезка не найдена, длина взята по концу обработки".to_string());
    }
    Some(Model { profile, length: -z_end, max_dia: 2.0 * max_r, warnings, kinds })
}

fn classify(s: &Section, cuts: &[Move], rin: &[f64], rout: &[f64], idx: &dyn Fn(f64) -> usize) -> Tool {
    if cuts.iter().all(|m| m.r1.abs() < 0.01 && m.r2.abs() < 0.01) {
        return Tool::Drill;
    }
    if has(&s.comment, &INNER_WORDS) {
        return Tool::Inner;
    }
    let m = &cuts[0];
    let i = idx(m.z1.min(-0.1));
    if m.r1 >= rout[i] || rin[i] <= 0.0 {
        return Tool::Outer;
    }
    if m.r1 <= rin[i] || m.r1 - rin[i] < rout[i] - m.r1 {
        return Tool::Inner;
    }
    Tool::Outer
}

// Отрезок хода: для каждого узла сетки по Z найти радиус резца
fn cut_line(a: (f64, f64), b: (f64, f64), kind: Tool, n: usize, apply: &mut dyn FnMut(usize, f64)) {
    let z_hi = a.0.max(b.0).min(0.0);
    let z_lo = a.0.min(b.0);
    if z_lo > 0.0 {
        return;
    }
    let pick = if kind == Tool::Inner { a.1.max(b.1) } else { a.1.min(b.1) };
    let i1 = (-z_hi / DZ - 1e-9).ceil().max(0.0) as usize;
    let i2 = ((-z_lo / DZ + 1e-9).floor() as usize).min(n - 1);
    if (a.0 - b.0).abs() < 1e-9 || i1 > i2 {
        apply(((-z_lo / DZ).round() as usize).min(n - 1), pick);
        return;
    }
    for i in i1..=i2 {
        let t = ((-(i as f64) * DZ - a.0) / (b.0 - a.0)).clamp(0.0, 1.0);
        apply(i, a.1 + (b.1 - a.1) * t);
    }
}

// Упрощение ломаной, алгоритм Дугласа-Пекера
fn simplify(pts: &[(f64, f64)], tol: f64) -> Vec<(f64, f64)> {
    let mut keep = vec![false; pts.len()];
    keep[0] = true;
    keep[pts.len() - 1] = true;
    let mut stack = vec![(0usize, pts.len() - 1)];
    while let Some((a, b)) = stack.pop() {
        let (az, ar) = pts[a];
        let (dz, dr) = (pts[b].0 - az, pts[b].1 - ar);
        let len = dz.hypot(dr).max(1e-12);
        let mut worst = 0.0;
        let mut at = a;
        for (i, p) in pts.iter().enumerate().take(b).skip(a + 1) {
            let d = ((p.0 - az) * dr - (p.1 - ar) * dz).abs() / len;
            if d > worst {
                worst = d;
                at = i;
            }
        }
        if worst > tol {
            keep[at] = true;
            stack.push((a, at));
            stack.push((at, b));
        }
    }
    pts.iter().zip(keep).filter(|(_, k)| *k).map(|(p, _)| *p).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gcode::parse;

    const EIA: &str = include_str!("../../../examples/Prog/O25.EIA");

    // Радиус профиля на заданном Z, наружный или внутренний
    fn radius_at(profile: &[(f64, f64)], z: f64, outer: bool) -> f64 {
        let n = profile.len();
        let hits = (0..n).filter_map(|i| {
            let (a, b) = (profile[i], profile[(i + 1) % n]);
            if (a.0 - z) * (b.0 - z) > 0.0 || a.0 == b.0 {
                return None;
            }
            Some(a.1 + (b.1 - a.1) * (z - a.0) / (b.0 - a.0))
        });
        if outer { hits.fold(f64::MIN, f64::max) } else { hits.fold(f64::MAX, f64::min) }
    }

    #[test]
    fn program_sections() {
        let p = parse(EIA);
        assert!(p.name.starts_with("O25 SP248-87"));
        let tools: Vec<u32> = p.sections.iter().map(|s| s.tool.unwrap()).collect();
        assert_eq!(tools, [12, 10, 5, 12, 6, 6, 12, 2, 3]);
        assert_eq!(p.sections[1].comment, "SVERLO D20");
    }

    #[test]
    fn part_shape() {
        let m = simulate(&parse(EIA)).unwrap();
        assert_eq!(m.kinds, ["outer", "drill", "drill", "outer", "inner", "inner", "outer", "outer", "outer"]);
        assert!((m.length - 81.9).abs() < 1e-9);
        assert!((m.max_dia - 44.0).abs() < 0.05);
        let near = |a: f64, b: f64| assert!((a - b).abs() < 0.05, "{a} != {b}");
        near(radius_at(&m.profile, -10.0, true), 22.0);
        near(radius_at(&m.profile, -10.0, false), 21.0);
        near(radius_at(&m.profile, -65.0, true), 5.0);
        near(radius_at(&m.profile, -65.0, false), 0.0);
        near(radius_at(&m.profile, -80.0, true), 19.5);
        near(radius_at(&m.profile, -43.0, true), 16.0);
        assert!(m.warnings.is_empty());
    }
}
