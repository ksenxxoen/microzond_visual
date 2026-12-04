// Разбор токарной программы EIA/ISO в список ходов по инструментам.
// Координаты: z в мм, r радиус в мм (X в программе диаметр).

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Rapid,
    Line,
    Arc,
}

#[derive(Clone, Copy, Debug)]
pub struct Move {
    pub kind: Kind,
    pub z1: f64,
    pub r1: f64,
    pub z2: f64,
    pub r2: f64,
    pub ccw: bool,
    pub cz: f64,
    pub cr: f64,
    pub rad: f64,
}

pub struct Section {
    pub tool: Option<u32>,
    pub comment: String,
    pub moves: Vec<Move>,
}

pub struct Program {
    pub name: String,
    pub sections: Vec<Section>,
}

fn mv(kind: Kind, z1: f64, r1: f64, z2: f64, r2: f64) -> Move {
    Move { kind, z1, r1, z2, r2, ccw: false, cz: 0.0, cr: 0.0, rad: 0.0 }
}

// Комментарии в скобках и код без них
fn split_line(raw: &str) -> (Vec<String>, String) {
    let mut comments = Vec::new();
    let mut code = String::new();
    let mut current: Option<String> = None;
    for c in raw.chars() {
        match (&mut current, c) {
            (None, '(') => current = Some(String::new()),
            (Some(text), ')') => {
                comments.push(text.trim().to_string());
                current = None;
            }
            (Some(text), _) => text.push(c),
            (None, _) => code.push(c),
        }
    }
    if let Some(p) = code.find(';') {
        code.truncate(p);
    }
    (comments, code.trim().to_uppercase())
}

// Слова вида буква и число: коды G отдельно, остальные по буквам
fn words(code: &str) -> (Vec<u32>, [Option<f64>; 26]) {
    let chars: Vec<char> = code.chars().collect();
    let mut gs = Vec::new();
    let mut w = [None; 26];
    let mut i = 0;
    while i < chars.len() {
        let letter = chars[i];
        i += 1;
        if !letter.is_ascii_uppercase() {
            continue;
        }
        while i < chars.len() && chars[i] == ' ' {
            i += 1;
        }
        let start = i;
        if i < chars.len() && (chars[i] == '-' || chars[i] == '+') {
            i += 1;
        }
        while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
            i += 1;
        }
        let text: String = chars[start..i].iter().collect();
        match text.parse::<f64>() {
            Ok(v) if letter == 'G' => gs.push(v as u32),
            Ok(v) => w[(letter as u8 - b'A') as usize] = Some(v),
            Err(_) => i = start,
        }
    }
    (gs, w)
}

