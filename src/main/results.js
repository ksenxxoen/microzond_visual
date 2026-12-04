// Разбор файла измерений станка: строки вида "560= 1.334".

export function parseResult(text, min = 500, max = 650) {
  const values = {};
  let count = 0;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*[#P]?\s*(\d+)\s*=\s*([-+]?(?:\d+\.?\d*|\.\d+))\s*$/i);
    if (!m) continue;
    const id = Number(m[1]);
    if (id < min || id > max) continue;
    values[id] = Number(m[2]);
    count++;
  }
  return count ? values : null;
}
