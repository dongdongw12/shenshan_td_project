/**
 * v1.1「灯火」氛围物件与特效（程序化墨线，纯表现层，不进玩法）：
 * 路边火把、红旗、地名木牌、火油罐炸开、火星、满谷萤火。
 * 火把 / 红旗 / 萤火都由地图决定位置，每帧按时间算动画，不存状态。
 */
import type { Vec2 } from "../render/iso";

type Ctx = CanvasRenderingContext2D;
export type ToScreen = (x: number, y: number, z?: number) => Vec2;

const INK = "#2a1d13";
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** 墨色混入夜靛：n = 夜色 0..1 */
function nightTone(hex: string, n: number): string {
  const v = parseInt(hex.slice(1), 16);
  const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
  const k = 0.55 * n;
  return `rgb(${Math.round(lerp(r, 12, k))},${Math.round(lerp(g, 30, k))},${Math.round(lerp(b, 16, k))})`;
}

/**
 * 路边火把：石墩 + 木杆 + 铁盆 + 火苗。lit = 点燃程度 0..1（黄昏起点燃）。
 * base = 地面点，S 用来求杆顶。
 */
export function drawTorchPost(c: Ctx, S: ToScreen, x: number, y: number, ppm: number, n: number, t: number, seed: number, lit: number, flame: HTMLCanvasElement): void {
  const base = S(x, y, 0), top = S(x, y, 1.35);
  const lw = Math.max(1.4, ppm * 0.11);
  // 石墩
  c.fillStyle = nightTone("#7d7a6c", n);
  c.strokeStyle = INK; c.lineWidth = Math.max(0.7, lw * 0.5);
  c.beginPath(); c.ellipse(base.x, base.y, ppm * 0.16, ppm * 0.08, 0, 0, Math.PI * 2); c.fill(); c.stroke();
  // 杆
  c.strokeStyle = nightTone("#4a3524", n); c.lineWidth = lw; c.lineCap = "round";
  c.beginPath(); c.moveTo(base.x, base.y - ppm * 0.03); c.lineTo(top.x, top.y); c.stroke();
  // 铁盆
  const bw = ppm * 0.19, bh = ppm * 0.13;
  c.fillStyle = INK;
  c.beginPath(); c.moveTo(top.x - bw, top.y - bh); c.lineTo(top.x + bw, top.y - bh); c.lineTo(top.x + bw * 0.55, top.y); c.lineTo(top.x - bw * 0.55, top.y); c.closePath(); c.fill();
  if (lit <= 0.02) return;
  // 火苗：两层泪滴形，随时间摆动；lighter 叠一张光点
  const fl = 0.85 + 0.15 * Math.sin(t * 11 + seed * 1.7) + 0.08 * Math.sin(t * 23 + seed);
  const fh = ppm * 0.55 * fl * lit, fw = ppm * 0.17 * lit;
  const sway = Math.sin(t * 5.3 + seed) * fw * 0.35;
  const fy = top.y - bh;
  c.save();
  const tear = (w: number, h: number, col: string) => {
    c.fillStyle = col;
    c.beginPath();
    c.moveTo(top.x - w, fy);
    c.quadraticCurveTo(top.x - w * 1.1, fy - h * 0.45, top.x + sway, fy - h);
    c.quadraticCurveTo(top.x + w * 1.1, fy - h * 0.45, top.x + w, fy);
    c.closePath(); c.fill();
  };
  tear(fw, fh, "#e2552a");
  tear(fw * 0.62, fh * 0.72, "#ffa23a");
  tear(fw * 0.3, fh * 0.42, "#ffe7a6");
  c.globalCompositeOperation = "lighter";
  c.globalAlpha = 0.65 * lit * (0.4 + 0.6 * n);
  const gs = ppm * 1.5 * fl;
  c.drawImage(flame, top.x - gs / 2, fy - fh * 0.45 - gs / 2, gs, gs);
  c.restore();
}