pub fn parse(text: &str) -> Program {
    let mut sections: Vec<Section> = Vec::new();
    let mut name = String::new();
    let mut pending = String::new();
    let mut motion = 0u32;
    let mut cycle_z: Option<f64> = None;
    let (mut z, mut r) = (100.0f64, 100.0f64);
    let get = |w: &[Option<f64>; 26], c: char| w[(c as u8 - b'A') as usize];

    for raw in text.lines() {
        let (comments, code) = split_line(raw);
        let bytes = code.as_bytes();
        if name.is_empty() && bytes.len() > 1 && bytes[0] == b'O' && bytes[1].is_ascii_digit() {
            let num: String = code.chars().take_while(|c| *c == 'O' || c.is_ascii_digit()).collect();
            name = format!("{} {}", num, comments.first().cloned().unwrap_or_default()).trim().to_string();
            continue;
        }
        let comment = comments.iter().find(|c| c.chars().any(|ch| ch.is_alphanumeric())).cloned();
        if code.is_empty() {
            if let Some(c) = comment {
                pending = c;
            }
            continue;
        }

        let (gs, w) = words(&code);
        if let Some(t) = get(&w, 'T') {
            let t = t.trunc() as u32;
            let tool = if t >= 100 { t / 100 } else { t };
            sections.push(Section { tool: Some(tool), comment: comment.unwrap_or(std::mem::take(&mut pending)), moves: Vec::new() });
            pending.clear();
        }
        // Пауза, выход в ноль, задание координат: перемещений нет
        if gs.iter().any(|g| matches!(g, 4 | 28 | 50)) {
            continue;
        }
        for g in &gs {
            if *g <= 3 {
                motion = *g;
            }
            if *g == 80 {
                cycle_z = None;
            }
        }
        let cycle = gs.iter().any(|g| (81..=83).contains(g));

        let mut tz = z;
        let mut tr = r;
        if let Some(x) = get(&w, 'X') {
            tr = x / 2.0;
        }
        if let Some(u) = get(&w, 'U') {
            tr = r + u / 2.0;
        }
        if let (Some(v), false) = (get(&w, 'Z'), cycle) {
            tz = v;
        }
        if let Some(v) = get(&w, 'W') {
            tz = z + v;
        }

        if sections.is_empty() {
            sections.push(Section { tool: None, comment: String::new(), moves: Vec::new() });
        }
        let moves = &mut sections.last_mut().unwrap().moves;

        if cycle || (cycle_z.is_some() && get(&w, 'X').is_some()) {
            // Цикл сверления: подход по X, рабочий ход по Z, возврат
            if cycle {
                cycle_z = get(&w, 'Z').or(cycle_z);
            }
            if tr != r {
                moves.push(mv(Kind::Rapid, z, r, z, tr));
            }
            r = tr;
            if let Some(cz) = cycle_z {
                moves.push(mv(Kind::Line, z, r, cz, r));
            }
            continue;
        }
        if tz == z && tr == r {
            continue;
        }
        match motion {
            0 => moves.push(mv(Kind::Rapid, z, r, tz, tr)),
            1 => moves.push(mv(Kind::Line, z, r, tz, tr)),
            _ => {
                let ccw = motion == 3;
                let mut m = mv(Kind::Line, z, r, tz, tr);
                if let Some((cz, cr, rad)) = arc_center(z, r, tz, tr, ccw, get(&w, 'R'), get(&w, 'I'), get(&w, 'K')) {
                    m = Move { kind: Kind::Arc, ccw, cz, cr, rad, ..m };
                }
                moves.push(m);
            }
        }
        z = tz;
        r = tr;
    }
    Program { name, sections }
}

// Центр дуги в плоскости (z, r). G3 против часовой, центр слева от хода.
#[allow(clippy::too_many_arguments)]
fn arc_center(z1: f64, r1: f64, z2: f64, r2: f64, ccw: bool, rr: Option<f64>, i: Option<f64>, k: Option<f64>) -> Option<(f64, f64, f64)> {
    if i.is_some() || k.is_some() {
        let cz = z1 + k.unwrap_or(0.0);
        let cr = r1 + i.unwrap_or(0.0);
        return Some((cz, cr, (z1 - cz).hypot(r1 - cr)));
    }
    let rr = rr?;
    let (dz, dr) = (z2 - z1, r2 - r1);
    let chord = dz.hypot(dr);
    if chord < 1e-9 {
        return None;
    }
    let rad = rr.abs().max(chord / 2.0);
    let h = (rad * rad - chord * chord / 4.0).max(0.0).sqrt();
    let mut side = if ccw { 1.0 } else { -1.0 };
    if rr < 0.0 {
        side = -side;
    }
    Some(((z1 + z2) / 2.0 + side * h * -dr / chord, (r1 + r2) / 2.0 + side * h * dz / chord, rad))
}

// Дуга в ломаную с шагом не больше step
pub fn arc_points(m: &Move, step: f64) -> Vec<(f64, f64)> {
    let a1 = (m.r1 - m.cr).atan2(m.z1 - m.cz);
    let mut a2 = (m.r2 - m.cr).atan2(m.z2 - m.cz);
    let turn = 2.0 * std::f64::consts::PI;
    if m.ccw && a2 <= a1 {
        a2 += turn;
    }
    if !m.ccw && a2 >= a1 {
        a2 -= turn;
    }
    let n = (((a2 - a1).abs() * m.rad / step).ceil() as usize).max(2);
    let mut pts: Vec<(f64, f64)> = (0..=n)
        .map(|i| {
            let a = a1 + (a2 - a1) * i as f64 / n as f64;
            (m.cz + m.rad * a.cos(), m.cr + m.rad * a.sin())
        })
        .collect();
    pts[n] = (m.z2, m.r2);
    pts
}
