/**
 * 夜间光照层（v1.1「灯火」）：入夜后整幅画面再压一层夜色，只在灯火处挖出亮洞，再叠一圈暖光——
 * 火把、灯笼、门窗、烽火、着火的房子、火油罐照亮各自脚下一小片地，其余沉进夜里（参考视频里的 HD-2D 夜景）。
 *
 * 做法（只用微信小游戏也支持的 Canvas2D 子集，不用 filter）：
 * 1. 一张 1/4 分辨率的离屏“夜色”图：填满夜色 → destination-out 按每盏灯画一个径向渐变把夜色擦掉 → 放大盖到主画布上（双线性放大就是软边）。
 * 2. 主画布上 lighter 叠加：每盏灯一圈暖色光晕（地面上压扁成椭圆，贴合 2:1 等距地面）。
 * 渐变都预先画成小贴图，每帧只 drawImage，几十盏灯也只是几十次贴图。
 */

export interface Light {
  /** 灯脚下的地面点（屏幕逻辑像素）：光池以它为中心 */
  x: number;
  y: number;
  /** 光池半径（屏幕逻辑像素，横向） */
  r: number;
  /** 亮度 0..1（已含闪烁；不含夜色系数，夜色系数在 apply 里乘） */
  a: number;
  /** 0 = 暖橙火光（默认），1 = 冷白（月光、萤火这类用不到，留给以后） */
  cool?: number;
  /** 竖向压扁比例（默认 0.56，贴合 2:1 等距地面）；挂在高处的灯晕用 1 */
  flat?: number;
  /** 只挖夜色、不叠暖光（例如“被照亮的区域”而非灯本身） */
  noGlow?: boolean;
}

type Off = (w: number, h: number) => HTMLCanvasElement;

export class NightLighting {
  private dark: HTMLCanvasElement | null = null;
  private dctx: CanvasRenderingContext2D | null = null;
  private readonly hole: HTMLCanvasElement;
  private readonly warm: HTMLCanvasElement;
  private readonly cool: HTMLCanvasElement;
  private readonly scale = 0.25;

  constructor(private readonly off: Off) {
    this.hole = this.radial(64, [[0, "rgba(0,0,0,1)"], [0.45, "rgba(0,0,0,0.75)"], [0.8, "rgba(0,0,0,0.22)"], [1, "rgba(0,0,0,0)"]]);
    this.warm = this.radial(96, [[0, "rgba(255,196,120,1)"], [0.18, "rgba(255,150,64,0.7)"], [0.5, "rgba(230,110,40,0.25)"], [1, "rgba(200,80,30,0)"]]);
    this.cool = this.radial(64, [[0, "rgba(200,230,255,0.9)"], [0.5, "rgba(150,190,230,0.25)"], [1, "rgba(120,160,220,0)"]]);
  }

  private radial(size: number, stops: [number, string][]): HTMLCanvasElement {
    const c = this.off(size, size);
    const g = c.getContext("2d")!;
    const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    for (const [t, col] of stops) gr.addColorStop(t, col);
    g.fillStyle = gr;
    g.fillRect(0, 0, size, size);
    return c;
  }

