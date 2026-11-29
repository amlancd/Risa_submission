// Small SVG chart builders. Each returns an SVG string. Hover text travels in data-tip
// attributes and is shown by the single tooltip handler in app.js.
// Colour roles follow one rule each: campaign identity = fixed categorical slot per campaign,
// a single measure = the first slot, targets and references = neutral ink.

export const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const OTHER = '#8a93a6';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nf = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

// Colour follows the campaign, never its rank: slot = position in the stable campaign list.
export function campaignColor(campaigns, id) {
  const i = campaigns.findIndex((c) => c.campaign_id === id);
  return i >= 0 && i < SERIES.length ? SERIES[i] : OTHER;
}

function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}

// Horizontal bars, one per row. rows: [{label, value, color, tip}]. Optional reference line.
export function hbar(rows, { format = (v) => nf.format(v), reference = null, referenceLabel = '', width = 640, labelWidth = 170 } = {}) {
  const usable = rows.filter((r) => r.value != null);
  if (!usable.length) return '<p class="empty">No values to chart at this date.</p>';
  const rowH = 30, top = reference != null ? 22 : 6, h = top + rows.length * rowH + 6;
  const max = niceMax(Math.max(...usable.map((r) => r.value), reference ?? 0));
  const plotW = width - labelWidth - 86;
  const x = (v) => labelWidth + (v / max) * plotW;
  let s = `<svg viewBox="0 0 ${width} ${h}" role="img" class="chart">`;
  rows.forEach((r, i) => {
    const y = top + i * rowH;
    s += `<g class="mark" data-tip="${esc(r.tip || `${r.label}: ${r.value == null ? 'not available' : format(r.value)}`)}">`;
    s += `<rect x="0" y="${y}" width="${width}" height="${rowH}" fill="transparent"/>`;
    s += `<text x="${labelWidth - 10}" y="${y + rowH / 2 + 4}" text-anchor="end" class="lbl">${esc(r.label)}</text>`;
    if (r.value != null) {
      const w = Math.max(2, x(r.value) - labelWidth);
      s += `<path d="M${labelWidth},${y + 6} h${Math.max(0, w - 4)} a4,4 0 0 1 4,4 v${rowH - 20} a4,4 0 0 1 -4,4 h-${Math.max(0, w - 4)} z" fill="${r.color || SERIES[0]}"/>`;
      s += `<text x="${labelWidth + w + 8}" y="${y + rowH / 2 + 4}" class="val">${esc(format(r.value))}</text>`;
    } else {
      s += `<text x="${labelWidth + 4}" y="${y + rowH / 2 + 4}" class="muted">not available yet</text>`;
    }
    s += '</g>';
  });
  if (reference != null) {
    const rx = x(reference);
    s += `<line x1="${rx}" x2="${rx}" y1="${top - 4}" y2="${h - 4}" class="ref"/><text x="${rx}" y="12" text-anchor="middle" class="reflbl">${esc(referenceLabel)} ${esc(format(reference))}</text>`;
  }
  return s + '</svg>';
}

// People funnel: distinct external people at each step with step-to-step conversion.
export function funnel(stages, { width = 640 } = {}) {
  const rowH = 50, labelWidth = 170, h = stages.length * rowH + 4;
  const max = Math.max(...stages.map((s) => s.value || 0), 1);
  const plotW = width - labelWidth - 150;
  let s = `<svg viewBox="0 0 ${width} ${h}" role="img" class="chart">`;
  stages.forEach((st, i) => {
    const y = i * rowH + 2;
    const w = st.value == null ? 0 : Math.max(2, (st.value / max) * plotW);
    const conv = i > 0 && st.value != null && stages[i - 1].value ? st.value / stages[i - 1].value : null;
    const tip = st.value == null ? `${st.label}: not available before the event` : `${st.label}: ${nf.format(st.value)}${conv != null ? ` (${(conv * 100).toFixed(1)}% of previous step)` : ''}`;
    s += `<g class="mark" data-tip="${esc(tip)}"><rect x="0" y="${y}" width="${width}" height="${rowH - 4}" fill="transparent"/>`;
    s += `<text x="${labelWidth - 10}" y="${y + 19}" text-anchor="end" class="lbl">${esc(st.label)}</text>`;
    if (st.note) s += `<text x="${labelWidth}" y="${y + 41}" class="muted">${esc(st.note)}</text>`;
    if (st.value == null) s += `<text x="${labelWidth + 4}" y="${y + 24}" class="muted">not available before the event</text>`;
    else {
      s += `<path d="M${labelWidth},${y + 6} h${Math.max(0, w - 4)} a4,4 0 0 1 4,4 v18 a4,4 0 0 1 -4,4 h-${Math.max(0, w - 4)} z" fill="${SERIES[0]}"/>`;
      s += `<text x="${labelWidth + w + 8}" y="${y + 24}" class="val">${nf.format(st.value)}</text>`;
      if (conv != null) s += `<text x="${width - 4}" y="${y + 24}" text-anchor="end" class="muted">${(conv * 100).toFixed(1)}% of previous</text>`;
    }
    s += '</g>';
  });
  return s + '</svg>';
}

