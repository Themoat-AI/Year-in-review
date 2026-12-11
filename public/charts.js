// Tiny dependency-free SVG charts: line/area chart with hover crosshair, and sparklines.

const NS = "http://www.w3.org/2000/svg";

/**
 * series: [{ name, points: [{x, y}], cls }]  (x = number, e.g. epoch ms)
 * opts: { height, formatX(x), formatY(y), baseline (y value to draw a dashed line at) }
 */
export function lineChart(el, series, opts = {}) {
  const W = el.clientWidth || 600;
  const H = opts.height ?? 220;
  const pad = { t: 12, r: 12, b: 22, l: 12 };
  const all = series.flatMap((s) => s.points).filter((p) => p.y != null);
  if (all.length < 2) {
    el.innerHTML = `<div class="chart-empty">Not enough data yet.</div>`;
    return;
  }
  let minX = Math.min(...all.map((p) => p.x)), maxX = Math.max(...all.map((p) => p.x));
  let minY = Math.min(...all.map((p) => p.y)), maxY = Math.max(...all.map((p) => p.y));
  if (opts.baseline != null) { minY = Math.min(minY, opts.baseline); maxY = Math.max(maxY, opts.baseline); }
  const spanY = maxY - minY || Math.abs(maxY) * 0.02 || 1;
  minY -= spanY * 0.08; maxY += spanY * 0.08;
  if (maxX === minX) maxX = minX + 1;
  const X = (x) => pad.l + ((x - minX) / (maxX - minX)) * (W - pad.l - pad.r);
  const Y = (y) => pad.t + (1 - (y - minY) / (maxY - minY)) * (H - pad.t - pad.b);

  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("class", "chart");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", opts.label || "Price chart");

  let html = "";
  // Horizontal guides
  for (let i = 0; i <= 3; i++) {
    const y = pad.t + (i / 3) * (H - pad.t - pad.b);
    html += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" class="grid"/>`;
  }
  if (opts.baseline != null) {
    html += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(opts.baseline)}" y2="${Y(opts.baseline)}" class="base"/>`;
  }
  series.forEach((s, si) => {
    const pts = s.points.filter((p) => p.y != null);
    if (pts.length < 2) return;
    const d = pts.map((p, i) => `${i ? "L" : "M"}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join("");
    if (si === 0 && !opts.noArea) {
      html += `<path d="${d}L${X(pts.at(-1).x).toFixed(1)},${H - pad.b}L${X(pts[0].x).toFixed(1)},${H - pad.b}Z" class="area ${s.cls || ""}"/>`;
    }
    html += `<path d="${d}" class="line ${s.cls || ""}" style="--len:${Math.ceil(W * 2)}"/>`;
  });
  // X labels: first / middle / last
  if (opts.formatX) {
    const xs = [minX, (minX + maxX) / 2, maxX];
    html += xs.map((x, i) => `<text x="${X(x)}" y="${H - 6}" text-anchor="${["start", "middle", "end"][i]}" class="axis">${opts.formatX(x)}</text>`).join("");
  }
  html += `<g class="hover" style="display:none"><line class="cross" y1="${pad.t}" y2="${H - pad.b}"/>${series.map((s) => `<circle r="3.5" class="dot ${s.cls || ""}"/>`).join("")}</g>`;
  svg.innerHTML = html;

  el.innerHTML = "";
  el.classList.add("chart-wrap");
  el.appendChild(svg);
  const tip = document.createElement("div");
  tip.className = "chart-tip";
  el.appendChild(tip);

  const g = svg.querySelector(".hover");
  const line = g.querySelector(".cross");
  const dots = [...g.querySelectorAll(".dot")];
  const main = series[0].points;

  const show = (clientX) => {
    const r = svg.getBoundingClientRect();
    const xVal = minX + (((clientX - r.left) / r.width) * W - pad.l) / (W - pad.l - pad.r) * (maxX - minX);
    let best = main[0];
    for (const p of main) if (Math.abs(p.x - xVal) < Math.abs(best.x - xVal)) best = p;
    const px = X(best.x);
    g.style.display = "";
    line.setAttribute("x1", px); line.setAttribute("x2", px);
    const rows = series.map((s, i) => {
      const p = s.points.find((q) => q.x === best.x) ?? null;
      if (p?.y != null) { dots[i].setAttribute("cx", px); dots[i].setAttribute("cy", Y(p.y)); dots[i].style.display = ""; }
      else dots[i].style.display = "none";
      return p?.y != null ? `<div><i class="sw ${s.cls || ""}"></i>${s.name ? s.name + " " : ""}<b>${opts.formatY ? opts.formatY(p.y) : p.y}</b></div>` : "";
    });
    tip.innerHTML = `<span>${opts.formatX ? opts.formatX(best.x, true) : ""}</span>${rows.join("")}`;
    const left = (px / W) * r.width;
    tip.style.left = `${Math.min(Math.max(left, 70), r.width - 70)}px`;
    tip.classList.add("on");
    opts.onHover?.(best);
  };
  const hide = () => { g.style.display = "none"; tip.classList.remove("on"); opts.onHover?.(null); };
  svg.addEventListener("pointermove", (e) => show(e.clientX));
  svg.addEventListener("pointerdown", (e) => show(e.clientX));
  svg.addEventListener("pointerleave", hide);
}

/** Inline sparkline SVG string. values: number[] */
export function sparkline(values, { w = 64, h = 20, cls = "" } = {}) {
  const v = values.filter((x) => x != null);
  if (v.length < 2) return "";
  const min = Math.min(...v), max = Math.max(...v);
  const span = max - min || 1;
  const d = v.map((y, i) => `${i ? "L" : "M"}${((i / (v.length - 1)) * (w - 2) + 1).toFixed(1)},${(h - 2 - ((y - min) / span) * (h - 4)).toFixed(1)}`).join("");
  return `<svg class="spark ${cls}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><path d="${d}"/></svg>`;
}