  /**
   * 叠上夜色与灯火。ctx 已是逻辑像素坐标（setTransform(dpr)）。
   * night = 夜色 0..1；darkness = 夜色最浓时额外压暗的不透明度（0.5 左右）。
   */
  apply(ctx: CanvasRenderingContext2D, w: number, h: number, night: number, lights: Light[], darkness = 0.52): void {
    if (night <= 0.01) return;
    const s = this.scale;
    const dw = Math.max(8, Math.ceil(w * s)), dh = Math.max(8, Math.ceil(h * s));
    if (!this.dark || this.dark.width !== dw || this.dark.height !== dh) {
      this.dark = this.off(dw, dh);
      this.dctx = this.dark.getContext("2d")!;
    }
    const d = this.dctx!;
    d.setTransform(1, 0, 0, 1, 0, 0);
    d.globalCompositeOperation = "source-over";
    d.globalAlpha = 1;
    d.clearRect(0, 0, dw, dh);
    // 夜色：上下边略浓（压住远山和画面底部，视线落在中间的村子上）
    const grad = d.createLinearGradient(0, 0, 0, dh);
    const k = darkness * night;
    grad.addColorStop(0, `rgba(2,9,4,${Math.min(0.92, k * 1.25)})`);
    grad.addColorStop(0.35, `rgba(3,12,6,${k})`);
    grad.addColorStop(0.75, `rgba(3,12,6,${k})`);
    grad.addColorStop(1, `rgba(2,9,4,${Math.min(0.92, k * 1.3)})`);
    d.fillStyle = grad;
    d.fillRect(0, 0, dw, dh);
    d.globalCompositeOperation = "destination-out";
    for (const l of lights) {
      if (l.a <= 0.01) continue;
      const rx = l.r * 1.15 * s, ry = rx * (l.flat ?? 0.56);
      const x = l.x * s, y = l.y * s;
      if (x + rx < 0 || y + ry < 0 || x - rx > dw || y - ry > dh) continue;
      d.globalAlpha = Math.min(1, l.a);
      d.drawImage(this.hole, x - rx, y - ry, rx * 2, ry * 2);
    }
    d.globalCompositeOperation = "source-over";
    d.globalAlpha = 1;

    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.dark, 0, 0, w, h);
    // 暖光：lighter 叠加
    ctx.globalCompositeOperation = "lighter";
    for (const l of lights) {
      if (l.noGlow || l.a <= 0.01) continue;
      const rx = l.r * 0.95, ry = rx * (l.flat ?? 0.56);
      if (l.x + rx < 0 || l.y + ry < 0 || l.x - rx > w || l.y - ry > h) continue;
      ctx.globalAlpha = Math.min(1, 0.6 * l.a * night);
      ctx.drawImage((l.cool ?? 0) > 0.5 ? this.cool : this.warm, l.x - rx, l.y - ry, rx * 2, ry * 2);
    }
    ctx.restore();
  }
}

/** 预先画好的小光点贴图（萤火、火星）：lighter 叠加，比每帧 createRadialGradient 省得多 */
export function makeGlowDot(off: Off, rgb: [number, number, number], size = 32): HTMLCanvasElement {
  const c = off(size, size);
  const g = c.getContext("2d")!;
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  const [r, gg, b] = rgb;
  gr.addColorStop(0, `rgba(255,255,235,1)`);
  gr.addColorStop(0.15, `rgba(${r},${gg},${b},0.95)`);
  gr.addColorStop(0.45, `rgba(${r},${gg},${b},0.28)`);
  gr.addColorStop(1, `rgba(${r},${gg},${b},0)`);
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  return c;
}

/** 画面四周暗角（按屏幕尺寸缓存一张）：白天很淡，夜里更浓 */
export class Vignette {
  private c: HTMLCanvasElement | null = null;
  private key = "";
  constructor(private readonly off: Off) {}
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, night: number): void {
    const key = `${w}x${h}`;
    if (!this.c || key !== this.key) {
      const s = 0.5;
      this.c = this.off(Math.ceil(w * s), Math.ceil(h * s));
      const g = this.c.getContext("2d")!;
      const cw = this.c.width, ch = this.c.height;
      const gr = g.createRadialGradient(cw / 2, ch * 0.5, Math.min(cw, ch) * 0.35, cw / 2, ch * 0.5, Math.hypot(cw, ch) * 0.62);
      // 深山暗角：四周压墨翠（不是纯黑），像从林子里往谷地看
      gr.addColorStop(0, "rgba(6,26,12,0)");
      gr.addColorStop(0.6, "rgba(6,26,12,0.25)");
      gr.addColorStop(1, "rgba(3,16,7,0.85)");
      g.fillStyle = gr;
      g.fillRect(0, 0, cw, ch);
      this.key = key;
    }
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 0.28 + 0.42 * night;
    ctx.drawImage(this.c, 0, 0, w, h);
    ctx.restore();
  }
}
