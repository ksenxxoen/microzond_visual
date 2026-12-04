// Карта Шухарта для индивидуальных значений (X и скользящий размах).

pub struct Chart {
    pub n: usize,
    pub mean: f64,
    pub sigma: Option<f64>,
    pub ucl: Option<f64>,
    pub lcl: Option<f64>,
    pub signals: Vec<Option<&'static str>>,
}

pub fn chart(values: &[f64]) -> Option<Chart> {
    let n = values.len();
    if n == 0 {
        return None;
    }
    let mean = values.iter().sum::<f64>() / n as f64;
    let mut signals = vec![None; n];
    if n < 2 {
        return Some(Chart { n, mean, sigma: None, ucl: None, lcl: None, signals });
    }
    let mr: f64 = values.windows(2).map(|w| (w[1] - w[0]).abs()).sum::<f64>() / (n - 1) as f64;
    let sigma = mr / 1.128;
    let (ucl, lcl) = (mean + 3.0 * sigma, mean - 3.0 * sigma);

    // Критерии по ГОСТ Р ИСО 7870-2: выход за границы, серия 9, тренд 6
    let eps = 1e-9;
    let (mut side, mut run, mut dir, mut trend) = (0i32, 0, 0i32, 1);
    for i in 0..n {
        let v = values[i];
        let s = if v > mean + eps { 1 } else if v < mean - eps { -1 } else { 0 };
        run = if s != 0 && s == side { run + 1 } else if s != 0 { 1 } else { 0 };
        side = s;
        if i > 0 {
            let d = if v > values[i - 1] { 1 } else if v < values[i - 1] { -1 } else { 0 };
            trend = if d != 0 && d == dir { trend + 1 } else if d != 0 { 2 } else { 1 };
            dir = d;
        }
        if v > ucl + eps || v < lcl - eps {
            signals[i] = Some("limit");
        } else if run >= 9 {
            signals[i] = Some("run");
        } else if trend >= 6 {
            signals[i] = Some("trend");
        }
    }
    Some(Chart { n, mean, sigma: Some(sigma), ucl: Some(ucl), lcl: Some(lcl), signals })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signals() {
        let mut base = vec![10.0, 10.1, 9.9, 10.05, 9.95, 10.1, 9.9, 10.0, 10.05, 9.95, 10.0, 10.1, 9.9, 10.0];
        base.push(11.0);
        assert_eq!(chart(&base).unwrap().signals[14], Some("limit"));
        let t = chart(&[10.0, 9.0, 10.0, 9.0, 10.0, 10.1, 10.2, 10.3, 10.4, 10.5]).unwrap();
        assert_eq!(t.signals[9], Some("trend"));
        assert!(chart(&[]).is_none());
        assert!(chart(&[1.0]).unwrap().ucl.is_none());
    }
}