/** 红旗：竹竿 + 朱砂三角牙旗，旗面随风起伏 */
export function drawBannerPole(c: Ctx, S: ToScreen, x: number, y: number, ppm: number, n: number, t: number, seed: number): void {
  const base = S(x, y, 0), top = S(x, y, 2.1);
  const lw = Math.max(1, ppm * 0.05);
  c.strokeStyle = nightTone("#5b4630", n); c.lineWidth = lw; c.lineCap = "round";
  c.beginPath(); c.moveTo(base.x, base.y); c.lineTo(top.x, top.y); c.stroke();
  // 旗面：竖长条（宽 0.55m、高 0.9m），从杆上往右飘
  const fw = ppm * 0.55, fh = ppm * 0.9, seg = 6;
  const pts: Vec2[] = [];
  for (let k = 0; k <= seg; k++) {
    const u = k / seg;
    const wave = Math.sin(t * 3.2 + seed + u * 4) * ppm * 0.06 * u;
    pts.push({ x: top.x + u * fw, y: top.y + ppm * 0.05 + wave });
  }
  c.fillStyle = nightTone("#b8352a", n);
  c.beginPath();
  pts.forEach((p, k) => (k ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
  for (let k = seg; k >= 0; k--) {
    const p = pts[k]!;
    const u = k / seg;
    c.lineTo(p.x, p.y + fh * (1 - 0.25 * u));
  }
  c.closePath(); c.fill();
  c.strokeStyle = INK; c.lineWidth = Math.max(0.6, lw * 0.6); c.stroke();
  // 镶边：一道泥金竖线
  c.strokeStyle = n > 0.5 ? "rgba(201,169,110,0.5)" : "rgba(217,168,56,0.8)";
  c.beginPath(); c.moveTo(pts[1]!.x, pts[1]!.y + fh * 0.08); c.lineTo(pts[1]!.x, pts[1]!.y + fh * 0.9); c.stroke();
}

/**
 * 地名木牌（像视频里的“金牛驿道”）：深色小牌 + 左侧泥金竖线 + 米白字，下方一根细引线指到地面点。
 * p = 引线落点（屏幕），lift = 牌子抬高的像素。
 */
export function drawPlaque(c: Ctx, p: Vec2, text: string, lift: number, alpha: number, size = 10): void {
  if (alpha <= 0.02) return;
  c.save();
  c.globalAlpha = alpha;
  c.font = `${size}px "STKaiti", "Kaiti SC", "KaiTi", "Songti SC", serif`;
  const tw = c.measureText(text).width;
  const w = tw + 14, h = size + 9;
  const x = p.x - 6, y = p.y - lift - h;
  // 引线 + 落点小圆
  c.strokeStyle = "rgba(201,169,110,0.7)"; c.lineWidth = 1;
  c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(p.x, y + h); c.stroke();
  c.fillStyle = "rgba(201,169,110,0.9)";
  c.beginPath(); c.arc(p.x, p.y, 1.8, 0, Math.PI * 2); c.fill();
  // 牌
  c.fillStyle = "rgba(17,19,22,0.78)";
  c.fillRect(x, y, w, h);
  c.strokeStyle = "rgba(201,169,110,0.45)";
  c.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  c.fillStyle = "#c9a96e";
  c.fillRect(x + 3, y + 3, 1.5, h - 6);
  c.fillStyle = "#efe4cc"; c.textAlign = "left"; c.textBaseline = "middle";
  c.fillText(text, x + 8, y + h / 2 + 0.5);
  c.restore();
}

/** 火油罐落地炸开：一圈火浪 + 闪光 + 四散火星。k = 0..1 进度 */
export function drawFireBoom(c: Ctx, p: Vec2, u: number, k: number, seed: number, dot: HTMLCanvasElement): void {
  c.save();
  c.globalCompositeOperation = "lighter";
  // 闪光
  const fa = Math.max(0, 1 - k * 2.2);
  if (fa > 0) { c.globalAlpha = fa; const s = u * 34 * (0.6 + k); c.drawImage(dot, p.x - s / 2, p.y - s * 0.4, s, s * 0.8); }
  // 火浪（压扁的环）
  c.globalAlpha = Math.max(0, 1 - k) * 0.9;
  c.strokeStyle = "#ff8a3a"; c.lineWidth = Math.max(1, u * 2.2 * (1 - k));
  c.beginPath(); c.ellipse(p.x, p.y, u * (6 + 22 * k), u * (3 + 11 * k), 0, 0, Math.PI * 2); c.stroke();
  // 火星：沿抛物线飞出
  for (let n = 0; n < 9; n++) {
    const ang = (n / 9) * Math.PI * 2 + seed;
    const sp = u * (14 + 10 * ((n * 7 + seed * 3) % 1));
    const x = p.x + Math.cos(ang) * sp * k * 1.4;
    const y = p.y + Math.sin(ang) * sp * k * 0.6 - u * 18 * k + u * 22 * k * k;
    c.globalAlpha = Math.max(0, 1 - k) * 0.95;
    const s = u * 3.2 * (1 - k * 0.6);
    c.drawImage(dot, x - s / 2, y - s / 2, s, s);
  }
  c.restore();
}

/** 火星：从火头往上飘的小亮点（烽火盆、着火的房子） */
export function drawEmbers(c: Ctx, p: Vec2, u: number, t: number, seed: number, a: number, dot: HTMLCanvasElement, count = 5): void {
  if (a <= 0.02) return;
  c.save();
  c.globalCompositeOperation = "lighter";
  for (let n = 0; n < count; n++) {
    const s = seed * 3.1 + n * 1.37;
    const k = (t * 0.55 + n / count + (seed % 1)) % 1;
    const x = p.x + Math.sin(s * 5 + t * 1.3) * u * 3 + u * 6 * k * Math.sin(s);
    const y = p.y - u * 30 * k;
    c.globalAlpha = a * (1 - k) * (0.6 + 0.4 * Math.sin(t * 9 + s));
    const sz = u * 2.6 * (1 - 0.5 * k);
    c.drawImage(dot, x - sz / 2, y - sz / 2, sz, sz);
  }
  c.restore();
}

/** 满谷萤火：一批固定的漂浮点，绕各自的家慢慢转、明灭（世界坐标，米） */
export interface Firefly { x: number; y: number; s: number }
export function makeFireflies(cells: { i: number; j: number }[], T: number, count: number, seed = 3): Firefly[] {
  let st = seed >>> 0;
  const rnd = () => { st = (st * 1664525 + 1013904223) >>> 0; return st / 4294967296; };
  const out: Firefly[] = [];
  for (let k = 0; k < count && cells.length; k++) {
    const c = cells[Math.floor(rnd() * cells.length)]!;
    out.push({ x: (c.i + rnd()) * T, y: (c.j + rnd()) * T, s: rnd() * 100 });
  }
  return out;
}
export function drawFirefliesField(c: Ctx, S: ToScreen, flies: Firefly[], t: number, a: number, u: number, dot: HTMLCanvasElement): void {
  if (a <= 0.03) return;
  c.save();
  c.globalCompositeOperation = "lighter";
  for (const f of flies) {
    const x = f.x + Math.sin(t * 0.31 + f.s) * 0.9 + Math.sin(t * 0.83 + f.s * 2) * 0.25;
    const y = f.y + Math.cos(t * 0.27 + f.s * 1.3) * 0.9;
    const z = 0.5 + 0.45 * Math.sin(t * 0.6 + f.s * 0.7);
    const blink = Math.max(0, Math.sin(t * 1.3 + f.s * 3));
    if (blink < 0.08) continue;
    const p = S(x, y, z);
    c.globalAlpha = a * blink;
    const sz = u * 3.4;
    c.drawImage(dot, p.x - sz / 2, p.y - sz / 2, sz, sz);
  }
  c.restore();
}

/** 世界偏移（米）→ 相对落地点的屏幕偏移（线性，由当前相机算出） */
type Proj = (ox: number, oy: number, z: number) => Vec2;
type Off = (w: number, h: number) => HTMLCanvasElement;

/** 灌木配色（白昼）：翠绿 / 青绿 / 嫩黄绿三种 */
const SHRUB_PALS = [
  { dark: "#1b4a30", mid: "#3a8a49", light: "#74c25c", hi: "#c4e88a", leaf: "#123a22" },
  { dark: "#16473c", mid: "#2b8067", light: "#5cb682", hi: "#b2e2a8", leaf: "#0e3529" },
  { dark: "#2d5a26", mid: "#55953d", light: "#90c856", hi: "#d8ec92", leaf: "#21451a" },
];

/** 云头形（一圈小弧）：灌木一团叶子的外轮廓 */
function scallop(c: Ctx, x: number, y: number, r: number, rnd: () => number, bumps = 9): void {
  c.beginPath();
  const a0 = rnd() * Math.PI * 2;
  const pts: Vec2[] = [];
  for (let k = 0; k < bumps; k++) {
    const a = a0 + (k / bumps) * Math.PI * 2;
    const rr = r * (0.84 + 0.12 * rnd());
    pts.push({ x: x + Math.cos(a) * rr, y: y + Math.sin(a) * rr * 0.92 });
  }
  c.moveTo(pts[0]!.x, pts[0]!.y);
  for (let k = 0; k < bumps; k++) {
    const p = pts[k]!, q = pts[(k + 1) % bumps]!;
    const am = a0 + ((k + 0.5) / bumps) * Math.PI * 2;
    const cr = r * (1.1 + 0.08 * rnd());
    c.quadraticCurveTo(x + Math.cos(am) * cr, y + Math.sin(am) * cr * 0.92, q.x, q.y);
    void p;
  }
  c.closePath();
}

/**
 * 画一丛灌木（原点 = 落地点）：根部草叶 → 枝干 → 由后往前 5–7 团叶子；每团 暗 / 中 / 亮 三层云头形 +
 * 墨色勾边 + “个”字叶点 + 左上受光的亮叶与边缘高光；有的品种顶上点几朵小花或红果。
 */
function paintShrub(c: Ctx, L: Proj, ppm: number, n: number, variant: number, size: number): void {
  let st = (variant * 7919 + 17) >>> 0;
  const rnd = () => { st = (st * 1664525 + 1013904223) >>> 0; return st / 4294967296; };
  const P = SHRUB_PALS[variant % SHRUB_PALS.length]!;
  const T = (h: string) => nightTone(h, n);
  const lw = Math.max(0.6, ppm * 0.022);
  // 地影
  c.globalAlpha = 0.32 * (1 - 0.4 * n); c.fillStyle = "#0e2412";
  const sh = L(0.08, -0.04, 0);
  c.beginPath(); c.ellipse(sh.x, sh.y, ppm * size * 0.62, ppm * size * 0.27, 0, 0, Math.PI * 2); c.fill();
  c.globalAlpha = 1;
  // 根部草叶
  c.lineCap = "round";
  for (let k = 0; k < 12; k++) {
    const g0 = L((rnd() - 0.5) * size * 1.1, (rnd() - 0.5) * size * 0.7, 0);
    const hgt = ppm * size * (0.12 + 0.14 * rnd()), lean = (rnd() - 0.5) * hgt * 0.8;
    c.strokeStyle = T(k % 3 ? P.mid : P.light); c.lineWidth = lw * 0.9;
    c.beginPath(); c.moveTo(g0.x, g0.y); c.quadraticCurveTo(g0.x + lean * 0.3, g0.y - hgt * 0.6, g0.x + lean, g0.y - hgt); c.stroke();
  }
  // 枝干
  c.strokeStyle = T("#4a3424"); c.lineWidth = lw * 1.4;
  for (let k = 0; k < 4; k++) {
    const ox = (rnd() - 0.5) * size * 0.35, oy = (rnd() - 0.5) * size * 0.25;
    const a = L(ox * 0.3, oy * 0.3, 0), b = L(ox, oy, size * (0.3 + 0.15 * rnd()));
    c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke();
  }
  // 叶团
  const clumps: { p: Vec2; r: number; depth: number; z: number }[] = [];
  // 叶团多而小、横向铺开：外缘低、中间高，轮廓像一座小丘
  const count = 8 + Math.floor(rnd() * 4);
  for (let k = 0; k < count; k++) {
    const ang = rnd() * Math.PI * 2, rad = size * 0.55 * Math.sqrt(rnd());
    const ox = Math.cos(ang) * rad, oy = Math.sin(ang) * rad;
    const z = size * (0.18 + 0.2 * rnd()) + size * 0.34 * (1 - rad / (size * 0.55));
    clumps.push({ p: L(ox, oy, z), r: ppm * size * (0.16 + 0.11 * rnd()), depth: L(ox, oy, 0).y, z });
  }
  clumps.sort((a, b) => a.depth - b.depth || a.z - b.z);
  for (const cl of clumps) {
    const { p, r } = cl;
    // 暗层 + 墨线
    c.fillStyle = T(P.dark);
    scallop(c, p.x, p.y, r, rnd, 11); c.fill();
    c.globalAlpha = 0.8; c.strokeStyle = INK; c.lineWidth = lw; c.stroke(); c.globalAlpha = 1;
    // 中层（偏左上，右下留一道暗边）
    c.fillStyle = T(P.mid);
    scallop(c, p.x - r * 0.16, p.y - r * 0.22, r * 0.78, rnd, 10); c.fill();
    // 亮层
    c.fillStyle = T(P.light);
    scallop(c, p.x - r * 0.3, p.y - r * 0.38, r * 0.5, rnd, 8); c.fill();
    // “个”字叶点：右下多、深色
    c.strokeStyle = T(P.leaf); c.lineWidth = lw * 0.9; c.globalAlpha = 0.8;
    for (let k = 0; k < 6; k++) {
      const a = rnd() * Math.PI * 2, d = r * 0.7 * Math.sqrt(rnd());
      const x = p.x + Math.cos(a) * d + r * 0.12, y = p.y + Math.sin(a) * d * 0.9 + r * 0.1;
      const L0 = r * (0.14 + 0.06 * rnd()), tilt = (rnd() - 0.5) * 0.6;
      c.beginPath();
      for (const da of [-0.55, 0, 0.55]) {
        const aa = -Math.PI / 2 + tilt + da;
        c.moveTo(x, y); c.lineTo(x + Math.cos(aa) * L0, y + Math.sin(aa) * L0);
      }
      c.stroke();
    }
    c.globalAlpha = 1;
    // 亮叶：左上几片小椭圆
    c.fillStyle = T(P.hi);
    for (let k = 0; k < 6; k++) {
      const a = Math.PI * (1.0 + 0.6 * rnd()), d = r * (0.3 + 0.45 * rnd());
      c.beginPath(); c.ellipse(p.x + Math.cos(a) * d, p.y + Math.sin(a) * d, r * 0.12, r * 0.055, a + Math.PI / 2, 0, Math.PI * 2); c.fill();
    }
    // 边缘高光：左上一段弧
    c.strokeStyle = T(P.hi); c.lineWidth = lw * 1.1; c.globalAlpha = 0.75;
    c.beginPath(); c.arc(p.x, p.y, r * 0.86, Math.PI * 1.08, Math.PI * 1.55); c.stroke();
    c.globalAlpha = 1;
  }
  // 花 / 果（四成品种有）
  const kind = variant % 5;
  if (kind === 1 || kind === 3) {
    const col = kind === 1 ? "#f3eedb" : "#cf4430";
    const top = clumps.slice(-3);
    for (const cl of top) for (let k = 0; k < 3; k++) {
      const a = Math.PI * (1.1 + 0.8 * rnd()), d = cl.r * 0.55 * rnd();
      const x = cl.p.x + Math.cos(a) * d, y = cl.p.y + Math.sin(a) * d * 0.8;
      const fr = Math.max(1, cl.r * 0.075);
      c.fillStyle = T(col);
      if (kind === 1) {
        for (let q = 0; q < 5; q++) { const qa = (q / 5) * Math.PI * 2; c.beginPath(); c.arc(x + Math.cos(qa) * fr, y + Math.sin(qa) * fr, fr * 0.8, 0, Math.PI * 2); c.fill(); }
        c.fillStyle = T("#e2b23c"); c.beginPath(); c.arc(x, y, fr * 0.6, 0, Math.PI * 2); c.fill();
      } else {
        c.beginPath(); c.arc(x, y, fr * 1.1, 0, Math.PI * 2); c.fill();
        c.fillStyle = "rgba(255,255,255,0.5)"; c.beginPath(); c.arc(x - fr * 0.35, y - fr * 0.35, fr * 0.35, 0, Math.PI * 2); c.fill();
      }
    }
  }
}

/**
 * 灌木缓存：10 个品种 × 昼 / 夜，按当前缩放各画一张小贴图，之后每丛只 drawImage（按冠幅缩放、半数水平镜像）。
 * 缩放变化超过 ±15% 才重画（双指缩放时最多重画几次）。
 */
export class ShrubCache {
  private ppm0 = 0;
  private dpr0 = 1;
  private readonly REF = 1.6;
  private readonly cache = new Map<number, { day: HTMLCanvasElement; night: HTMLCanvasElement; ax: number; ay: number; w: number; h: number }>();
  constructor(private readonly off: Off) {}

  draw(c: Ctx, S: ToScreen, x: number, y: number, ppm: number, n: number, seed: number, size: number, dpr: number): void {
    if (!this.ppm0 || ppm / this.ppm0 > 1.15 || ppm / this.ppm0 < 0.87 || dpr !== this.dpr0) { this.cache.clear(); this.ppm0 = ppm; this.dpr0 = dpr; }
    const variant = Math.floor(seed * 10) % 10;
    let e = this.cache.get(variant);
    if (!e) {
      const o = S(0, 0, 0), ex = S(1, 0, 0), ey = S(0, 1, 0), ez = S(0, 0, 1);
      const k0 = this.ppm0 / ppm; // 建缓存时 ppm == ppm0；保险起见按比例换算
      const L: Proj = (ox, oy, z) => ({
        x: ((ex.x - o.x) * ox + (ey.x - o.x) * oy + (ez.x - o.x) * z) * k0,
        y: ((ex.y - o.y) * ox + (ey.y - o.y) * oy + (ez.y - o.y) * z) * k0,
      });
      const w = this.ppm0 * this.REF * 1.7, h = this.ppm0 * this.REF * 1.55;
      const ax = w / 2, ay = h * 0.8;
      const scale = Math.min(2, dpr);
      const mk = (night: number) => {
        const cv = this.off(Math.max(2, Math.ceil(w * scale)), Math.max(2, Math.ceil(h * scale)));
        const g = cv.getContext("2d")!;
        g.setTransform(scale, 0, 0, scale, ax * scale, ay * scale);
        paintShrub(g, L, this.ppm0, night, variant, this.REF);
        return cv;
      };
      e = { day: mk(0), night: mk(1), ax, ay, w, h };
      this.cache.set(variant, e);
    }
    const k = (ppm / this.ppm0) * (size / this.REF);
    const base = S(x, y, 0);
    const flip = Math.floor(seed * 37) % 2 === 1;
    c.save();
    c.translate(base.x, base.y);
    if (flip) c.scale(-1, 1);
    const dx = -e.ax * k, dy = -e.ay * k, dw = e.w * k, dh = e.h * k;
    if (n < 0.999) { c.globalAlpha = 1; c.drawImage(e.day, dx, dy, dw, dh); }
    if (n > 0.001) { c.globalAlpha = Math.min(1, n); c.drawImage(e.night, dx, dy, dw, dh); }
    c.restore();
  }
}

/** 山石块：不规则多边形，顶面亮、侧面暗，墨线勾边 */
export function drawStone(c: Ctx, S: ToScreen, x: number, y: number, ppm: number, n: number, seed: number, size = 0.5): void {
  let st = Math.floor(seed * 7919) >>> 0;
  const rnd = () => { st = (st * 1664525 + 1013904223) >>> 0; return st / 4294967296; };
  const h = size * (0.45 + 0.4 * rnd());
  const pts: Vec2[] = [], top: Vec2[] = [];
  const m = 6;
  for (let k = 0; k < m; k++) {
    const a = (k / m) * Math.PI * 2 + rnd() * 0.4;
    const rr = size * (0.4 + 0.2 * rnd());
    pts.push(S(x + Math.cos(a) * rr, y + Math.sin(a) * rr, 0));
    top.push(S(x + Math.cos(a) * rr * 0.62, y + Math.sin(a) * rr * 0.62, h));
  }
  const base = S(x, y, 0);
  c.save();
  c.globalAlpha = 0.3 * (1 - 0.4 * n); c.fillStyle = "#141c12";
  c.beginPath(); c.ellipse(base.x + ppm * 0.06, base.y + ppm * 0.02, ppm * size * 0.55, ppm * size * 0.24, 0, 0, Math.PI * 2); c.fill();
  c.globalAlpha = 1;
  // 外轮廓 = 底边与顶面的凸包近似：直接画底 + 顶各点连成的大块
  const all = [...pts, ...top];
  const cx = all.reduce((a, p) => a + p.x, 0) / all.length, cy = all.reduce((a, p) => a + p.y, 0) / all.length;
  all.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  c.fillStyle = nightTone("#6e7466", n);
  c.beginPath(); all.forEach((p, k) => (k ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y))); c.closePath(); c.fill();
  c.lineWidth = Math.max(0.6, ppm * 0.03); c.strokeStyle = INK; c.stroke();
  c.fillStyle = nightTone("#a3a691", n);
  c.beginPath(); top.forEach((p, k) => (k ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y))); c.closePath(); c.fill();
  // 一点苔
  c.fillStyle = nightTone("#6f8b4e", n);
  const tp = top[Math.floor(rnd() * top.length)]!;
  c.beginPath(); c.ellipse((tp.x + cx) / 2, (tp.y + cy) / 2 - ppm * h * 0.2, ppm * size * 0.14, ppm * size * 0.07, 0, 0, Math.PI * 2); c.fill();
  c.restore();
}