// Line chart over daily points. series: [{name, color, dash, values:[n|null]}], labels: dates.
export function lines(labels, series, { width = 640, height = 250, format = (v) => nf.format(v), markers = [] } = {}) {
  if (!labels.length) return '<p class="empty">No data in this range.</p>';
  const m = { l: 52, r: 92, t: 14, b: 26 };
  const pw = width - m.l - m.r, ph = height - m.t - m.b;
  const max = niceMax(Math.max(1, ...series.flatMap((s) => s.values.filter((v) => v != null))));
  const x = (i) => m.l + (labels.length === 1 ? pw / 2 : (i / (labels.length - 1)) * pw);
  const y = (v) => m.t + ph - (v / max) * ph;
  let s = `<svg viewBox="0 0 ${width} ${height}" role="img" class="chart">`;
  for (let g = 0; g <= 4; g++) {
    const gv = (max / 4) * g;
    s += `<line x1="${m.l}" x2="${m.l + pw}" y1="${y(gv)}" y2="${y(gv)}" class="grid"/><text x="${m.l - 8}" y="${y(gv) + 4}" text-anchor="end" class="tick">${format(gv)}</text>`;
  }
  const step = Math.max(1, Math.ceil(labels.length / 6));
  labels.forEach((d, i) => { if (i % step === 0 || i === labels.length - 1) s += `<text x="${x(i)}" y="${height - 8}" text-anchor="${i === labels.length - 1 ? 'end' : 'middle'}" class="tick">${esc(d.slice(5))}</text>`; });
  for (const mk of markers) {
    const i = labels.indexOf(mk.date);
    if (i < 0) continue;
    s += `<line x1="${x(i)}" x2="${x(i)}" y1="${m.t}" y2="${m.t + ph}" class="ref"/><text x="${x(i) + 4}" y="${m.t + 10}" class="reflbl">${esc(mk.label)}</text>`;
  }
  for (const sr of series) {
    let d = '', pen = false, lastI = -1;
    sr.values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true; lastI = i; });
    s += `<path d="${d}" fill="none" stroke="${sr.color}" stroke-width="2" ${sr.dash ? 'stroke-dasharray="5 4"' : ''} stroke-linejoin="round"/>`;
    if (lastI >= 0) s += `<text x="${x(lastI) + 6}" y="${y(sr.values[lastI]) + 4}" class="lbl">${esc(sr.name)}</text>`;
  }
  const bw = labels.length === 1 ? pw : pw / (labels.length - 1);
  labels.forEach((d, i) => {
    const tip = `${d}\n` + series.map((sr) => `${sr.name}: ${sr.values[i] == null ? 'n/a' : format(sr.values[i])}`).join('\n');
    s += `<g class="hit" data-tip="${esc(tip)}"><rect x="${x(i) - bw / 2}" y="${m.t}" width="${bw}" height="${ph}" fill="transparent"/><line x1="${x(i)}" x2="${x(i)}" y1="${m.t}" y2="${m.t + ph}" class="cross"/></g>`;
  });
  return s + '</svg>';
}

// Vertical bars for a single weekly series. points: [{label, value}]
export function vbars(points, { width = 640, height = 220, format = (v) => nf.format(v), color = SERIES[0] } = {}) {
  if (!points.length) return '<p class="empty">No data for this metric at this date.</p>';
  const m = { l: 56, r: 10, t: 12, b: 26 };
  const pw = width - m.l - m.r, ph = height - m.t - m.b;
  const vals = points.map((p) => p.value);
  const max = niceMax(Math.max(...vals, 0)), min = Math.min(0, ...vals);
  const span = max - min || 1;
  const y = (v) => m.t + ph - ((v - min) / span) * ph;
  const slot = pw / points.length, bw = Math.max(3, Math.min(34, slot - 2));
  let s = `<svg viewBox="0 0 ${width} ${height}" role="img" class="chart">`;
  for (let g = 0; g <= 4; g++) { const gv = min + (span / 4) * g; s += `<line x1="${m.l}" x2="${m.l + pw}" y1="${y(gv)}" y2="${y(gv)}" class="grid"/><text x="${m.l - 8}" y="${y(gv) + 4}" text-anchor="end" class="tick">${format(gv)}</text>`; }
  const step = Math.max(1, Math.ceil(points.length / 8));
  points.forEach((p, i) => {
    const cx = m.l + slot * i + slot / 2;
    const y0 = y(0), y1 = y(p.value);
    const top = Math.min(y0, y1), hgt = Math.max(1, Math.abs(y1 - y0));
    s += `<g class="mark" data-tip="${esc(`${p.label}: ${format(p.value)}`)}"><rect x="${cx - slot / 2}" y="${m.t}" width="${slot}" height="${ph}" fill="transparent"/><rect x="${cx - bw / 2}" y="${top}" width="${bw}" height="${hgt}" rx="3" fill="${color}"/></g>`;
    if (i % step === 0) s += `<text x="${cx}" y="${height - 8}" text-anchor="middle" class="tick">${esc(p.label.slice(5))}</text>`;
  });
  return s + '</svg>';
}
