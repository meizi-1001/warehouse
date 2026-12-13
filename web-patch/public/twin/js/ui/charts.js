/**
 * 轻量 Canvas 2D 图表（无第三方依赖，避免演示页再引入构建链）。
 * - TimeChart：多序列时序曲线，支持自动量程、图例、单位；
 * - BarChart：横向条形对比（KPI / 优化前后对比）。
 */

const DPR = Math.min(window.devicePixelRatio || 1, 2);

function setupCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(rect.width, 120);
  const h = Math.max(rect.height, 80);
  if (canvas.width !== Math.floor(w * DPR) || canvas.height !== Math.floor(h * DPR)) {
    canvas.width = Math.floor(w * DPR);
    canvas.height = Math.floor(h * DPR);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  return { ctx, w, h };
}

/** 取「好看」的量程上界。 */
function niceCeil(v) {
  if (v <= 0) return 1;
  const exp = Math.floor(Math.log10(v));
  const base = 10 ** exp;
  const n = v / base;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * base;
}

export class TimeChart {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{key:string,label:string,color:string,unit?:string}[]} defs
   * @param {{minMax?:Record<string,[number,number]>}} opts
   */
  constructor(canvas, defs, opts = {}) {
    this.canvas = canvas;
    this.defs = defs;
    this.opts = opts;
  }

  /** @param {{labels:number[], [key:string]:number[]}} series */
  draw(series) {
    const { ctx, w, h } = setupCanvas(this.canvas);
    ctx.clearRect(0, 0, w, h);
    if (!series?.labels?.length) {
      ctx.fillStyle = 'rgba(150,170,190,0.45)';
      ctx.font = '12px ui-monospace, monospace';
      ctx.fillText('等待运行数据…', 12, h / 2);
      return;
    }

    const padL = 34;
    const padR = 8;
    const padT = 8;
    const padB = 16;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    // 量程
    let lo = Infinity;
    let hi = -Infinity;
    this.defs.forEach(def => {
      const arr = series[def.key] ?? [];
      arr.forEach(v => {
        if (!Number.isFinite(v)) return;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      });
    });
    if (!Number.isFinite(lo)) return;
    if (this.opts.zeroBased) lo = Math.min(lo, 0);
    const span = Math.max(hi - lo, 1e-6);
    lo -= span * 0.12;
    hi = niceCeil(hi + span * 0.12);

    // 网格
    ctx.strokeStyle = 'rgba(120,150,180,0.13)';
    ctx.lineWidth = 1;
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillStyle = 'rgba(140,165,190,0.55)';
    for (let i = 0; i <= 3; i += 1) {
      const y = padT + (plotH * i) / 3;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      const val = hi - ((hi - lo) * i) / 3;
      ctx.fillText(val >= 100 ? val.toFixed(0) : val.toFixed(1), 2, y + 3);
    }

    // 曲线
    const n = series.labels.length;
    const xOf = i => padL + (plotW * i) / Math.max(n - 1, 1);
    const yOf = v => padT + plotH * (1 - (v - lo) / (hi - lo));

    this.defs.forEach(def => {
      const arr = series[def.key] ?? [];
      if (!arr.length) return;
      ctx.beginPath();
      arr.forEach((v, i) => {
        const x = xOf(i);
        const y = yOf(v);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = def.color;
      ctx.lineWidth = 1.8;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // 末端亮点
      const lastX = xOf(arr.length - 1);
      const lastY = yOf(arr[arr.length - 1]);
      ctx.fillStyle = def.color;
      ctx.beginPath();
      ctx.arc(lastX, lastY, 2.4, 0, Math.PI * 2);
      ctx.fill();
    });

    // 时间刻度
    ctx.fillStyle = 'rgba(140,165,190,0.5)';
    const t0 = series.labels[0];
    const t1 = series.labels[n - 1];
    const fmt = t => new Date(t).toLocaleTimeString('zh-CN', { hour12: false });
    ctx.fillText(fmt(t0), padL, h - 4);
    const endLabel = fmt(t1);
    ctx.fillText(endLabel, w - padR - ctx.measureText(endLabel).width, h - 4);
  }
}

export class BarChart {
  constructor(canvas) {
    this.canvas = canvas;
  }

  /** @param {{label:string,value:number,color:string,suffix?:string}[]} rows */
  draw(rows) {
    const { ctx, w, h } = setupCanvas(this.canvas);
    ctx.clearRect(0, 0, w, h);
    if (!rows?.length) return;
    const rowH = Math.min(26, h / rows.length);
    const max = Math.max(...rows.map(r => Math.abs(r.value)), 1e-6);
    ctx.font = '11px ui-monospace, monospace';
    rows.forEach((row, i) => {
      const y = i * rowH + 4;
      const labelW = 78;
      const barW = Math.max(w - labelW - 62, 20);
      ctx.fillStyle = 'rgba(150,172,195,0.72)';
      ctx.fillText(row.label, 0, y + rowH * 0.62);
      ctx.fillStyle = 'rgba(120,150,180,0.12)';
      ctx.fillRect(labelW, y + rowH * 0.18, barW, rowH * 0.5);
      const len = (Math.abs(row.value) / max) * barW;
      ctx.fillStyle = row.color;
      ctx.fillRect(labelW, y + rowH * 0.18, len, rowH * 0.5);
      ctx.fillStyle = 'rgba(220,235,250,0.9)';
      const text = `${row.value >= 0 ? '' : '-'}${Math.abs(row.value).toFixed(row.value >= 100 ? 0 : 1)}${row.suffix ?? ''}`;
      ctx.fillText(text, labelW + barW + 6, y + rowH * 0.62);
    });
  }
}