/** 芦苇 / 长草：一簇细长弧线，顶上一点穗（溪边） */
export function drawReeds(c: Ctx, S: ToScreen, x: number, y: number, ppm: number, n: number, t: number, seed: number): void {
  const base = S(x, y, 0);
  c.save();
  c.lineCap = "round";
  for (let k = 0; k < 7; k++) {
    const s = seed * 3.3 + k * 1.9;
    const ox = (Math.sin(s * 7) * 0.22) * ppm, h = ppm * (0.6 + 0.35 * ((Math.sin(s * 13) + 1) / 2));
    const sway = Math.sin(t * 1.4 + s) * ppm * 0.06 + ppm * 0.05 * Math.sin(s);
    c.strokeStyle = nightTone(k % 2 ? "#6f7f45" : "#8b8f52", n);
    c.lineWidth = Math.max(0.7, ppm * 0.035);
    c.beginPath(); c.moveTo(base.x + ox, base.y); c.quadraticCurveTo(base.x + ox + sway * 0.3, base.y - h * 0.5, base.x + ox + sway, base.y - h); c.stroke();
    if (k % 3 === 0) { c.fillStyle = nightTone("#9a7b4f", n); c.beginPath(); c.ellipse(base.x + ox + sway, base.y - h, ppm * 0.03, ppm * 0.09, 0.2, 0, Math.PI * 2); c.fill(); }
  }
  c.restore();
}

