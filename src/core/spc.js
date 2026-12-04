// Карта Шухарта для индивидуальных значений (X и скользящий размах).

export function controlChart(values) {
  const n = values.length;
  if (!n) return null;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { n, mean, sigma: null, ucl: null, lcl: null, signals: values.map(() => null) };

  let sum = 0;
  for (let i = 1; i < n; i++) sum += Math.abs(values[i] - values[i - 1]);
  const mrBar = sum / (n - 1);
  const sigma = mrBar / 1.128;
  const ucl = mean + 3 * sigma;
  const lcl = mean - 3 * sigma;

  // Критерии по ГОСТ Р ИСО 7870-2: выход за границы, серия 9, тренд 6
  const signals = values.map(() => null);
  const eps = 1e-9;
  let side = 0;
  let run = 0;
  let dir = 0;
  let trend = 1;
  for (let i = 0; i < n; i++) {
    const v = values[i];
    const s = v > mean + eps ? 1 : v < mean - eps ? -1 : 0;
    run = s !== 0 && s === side ? run + 1 : s !== 0 ? 1 : 0;
    side = s;

    if (i > 0) {
      const d = Math.sign(v - values[i - 1]);
      trend = d !== 0 && d === dir ? trend + 1 : d !== 0 ? 2 : 1;
      dir = d;
    }

    if (v > ucl + eps || v < lcl - eps) signals[i] = 'limit';
    else if (run >= 9) signals[i] = 'run';
    else if (trend >= 6) signals[i] = 'trend';
  }
  return { n, mean, sigma, ucl, lcl, signals };
}

export const SIGNAL_TEXT = {
  limit: 'Вне границ',
  run: 'Серия',
  trend: 'Тренд',
};