/** 山岚：贴着山林慢慢飘的薄雾带（白天乳白、夜里墨绿灰，都很淡），让谷地像藏在深山里 */
export interface MistBand { x: number; y: number; w: number; seed: number }
export function makeMistSprite(off: (w: number, h: number) => HTMLCanvasElement, rgb: [number, number, number]): HTMLCanvasElement {
  const W = 160, H = 64;
  const c = off(W, H);
  const g = c.getContext("2d")!;
  // 几团压扁的软圆叠成一条不规则的雾带
  let st = 7;
  const rnd = () => { st = (st * 1664525 + 1013904223) >>> 0; return st / 4294967296; };
  for (let k = 0; k < 7; k++) {
    const x = W * (0.18 + 0.64 * rnd()), y = H * (0.42 + 0.16 * rnd()), r = H * (0.28 + 0.18 * rnd());
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.55)`);
    gr.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0)`);
    g.fillStyle = gr;
    g.save(); g.translate(x, y); g.scale(1.9, 0.8); g.translate(-x, -y);
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    g.restore();
  }
  return c;
}
export function drawMistBands(c: Ctx, S: ToScreen, bands: MistBand[], ppm: number, t: number, night: number, day: HTMLCanvasElement, dark: HTMLCanvasElement): void {
  c.save();
  for (const b of bands) {
    const drift = Math.sin(t * 0.045 + b.seed) * 1.6;
    const p = S(b.x + drift, b.y - drift, 1.2 + 0.4 * Math.sin(t * 0.07 + b.seed));
    const w = b.w * ppm, h = w * 0.4;
    const pulse = 0.65 + 0.35 * Math.sin(t * 0.09 + b.seed * 2);
    if (night < 0.999) { c.globalAlpha = Math.min(1, 0.95 * pulse * (1 - night)); c.drawImage(day, p.x - w / 2, p.y - h / 2, w, h); }
    if (night > 0.001) { c.globalAlpha = 0.7 * pulse * night; c.drawImage(dark, p.x - w / 2, p.y - h / 2, w, h); }
  }
  c.restore();
}
