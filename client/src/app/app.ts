/**
 * 游戏本体：T4 玩法核心（src/game）+ T3 渲染底座（src/render）+ 程序化墨线占位（inkDraw）+ 画布 UI（ui.ts）。
 * 与平台无关：浏览器开发台（src/demo/main.ts → play.html）和微信小游戏（src/minigame/main.ts）都调 runApp。
 * 操作：底栏选建筑 → 点地块放置（绿色可放、红色不可）；拖动平移、双指 / 滚轮缩放；点“入夜”开战。
 */
import type { ImageLike, Platform, PointerEvt } from "../platform/platform";
import type { AdResult, RewardedAds } from "../platform/ads";
import { IsoProjection, type Vec2 } from "../render/iso";
import { DEFAULT_GROUND, IsoRenderer, type Camera, type SpriteImages } from "../render/renderer";
import { Scene } from "../render/scene";
import type { SpriteAtlasIndex } from "../render/spriteMeta";
import { paintGround, paintPaper, parseGroundMap, THEME_SKY, type ThemeId } from "../render/groundPainter";
import { drawBackdropLayers, paintBackdropLayers, type BackdropLayer } from "../render/backdrop";
import { defaultConfig, parseFp, type Cost } from "../game/config";
import {
  assignWork, build, buildCost, canBuildAt, createGame, drainEvents, garrison, kindInfo, repairAll, repairCost, startNight, step, upgrade, upgradeHouse,
  canAfford, sellToPeddler, adOffers, adReward, type AdKind, type Building, type GameState,
} from "../game/sim";
import { botDay, botFamily } from "../game/bot";
import { restoreGame, serializeGame, type SaveData } from "../game/save";
import { drawAnimFrame, facingFromScreenDelta, type AnimImages, type AnimIndex } from "../render/animSprites";
import {
  drawArrow, drawEnemy, drawFarmDecal, drawFence, drawFloatText, drawFlames, drawHouseLike, drawChimneySmoke, drawHpBar, drawLampGlow, drawSmoke, drawTrapDecal, drawWeirDecal,
  isoBox, hipRoof, PAL, tone, type ToScreen,
} from "./inkDraw";
import { COLORS, FONT, KAI, Ui, drawRich, font, richW, roundRect, wrapRich, type ButtonSpec, type Rect, type Rich } from "./ui";
import { RES_KINDS, RES_ZH } from "./icons";
import { Mixer } from "./audio";
import { LoadingScreen } from "./loading";
import { NightLighting, Vignette, makeGlowDot, type Light } from "../render/lighting";
import { drawBannerPole, drawEmbers, drawFireBoom, drawFirefliesField, drawPlaque, drawReeds, ShrubCache, drawStone, drawMistBands, makeMistSprite, type MistBand, drawTorchPost, makeFireflies } from "./ambience";

export interface AppOptions {
  /** 资源目录（相对 assets/），默认 "dev" */
  assetDir?: string;
  theme?: ThemeId;
  seed?: number;
  /** 平衡 AI 自己玩（看效果用） */
  auto?: boolean;
  speed?: number;
  /** 开局多给资源（截图看后期建筑用，不影响平衡） */
  rich?: boolean;
  /** 页面在后台时 requestAnimationFrame 会停：改用定时器驱动（仅开发调试截图用） */
  timerFrames?: boolean;
  /** 封面上的操作提示 */
  coverTip?: string;
  /** 启动画面（小游戏入口先建好、用来显示分包下载进度；不给就自己建） */
  loading?: LoadingScreen;
  /** 解码精灵这一段从进度条的哪里开始（前面一段是下载分包） */
  loadingFrom?: number;
  /** 屏幕左下角显示几行排查信息（系统、帧时间、声音状态） */
  diag?: boolean;
  /** 存档的本地存储 key；不给就不存（自动演示 / 截图模式） */
  saveKey?: string;
  /** 激励视频（微信填了广告位才有）；没有就在游戏里放演示广告（同样要等倒计时结束才给奖励） */
  ads?: RewardedAds;
  /** 没接真广告时要不要放“演示广告”（开发调试用；正式小游戏没广告位时设 false，广告按钮整个不出现） */
  demoAds?: boolean;
}

/** 演示广告的长度（秒）：真广告 15–30 秒，演示短一点 */
const DEMO_AD_S = 5;
/** 看完广告后的提示 */
const AD_DONE: Record<AdKind, string> = {
  good_harvest: "风调雨顺：今天各处产出翻倍", rich_peddler: "富商货郎进山：今天卖粮卖木价钱翻倍",
  double_happiness: "双喜临门：明早厢房添一对双胞胎", last_stand: "绝境死守：主屋修好大半，周围敌人被震晕",
};

/** 敌人画得比真实比例大一些（手机上要一眼看清是狼是匪），只影响画面不影响判定 */
const ENEMY_SCALE = 1.7;
/** 烘培序列帧角色的放大倍数（同理：比真实比例大一些更易读；2026-11-24 试过 1.8，用户选定保留 1.45） */
const CHAR_SCALE = 1.45;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const NUM = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];
/** 建造按钮上的缩略图：玩法 id → 精灵（没有就不显示） */
const TOOL_THUMB: Record<string, string> = {
  tower_bamboo: "tower_bamboo", fence_wood: "fence_wood_a0", trap_bear: "trap_bear", farm_rice: "farm_rice_ripe", fish_weir: "fish_weir",
  hunt_lodge: "hunt_lodge", wing_room: "house_wing_room", tower_oil_fire: "tower_oil_fire",
};
const TOOLS: { kind: string; label: string }[] = [
  { kind: "tower_bamboo", label: "竹箭楼" }, { kind: "fence_wood", label: "篱笆" }, { kind: "trap_bear", label: "捕兽夹" },
  { kind: "farm_rice", label: "稻田" }, { kind: "fish_weir", label: "鱼梁" }, { kind: "hunt_lodge", label: "猎棚" },
  { kind: "wing_room", label: "厢房" }, { kind: "tower_oil_fire", label: "火油塔" },
];

interface Fx { kind: "smoke" | "text" | "arrow" | "flee" | "boom"; enemy?: string; vx?: number; vy?: number; x: number; y: number; z?: number; t0: number; life: number; text?: string; color?: string; fromX?: number; fromY?: number; fire?: boolean }

export function drawFatal(platform: Platform, e: unknown): void {
  const canvas = platform.mainCanvas();
  const ctx = canvas.getContext("2d")!;
  const dpr = platform.pixelRatio();
  const { w, h } = platform.screenSize();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#1b1410";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#ffb4a8";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.font = font(12);
  const text = "启动失败：" + (e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e));
  let y = 16;
  for (const line of text.split("\n").slice(0, 30)) {
    for (const part of wrapRich(ctx, [line], 12, w - 24)) { drawRich(ctx, part, 12, y + 8, 12, "#ffb4a8"); y += 17; }
  }
  console.error(e);
}

export async function runApp(platform: Platform, opts: AppOptions = {}): Promise<void> {
  const THEME: ThemeId = opts.theme ?? "aged";
  const ASSET_DIR = opts.assetDir ?? "dev";
  const A = (p: string) => platform.asset(`${ASSET_DIR}/${p}`);
  const canvas = platform.mainCanvas();
  const ctx = canvas.getContext("2d")!;
  {
    const dpr = platform.pixelRatio(), { w, h } = platform.screenSize();
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  const loading = opts.loading ?? new LoadingScreen(platform);
  const from = opts.loadingFrom ?? 0;
  loading.set(from, "展开画卷…");

  const atlas = await platform.loadJson<SpriteAtlasIndex>(A("sprites.json"));
  let animIndex: AnimIndex | null = null;
  try { animIndex = await platform.loadJson<AnimIndex>(A("chars/chars.json")); } catch { animIndex = null; }

  // 加载全部精灵，边加载边画进度
  let total = 0, done = 0;
  const L = (f: string): Promise<ImageLike> => {
    total++;
    return platform.loadImage(A(f)).then((img) => { done++; loading.set(from + (1 - from) * (done / total), `展开画卷 ${done}/${total}`); return img; });
  };
  const images = new Map<string, SpriteImages>();
  const anims = new Map<string, AnimImages>();
  await Promise.all([
    ...Object.entries(atlas.sprites).map(async ([stem, m]) => {
      const [day, night, shadow] = await Promise.all([L(m.day_file), L(m.night_file), m.shadow_file ? L(m.shadow_file) : Promise.resolve(undefined)]);
      images.set(stem, { day, night, shadow });
    }),
    ...Object.entries(animIndex?.chars ?? {}).map(async ([id, m]) => {
      const C = (f: string) => L(`chars/${f}`);
      const [fd, fn, bd, bn] = await Promise.all([C(m.dirs.front.day), C(m.dirs.front.night), C(m.dirs.back.day), C(m.dirs.back.night)]);
      const entry: AnimImages = { front: { day: fd, night: fn }, back: { day: bd, night: bn }, actions: {} };
      await Promise.all(Object.entries(m.actions ?? {}).filter(([act]) => act !== "walk").map(async ([act, a]) => {
        const [afd, afn, abd, abn] = await Promise.all([C(a.dirs.front.day), C(a.dirs.front.night), C(a.dirs.back.day), C(a.dirs.back.night)]);
        entry.actions![act] = { front: { day: afd, night: afn }, back: { day: abd, night: abn } };
      }));
      anims.set(id, entry);
    }),
  ]);

  const cfg = defaultConfig();
  const seed = opts.seed ?? 7;
  let g: GameState = createGame(cfg, seed);
  if (opts.rich) Object.assign(g.res, { coin: 9000, wood: 3000, food: 800, hide: 120 });
  const T = cfg.tileSize;
  const iso = new IsoProjection({ pxPerMeter: atlas.px_per_meter, tileSize: T, elevationDeg: 30 });
  const map = parseGroundMap(cfg.map.terrain);
  const off = (w: number, h: number) => platform.createOffscreen(w, h);
  const ground = { day: paintGround(off, map, atlas.px_per_meter, false, 11, 2, THEME), night: paintGround(off, map, atlas.px_per_meter, true, 11, 2, THEME) };
  const paper = paintPaper(off, 256, 7, THEME);
  const renderer = new IsoRenderer(ctx, iso, images, { ...DEFAULT_GROUND, sky: THEME_SKY[THEME] });
  const ui = new Ui();
  // 声音（audio.ts）：背景音乐 + 音效；按钮点一下“嗒”一声
  const audio = new Mixer({
    makeVoice: () => platform.makeVoice(), url: (n) => platform.asset(`audio/${n}.mp3`),
    makeMusicVoice: platform.makeMusicVoice ? () => platform.makeMusicVoice!() : undefined,
    storageGet: (k) => platform.storageGet(k), storageSet: (k, v) => platform.storageSet(k, v),
    fades: platform.musicCanFade ? platform.musicCanFade() : platform.name !== "wechat",
  });
  ui.onTap = () => audio.sfx("ui_tap");
  platform.onHide(() => audio.setHidden(true));
  platform.onShow(() => audio.setHidden(false));

  // 山石上点缀几棵古松（纯装饰，不进玩法）。2026-11-24 用户嫌田边树太多：紧挨谷地的一圈不种，
  // 隔一格的那圈只留一半，松树都往山里退，把田地露出来
  const openDist = (i: number, j: number) => {
    let best = 99;
    for (let y = 0; y < map.rows; y++) for (let x = 0; x < map.cols; x++) if (map.terrain[y]![x] !== "r") best = Math.min(best, Math.max(Math.abs(x - i), Math.abs(y - j)));
    return best;
  };
  const decor: { i: number; j: number }[] = [];
  for (let j = 0; j < map.rows; j++) for (let i = 0; i < map.cols; i++) {
    if (map.terrain[j]![i] !== "r") continue;
    const hsh = i * 7 + j * 13, d = openDist(i, j);
    // v1.1：离谷地三格以上的深山里松林加密（田边规则不变，仍然不挨着田种）
    if ((d >= 3 && (hsh % 5 === 0 || hsh % 3 === 0)) || (d === 2 && hsh % 5 === 0 && (i + j) % 2 === 0)) decor.push({ i, j });
  }

  // 路的两头：村口山石上一对石灯，谷口山石上一座烽火盆
  const lanterns: { i: number; j: number }[] = [], braziers: { i: number; j: number }[] = [];
  {
    const road: { i: number; j: number }[] = [], rock: { i: number; j: number }[] = [];
    for (let j = 0; j < map.rows; j++) for (let i = 0; i < map.cols; i++) {
      const t = map.terrain[j]![i];
      if (t === "d") road.push({ i, j });
      else if (t === "r" && !decor.some((d) => d.i === i && d.j === j)) rock.push({ i, j });
    }
    const d2 = (a: { i: number; j: number }, b: { i: number; j: number }) => (a.i - b.i) ** 2 + (a.j - b.j) ** 2;
    let ends: [typeof road[0], typeof road[0]] | null = null, best = -1;
    for (const a of road) for (const b of road) if (d2(a, b) > best) { best = d2(a, b); ends = [a, b]; }
    if (ends) {
      // 靠主屋的一头是村口（一对石灯），靠出怪点的一头是谷口（烽火盆，入夜点燃示警）
      const h = cfg.map.house;
      const [village, gorge] = d2(ends[0], { i: h.i, j: h.j }) <= d2(ends[1], { i: h.i, j: h.j }) ? ends : [ends[1], ends[0]];
      const near = (e: { i: number; j: number }) => [...rock].sort((a, b) => d2(a, e) - d2(b, e));
      lanterns.push(...near(village).slice(0, 2));
      const b = near(gorge).find((t) => !lanterns.some((l) => l.i === t.i && l.j === t.j));
      if (b) braziers.push(b);
    }
  }

  // 谷地边缘（挨着可走格）的山石上几丛翠竹；离主屋最近的一块山石上一株红梅
  const bamboo: { i: number; j: number }[] = [];
  let plum: { i: number; j: number } | null = null;
  {
    const taken = (i: number, j: number) => [...decor, ...lanterns, ...braziers].some((t) => t.i === i && t.j === j);
    const edge: { i: number; j: number }[] = [];
    for (let j = 0; j < map.rows; j++) for (let i = 0; i < map.cols; i++) {
      if (map.terrain[j]![i] !== "r" || taken(i, j)) continue;
      const open = (x: number, y: number) => { const t = map.terrain[y]?.[x]; return t !== undefined && t !== "r"; };
      if (open(i - 1, j) || open(i + 1, j) || open(i, j - 1) || open(i, j + 1)) edge.push({ i, j });
    }
    const h = cfg.map.house;
    edge.sort((a, b) => (a.i - h.i) ** 2 + (a.j - h.j) ** 2 - ((b.i - h.i) ** 2 + (b.j - h.j) ** 2));
    plum = edge.shift() ?? null;
    bamboo.push(...edge.filter((_, n) => n % 6 === 1)); // 翠竹也减半（原来每 3 块边石一丛）
  }

  // v1.1「灯火」：沿土路每隔几格一支火把（隔一支配一面红旗），立在路格靠路边的一侧；满谷萤火；几块地名木牌
  const torches: { i: number; j: number; x: number; y: number; seed: number }[] = [];
  const banners: { i: number; j: number; x: number; y: number; seed: number }[] = [];
  {
    const isRoad = (i: number, j: number) => map.terrain[j]?.[i] === "d";
    // 从主屋一侧沿路广度优先排序（路的顺序 = 敌人走来的反方向）
    const h = cfg.map.house;
    const road: { i: number; j: number }[] = [];
    for (let j = 0; j < map.rows; j++) for (let i = 0; i < map.cols; i++) if (isRoad(i, j)) road.push({ i, j });
    road.sort((a, b) => (a.i - h.i) ** 2 + (a.j - h.j) ** 2 - ((b.i - h.i) ** 2 + (b.j - h.j) ** 2));
    const order: { i: number; j: number }[] = [];
    const seen = new Set<string>();
    const queue = road.length ? [road[0]!] : [];
    while (queue.length) {
      const t = queue.shift()!;
      const key = `${t.i},${t.j}`;
      if (seen.has(key)) continue;
      seen.add(key); order.push(t);
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (isRoad(t.i + di!, t.j + dj!)) queue.push({ i: t.i + di!, j: t.j + dj! });
    }
    let side = 0;
    order.forEach((t, n) => {
      if (n % 3 !== 1) return;
      // 往不是路的那一侧靠（左右交替）；四周都是路就放中间偏一点
      const dirs = [[-1, 0], [0, -1], [1, 0], [0, 1]].filter(([di, dj]) => !isRoad(t.i + di!, t.j + dj!));
      const d = dirs.length ? dirs[side++ % dirs.length]! : [0, 0];
      const x = (t.i + 0.5 + d[0]! * 0.4) * T, y = (t.j + 0.5 + d[1]! * 0.4) * T;
      torches.push({ i: t.i, j: t.j, x, y, seed: n * 1.37 });
      if (torches.length % 2 === 0 && dirs.length > 1) {
        const o = dirs[(side) % dirs.length]!;
        banners.push({ i: t.i, j: t.j, x: (t.i + 0.5 + o[0]! * 0.38) * T, y: (t.j + 0.5 + o[1]! * 0.38) * T, seed: n * 2.1 });
      }
    });
  }
  const flyCells: { i: number; j: number }[] = [];
  for (let j = 0; j < map.rows; j++) for (let i = 0; i < map.cols; i++) if (map.terrain[j]![i] !== "r") flyCells.push({ i, j });
  const fireflies = makeFireflies(flyCells, T, 48, 11);
  // 点景：谷地边的山石格上几丛灌木 + 石块（框住谷地，像视频里四周的树丛）；草地上零星小灌木 / 石头；溪边芦苇。
  // 都是矮东西（不到 1 米），不挡田地；那一格被玩家盖了东西就不画
  type Prop = { i: number; j: number; x: number; y: number; seed: number; kind: "shrub" | "stone" | "reeds"; size: number };
  const props: Prop[] = [];
  {
    let st = 2024;
    const rnd = () => { st = (st * 1664525 + 1013904223) >>> 0; return st / 4294967296; };
    const at = (i: number, j: number) => map.terrain[j]?.[i];
    const taken = new Set([...decor, ...lanterns, ...braziers, ...bamboo, ...(plum ? [plum] : [])].map((t) => `${t.i},${t.j}`));
    const h = cfg.map.house;
    for (let j = 0; j < map.rows; j++) for (let i = 0; i < map.cols; i++) {
      const t = at(i, j);
      const nearHouse = Math.abs(i - h.i) <= 2 && Math.abs(j - h.j) <= 2;
      const put = (kind: Prop["kind"], size: number, edge = 0.18) => props.push({ i, j, x: (i + edge + rnd() * (1 - 2 * edge)) * T, y: (j + edge + rnd() * (1 - 2 * edge)) * T, seed: rnd() * 100, kind, size });
      if (t === "r") {
        if (taken.has(`${i},${j}`)) continue;
        const open = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([di, dj]) => { const x = at(i + di!, j + dj!); return x !== undefined && x !== "r"; });
        if (open && rnd() < 0.8) { put("shrub", 1.3 + rnd() * 0.7); if (rnd() < 0.6) put(rnd() < 0.45 ? "stone" : "shrub", 0.9 + rnd() * 0.5); }
      } else if (t === "g" && !nearHouse) {
        const r = rnd();
        if (r < 0.14) put("shrub", 0.75 + rnd() * 0.4, 0.12);
        else if (r < 0.24) put("stone", 0.55 + rnd() * 0.3, 0.12);
      } else if (t === "w") {
        const bank = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([di, dj]) => { const x = at(i + di!, j + dj!); return x === "g" || x === "d"; });
        if (bank && rnd() < 0.45) put("reeds", 1, 0.05);
      }
    }
  }
  const centroid = (t: string) => {
    let sx = 0, sy = 0, n = 0;
    for (let j = 0; j < map.rows; j++) for (let i = 0; i < map.cols; i++) if (map.terrain[j]![i] === t) { sx += i + 0.5; sy += j + 0.5; n++; }
    return n ? { x: (sx / n) * T, y: (sy / n) * T } : null;
  };
  const waterMid = (() => { const ws: { i: number; j: number }[] = []; for (let j = 0; j < map.rows; j++) for (let i = 0; i < map.cols; i++) if (map.terrain[j]![i] === "w") ws.push({ i, j }); ws.sort((a, b) => a.j - b.j); const m = ws[Math.floor(ws.length * 0.45)]; return m ? { x: (m.i + 0.5) * T, y: (m.j + 0.5) * T } : null; })();
  const fieldMid = centroid("f");
  const spawnMid = cfg.map.spawns.length ? { x: (cfg.map.spawns.reduce((a, p) => a + p.i, 0) / cfg.map.spawns.length + 0.5) * T, y: (cfg.map.spawns.reduce((a, p) => a + p.j, 0) / cfg.map.spawns.length + 0.5) * T } : null;
  const lighting = new NightLighting(off);
  const shrubs = new ShrubCache(off);
  // 山岚：深山松林里挑几处 + 山口两条
  const mistDay = makeMistSprite(off, [246, 248, 238]), mistNight = makeMistSprite(off, [92, 122, 104]);
  const mists: MistBand[] = [];
  {
    // 山口一带（远端、屏幕上方）两侧的山石格：雾从林子里漫到谷口
    if (spawnMid) {
      const rocks: { i: number; j: number; d: number }[] = [];
      for (let j = 0; j < map.rows; j++) for (let i = 0; i < map.cols; i++) if (map.terrain[j]![i] === "r") rocks.push({ i, j, d: Math.hypot((i + 0.5) * T - spawnMid.x, (j + 0.5) * T - spawnMid.y) });
      rocks.sort((a, b) => a.d - b.d);
      rocks.filter((_, k) => k % 4 === 0).slice(0, 4).forEach((r, k) => mists.push({ x: (r.i + 0.5) * T, y: (r.j + 0.5) * T, w: 10 + (k % 2) * 3, seed: r.i * 1.7 + r.j }));
      mists.push({ x: spawnMid.x + 1, y: spawnMid.y + 1, w: 12, seed: 3.3 });
    }
    // 两侧深山松林里再各飘一条
    for (const d of decor.filter((_, k) => k % 5 === 0).slice(0, 3)) mists.push({ x: (d.i + 0.5) * T, y: (d.j + 0.5) * T, w: 9, seed: d.i * 1.3 + d.j * 0.7 });
  }
  const vignette = new Vignette(off);
  const flameDot = makeGlowDot(off, [255, 150, 60]);
  const flyDot = makeGlowDot(off, [170, 255, 150], 24);
  const emberDot = makeGlowDot(off, [255, 120, 40], 16);

  // ---------------------------------------------------------------- 状态
  let tool: string | null = null;
  let hoverTile: { i: number; j: number } | null = null;
  let selected: number | null = null;
  const auto = !!opts.auto;
  let speed = opts.speed ?? 1;
  // 封面：自动模式直接开始；否则点“开荒”前模拟不走（画面照常渲染当背景）
  let started = auto;
  // ---------------------------------------------------------------- 存档：白天每 5 秒、每个黎明、切到后台时存；赢了 / 输了清掉
  const SAVE_KEY = auto ? undefined : opts.saveKey;
  let saved: SaveData | null = null;
  if (SAVE_KEY) {
    try {
      const raw = platform.storageGet(SAVE_KEY);
      const d = raw ? (JSON.parse(raw) as SaveData) : null;
      if (d && restoreGame(cfg, d)) saved = d;
      else if (raw) platform.storageRemove(SAVE_KEY); // 坏档 / 旧版本：丢掉
    } catch { saved = null; }
  }
  let saveT = 0;
  const saveNow = () => {
    if (!SAVE_KEY || !started || bannerText) return;
    const d = serializeGame(g);
    if (d) { platform.storageSet(SAVE_KEY, JSON.stringify(d)); saveT = 5; }
  };
  const clearSave = () => { if (SAVE_KEY) platform.storageRemove(SAVE_KEY); saved = null; };
  platform.onHide(saveNow);
  let familyOpen = false;
  let bannerText: string | null = null;
  let toastMsg = "", toastT = 0;
  /** 正在放的激励视频（放的时候玩法暂停）；demo = 游戏里画的演示广告 */
  let adBusy: { kind: AdKind; t0: number; demo: boolean } | null = null;
  const toast = (msg: string) => { toastMsg = msg; toastT = 2.6; };
  let nightA = 0;
  let clock = 0;
  const fx: Fx[] = [];
  const lastPos = new Map<number, Vec2>();
  const facing = new Map<number, number>();
  const animFacing = new Map<number, { dir: "front" | "back"; flip: boolean }>();
  /** 敌人最近一次被打中的时刻（受击闪白） */
  const hitAt = new Map<number, number>();

  // ---------------------------------------------------------------- 画布 UI 布局（顶栏 / 底栏的位置也决定相机框住的可视区）
  const layout = { topBottom: 60, bottomTop: 400 };
  const thumb = (stem: string | undefined) => (stem ? images.get(stem)?.day ?? null : null);
  const costRich = (c: Cost | null | undefined): Rich => {
    const out: Rich = [];
    if (c) for (const [k, v] of Object.entries(c)) if (v) { if (out.length) out.push(" "); out.push({ icon: k }, `${v}`); }
    return out;
  };
  const costPlain = (c: Cost | null | undefined) => c ? Object.entries(c).filter(([, v]) => v).map(([k, v]) => `${v}${RES_ZH[k]}`).join(" ") : "";

  // ---------------------------------------------------------------- 相机
  const cam: Camera = { x: 0, y: 0, zoom: 1 };
  let fitZoom = 1;
  /** 刚框好地图时的相机位置：远山视差按相对它的平移量算 */
  const fitCam = { x: 0, y: 0 };
  /** 谷地（非山石格）在投影坐标里的包围盒：限制拖动范围用 */
  const valley = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  const fit = () => {
    const { w } = platform.screenSize();
    // 框住谷地（非山石格）；拖动范围也按它算
    const bbox = (keep: (t: string) => boolean) => {
      const pts: Vec2[] = [];
      for (let j = 0; j < map.rows; j++) for (let i = 0; i < map.cols; i++) {
        if (!keep(map.terrain[j]![i]!)) continue;
        pts.push(iso.worldToScreen({ x: i * T, y: j * T }), iso.worldToScreen({ x: (i + 1) * T, y: (j + 1) * T }),
          iso.worldToScreen({ x: (i + 1) * T, y: j * T }), iso.worldToScreen({ x: i * T, y: (j + 1) * T }));
      }
      return {
        minX: Math.min(...pts.map((p) => p.x)), maxX: Math.max(...pts.map((p) => p.x)),
        minY: Math.min(...pts.map((p) => p.y)) - 2 * iso.kz, maxY: Math.max(...pts.map((p) => p.y)) + 0.6 * iso.kz,
      };
    };
    // 竖屏下缩放由谷地高度决定，横向有富余：按整条谷地（含贴边的溪水）居中，左右两边都露出来
    const { minX, maxX, minY, maxY } = bbox((t) => t !== "r");
    Object.assign(valley, { minX, maxX, minY, maxY });
    // 可视区 = 顶栏下沿到底栏上沿
    const topY = layout.topBottom + 4, botY = layout.bottomTop - 4;
    const usableH = Math.max(100, botY - topY);
    cam.zoom = fitZoom = Math.min((w * 1.15) / (maxX - minX), usableH / (maxY - minY));
    cam.x = w / 2 - ((minX + maxX) / 2) * cam.zoom;
    cam.y = topY + usableH / 2 - ((minY + maxY) / 2) * cam.zoom;
    fitCam.x = cam.x; fitCam.y = cam.y;
  };
  const resize = () => {
    const dpr = platform.pixelRatio();
    const { w, h } = platform.screenSize();
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    measureUi();
    fit();
  };
  platform.onResize(resize);
  const S: ToScreen = (x, y, z = 0) => { const p = iso.worldToScreen({ x, y, z }); return { x: cam.x + p.x * cam.zoom, y: cam.y + p.y * cam.zoom }; };

  // 开发台截图用：控制台里 __demo.speed = 1 / __demo.g 查看状态（只在 dev server 里存在）
  if (import.meta.env?.DEV) {
    Object.defineProperty(globalThis, "__demo", { configurable: true, value: { get g() { return g; }, get villagers() { return villagers; }, get cam() { return cam; }, get audio() { return audio; }, get fx() { return fx; }, get clock() { return clock; }, get speed() { return speed; }, set speed(v: number) { speed = v; } } });
  }

  // ---------------------------------------------------------------- 家人（纯表现层：白天走动干活，夜里当家的守门）
  interface Villager {
    key: string; kind: "hero" | "wife" | "child"; x: number; y: number; tx: number; ty: number; wait: number;
    face: { dir: "front" | "back"; flip: boolean }; attackT: number;
    /** 走到稻田边后干活（当家的刨地、妻儿插秧），面朝田的中心 */
    workAt: Vec2 | null;
  }
  const villagers = new Map<string, Villager>();
  const houseDoor = () => { const h = g.buildings.get(g.houseId)!; return { x: (h.i + h.w / 2) * T, y: h.j * T - 0.6 }; };
  const frontOf = (b: Building) => ({ x: (b.i + b.w / 2) * T + (vrand() - 0.5) * T * 0.6, y: b.j * T - 0.5 });
  let vseed = 99;
  const vrand = () => { vseed = (vseed * 1664525 + 1013904223) >>> 0; return vseed / 4294967296; };
  const syncVillagers = (dt: number) => {
    const want: { key: string; kind: Villager["kind"] }[] = [{ key: "hero", kind: "hero" }];
    if (g.married) want.push({ key: "wife", kind: "wife" });
    g.members.filter((m) => m.kind === "child").forEach((m) => want.push({ key: `c${m.id}`, kind: "child" }));
    for (const w of want) if (!villagers.has(w.key)) { const d = houseDoor(); villagers.set(w.key, { ...w, x: d.x, y: d.y, tx: d.x, ty: d.y, wait: vrand() * 2, face: { dir: "front", flip: false }, attackT: 0, workAt: null }); }
    for (const k of [...villagers.keys()]) if (!want.some((w) => w.key === k)) villagers.delete(k);
    const day = g.phase === "day";
    const work = [...g.buildings.values()].filter((b) => b.category === "production" || b.category === "tower");
    const fields = [...g.buildings.values()].filter((b) => b.kind === "farm_rice" || b.kind === "fish_weir");
    for (const v of villagers.values()) {
      v.attackT = Math.max(0, v.attackT - dt);
      if (!day) {
        v.workAt = null;
        const d = houseDoor();
        v.tx = d.x + (v.kind === "hero" ? 0 : 0.01); v.ty = d.y;
        if (v.kind === "hero") {
          // 守门：守卫半径内有敌人就挥锄（与模拟里当家的补刀对应）
          const h = g.buildings.get(g.houseId)!;
          const near = g.enemies.find((e) => Math.hypot(e.x - (h.i + h.w / 2) * T, e.y - (h.j + h.d / 2) * T) < cfg.family.hero.guardRadius + 2);
          if (near) { v.attackT = 0.3; v.face = facingFromScreenDelta((near.x - v.x) + (near.y - v.y), (near.x - v.x) - (near.y - v.y), v.face); }
        }
      } else {
        v.wait -= dt;
        if (v.wait <= 0 && Math.hypot(v.tx - v.x, v.ty - v.y) < 0.1) {
          const farms = fields.filter((b) => b.kind === "farm_rice");
          // 当家的一半时间下田、一半时间在各处转；阿莲多半在田里；孩子在门口玩，偶尔跟着下田
          const pool = v.kind === "wife" ? (fields.length ? fields : work)
            : v.kind === "hero" ? (farms.length && vrand() < 0.5 ? farms : work)
            : farms.length && vrand() < 0.35 ? farms : [];
          const b = pool.length ? pool[Math.floor(vrand() * pool.length)]! : null;
          // 闲逛点只落在谷地里能走的空格上（主屋门前就是山石，别走到石头上去）
          const wander = () => {
            for (let tries = 0; tries < 8; tries++) {
              const p = { x: houseDoor().x + (vrand() - 0.5) * 5, y: houseDoor().y + (vrand() - 0.5) * 4 };
              const ti = Math.floor(p.x / T), tj = Math.floor(p.y / T);
              if (freeTile(ti, tj)) return p;
            }
            return houseDoor();
          };
          const pick = b ? frontOf(b) : wander();
          v.workAt = b && b.kind === "farm_rice" ? { x: (b.i + b.w / 2) * T, y: (b.j + b.d / 2) * T } : null;
          v.tx = pick.x; v.ty = pick.y; v.wait = (v.workAt ? 4 : 2) + vrand() * 3;
        }
      }
      const dx = v.tx - v.x, dy = v.ty - v.y, dist = Math.hypot(dx, dy);
      const sp = (v.kind === "child" ? 1.5 : 1.2) * dt * speed;
      if (dist > 0.05) {
        const k = Math.min(1, sp / dist);
        v.x += dx * k; v.y += dy * k;
        v.face = facingFromScreenDelta(dx + dy, dx - dy, v.face);
      } else if (v.workAt) {
        const fx = v.workAt.x - v.x, fy = v.workAt.y - v.y;
        v.face = facingFromScreenDelta(fx + fy, fx - fy, v.face);
      }
    }
  };
  const addVillagers = () => {
    for (const v of villagers.values()) {
      const meta = animIndex?.chars[v.kind], img = anims.get(v.kind);
      if (!meta || !img) continue;
      const home = Math.hypot(v.tx - v.x, v.ty - v.y) < 0.1 && g.phase !== "day" && v.kind !== "hero";
      if (home) continue; // 夜里妻儿进屋
      const moving = Math.hypot(v.tx - v.x, v.ty - v.y) > 0.05;
      scene.addCustom({
        id: `v_${v.key}`, pos: { x: v.x, y: v.y, z: 0 }, radius: 0,
        draw: (c, p, ppm) => {
          c.globalAlpha = 0.3 * (1 - 0.4 * nightA); c.fillStyle = "#141c12";
          c.beginPath(); c.ellipse(p.x, p.y, ppm * 0.35 * CHAR_SCALE, ppm * 0.14 * CHAR_SCALE, 0, 0, Math.PI * 2); c.fill(); c.globalAlpha = 1;
          const working = !moving && v.workAt && g.phase === "day" && meta.actions?.work && img.actions?.work;
          const action = v.attackT > 0 ? "attack" : working ? "work" : "walk";
          // 各人干活节奏错开一点，免得全村齐刷刷同一帧
          const phase = v.key.length * 0.37 + (v.kind === "child" ? 0.5 : 0);
          drawAnimFrame(c, meta, img, p, ppm, CHAR_SCALE, v.face.dir, v.face.flip, action === "walk" && !moving ? 0 : clock + phase, nightA, action);
        },
      });
    }
  };
  let autoTimer = 0;

  // ---------------------------------------------------------------- 底栏按钮（每帧按状态生成）
  const bottomButtons = (): ButtonSpec[] => {
    const day = g.phase === "day";
    const out: ButtonSpec[] = TOOLS.map((t) => {
      const info = kindInfo(cfg, t.kind)!;
      return {
        key: `tool:${t.kind}`, label: t.label, thumb: thumb(TOOL_THUMB[t.kind]), sub: costRich(buildCost(g, t.kind)), on: tool === t.kind,
        disabled: !day || (info.requires === "married" && !g.married),
        onClick: () => { tool = tool === t.kind ? null : t.kind; selected = null; },
      };
    });
    const next = g.houseLevel === 1 ? cfg.economy.house.lv2 : g.houseLevel === 2 ? cfg.economy.house.lv3 : null;
    out.push(next
      ? { key: "house", label: g.houseLevel === 1 ? "修房娶妻" : "扩建大院", thumb: thumb(g.houseLevel === 1 ? "house_lv2_tile" : "house_lv3_courtyard"), sub: costRich(next.cost),
        disabled: !day || !canAfford(g, next.cost), onClick: () => { const r = upgradeHouse(g); if (!r.ok) { toast(r.reason); audio.sfx("deny"); } else audio.sfx("upgrade"); } }
      : { key: "house", label: "大院已成", disabled: true, onClick: () => {} });
    const rc = repairCost(g);
    out.push({ key: "repair", label: "修补", sub: (rc.coin ?? 0) > 0 ? costRich(rc) : ["完好"], disabled: !day || (rc.coin ?? 0) === 0 || !canAfford(g, rc), onClick: () => repairAll(g) });
    out.push({ key: "family", label: "安排家人", sub: [`${g.members.length + 1} 口`], on: familyOpen, onClick: () => { familyOpen = !familyOpen; } });
    // 货郎：来访的白天出现，一键卖掉结余（留两天口粮、100 木）
    if (day && g.peddler) out.push({
      key: "peddler", label: "货郎进山", sub: [`卖余粮余木${g.ads.priceMul > 1 ? " ×2" : ""}`],
      onClick: () => {
        const keep = { food: (1 + g.members.length) * cfg.economy.upkeep.foodPerMemberPerDawn * 2 + 30, wood: 100 };
        const before = g.res.coin;
        for (const r of ["food", "wood"] as const) { const n = Math.floor(g.res[r] - keep[r]); if (n > 0) sellToPeddler(g, r, n); }
        toast(g.res.coin > before ? `卖给货郎，得 ${Math.floor(g.res.coin - before)} 钱` : "没有多余的粮木可卖");
        if (g.res.coin > before) audio.sfx("coin");
      },
    });
    // 激励视频（演示里直接模拟看完；接 wx.createRewardedVideoAd 时改这里）
    if (opts.ads || opts.demoAds !== false) for (const kind of ["good_harvest", "rich_peddler", "double_happiness", "last_stand"] as AdKind[]) {
      const offer = adOffers(g).find((o) => o.kind === kind)!;
      if (!offer.available) continue;
      out.push({ key: `ad:${kind}`, label: `▶ ${offer.name}`, sub: ["看广告"], primary: kind === "last_stand", disabled: !!adBusy, onClick: () => requestAd(kind) });
    }
    out.push({ key: "speed", label: `${speed}× 速度`, onClick: () => { speed = speed === 1 ? 2 : speed === 2 ? 4 : 1; } });
    out.push(day
      ? { key: "night", label: "入夜 ▶", sub: [`还有 ${Math.ceil(g.dayLeft)} 秒天黑`], primary: true, onClick: () => { startNight(g); tool = null; } }
      : { key: "night", label: "守夜中", sub: [`${g.enemies.length + g.spawnQueue.length} 敌`], primary: true, disabled: true, onClick: () => {} });
    return out;
  };

  // ---------------------------------------------------------------- 激励视频：放完再发奖励，中途关掉不发
  const finishAd = (kind: AdKind, r: AdResult) => {
    adBusy = null;
    if (r === "rewarded") { const res = adReward(g, kind); toast(res.ok ? AD_DONE[kind] : res.reason); if (res.ok) audio.sfx("reward"); }
    else if (r === "skipped") toast("看完广告才能领奖励");
    else toast("暂时没有广告，稍后再试");
  };
  const requestAd = (kind: AdKind) => {
    if (adBusy) return;
    if (!adOffers(g).find((o) => o.kind === kind)?.available) return;
    adBusy = { kind, t0: clock, demo: !opts.ads };
    if (opts.ads) opts.ads.show(kind).then((r) => finishAd(kind, r), () => finishAd(kind, "unavailable"));
  };
  /** 演示广告：全屏遮罩 + 倒计时；倒计时完了才能领奖励，提前关 = 不领 */
  const drawDemoAd = (kind: AdKind) => {
    const c = ui.c, W = ui.w, H = ui.h;
    ui.block("ad", { x: 0, y: 0, w: W, h: H });
    c.fillStyle = "rgba(10,12,20,0.88)"; c.fillRect(0, 0, W, H);
    const left = Math.max(0, DEMO_AD_S - (clock - adBusy!.t0));
    const cw = Math.min(300, W - 48), ch = 190, cx = W / 2 - cw / 2, cy = H / 2 - ch / 2;
    ui.panel({ x: cx, y: cy, w: cw, h: ch }, 10, "rgba(241,232,212,0.97)");
    c.textAlign = "center"; c.textBaseline = "middle"; c.fillStyle = COLORS.ink;
    c.font = font(16, true); c.fillText(`▶ ${cfg.economy.ads[kind].name}`, W / 2, cy + 28);
    c.font = font(12); c.globalAlpha = 0.75;
    c.fillText("演示广告：正式版这里播放激励视频", W / 2, cy + 56);
    c.fillText("看完才有奖励，中途关闭不发奖励", W / 2, cy + 74);
    c.globalAlpha = 1;
    const bw = cw - 48, bx = W / 2 - bw / 2, by = cy + 96;
    roundRect(c, bx, by, bw, 8, 4); c.fillStyle = COLORS.hpBack; c.fill();
    roundRect(c, bx, by, bw * (1 - left / DEMO_AD_S), 8, 4); c.fillStyle = COLORS.cinnabar; c.fill();
    c.font = font(12); c.fillStyle = COLORS.ink; c.fillText(left > 0 ? `还剩 ${Math.ceil(left)} 秒` : "已看完", W / 2, by + 22);
    const btn: ButtonSpec = left > 0
      ? { key: "ad:close", label: "关闭（不领奖励）", size: 13, onClick: () => finishAd(kind, "skipped") }
      : { key: "ad:claim", label: "领取奖励", size: 14, primary: true, onClick: () => finishAd(kind, "rewarded") };
    const s = ui.measureButton(btn);
    ui.button(btn, { x: W / 2 - s.w / 2, y: cy + ch - 18 - s.h, w: s.w, h: s.h });
  };

  // ---------------------------------------------------------------- 顶栏（v1.1 宋画印信风：朱砂印 + 标题 + 天数；下面一排带小标签的数值；最下一道主屋血条）
  const RES_LABEL: Record<string, string> = { coin: "铜钱", wood: "木料", food: "口粮", hide: "皮毛" };
  /** 这一夜一共来了多少敌人（入夜时清零、边打边取最大值）：标题下的敌情进度条用 */
  let waveTotal = 0;
  const topTitle = () => g.phase === "night" ? `第${NUM[g.day] ?? g.day}夜 · ${cfg.waves.nights[g.day - 1]?.title.split("·")[1]?.trim() ?? "无尽"}`
    : g.phase === "day" ? `第${NUM[g.day] ?? g.day}天 · 白昼` : g.phase === "victory" ? "大获全胜" : "寨破";
  const drawSeal = (c: CanvasRenderingContext2D, cx: number, cy: number, s: number, ch: string) => {
    c.save();
    c.translate(cx, cy); c.rotate((-4 * Math.PI) / 180);
    roundRect(c, -s / 2, -s / 2, s, s, 2.5); c.fillStyle = COLORS.cinnabar; c.fill();
    roundRect(c, -s / 2 + 2, -s / 2 + 2, s - 4, s - 4, 1.5); c.lineWidth = 1; c.strokeStyle = "rgba(246,236,214,0.55)"; c.stroke();
    c.font = `700 ${Math.round(s * 0.62)}px ${KAI}`; c.fillStyle = "#f6ecd6"; c.textAlign = "center"; c.textBaseline = "middle";
    c.fillText(ch, 0, 1);
    c.restore();
  };
  const drawTop = (draw: boolean): number => {
    const c = ui.c, ins = platform.safeInsets();
    const x = 8, y = ins.top + 8, w = ui.w - 16;
    const rowA = 26, rowB = 30, h = 6 + rowA + 2 + rowB + 3 + 4 + 6;
    if (!draw) return y + h;
    ui.block("top", { x, y, w, h });
    ui.panel({ x, y, w, h });
    const night = g.phase === "night";
    // 第一行：印 + 标题 + 右侧天数 / 来敌
    const ay = y + 6 + rowA / 2;
    drawSeal(c, x + 8 + 11, ay, 22, night ? "守" : g.phase === "day" ? "耕" : g.phase === "victory" ? "胜" : "破");
    const title = topTitle();
    c.font = font(15, true); c.fillStyle = COLORS.text; c.textAlign = "left"; c.textBaseline = "middle";
    c.fillText(title, x + 8 + 22 + 8, ay);
    const left = night ? g.enemies.length + g.spawnQueue.length : 0;
    if (night) waveTotal = Math.max(waveTotal, left);
    const right = night ? `来敌 ${left}` : `${Math.min(g.day, 10)} / 10`;
    c.font = font(12); c.fillStyle = COLORS.gold; c.textAlign = "right";
    c.fillText(right, x + w - 10, ay);
    // 夜里标题下一道泥金细线：敌情进度（打退的占比）
    if (night && waveTotal > 0) {
      const tx = x + 8 + 22 + 8, tw = Math.max(40, w - 10 - 60 - (tx - x));
      c.fillStyle = COLORS.hpDark; c.fillRect(tx, ay + 11, tw, 2);
      c.fillStyle = COLORS.gold; c.fillRect(tx, ay + 11, tw * (1 - left / waveTotal), 2);
    }
    // 第二行：小标签 + 数值，竖细线分隔
    const by = y + 6 + rowA + 2;
    c.fillStyle = COLORS.goldDim; c.fillRect(x + 8, by - 1, w - 16, 1);
    const house = g.buildings.get(g.houseId);
    const cols: { label: string; icon?: string; value: string; warn?: boolean }[] = RES_KINDS.map((k) => ({ label: RES_LABEL[k] ?? RES_ZH[k] ?? k, icon: k, value: `${Math.floor(g.res[k])}` }));
    const hpPct = house ? Math.max(0, Math.round((house.hp / house.maxHp) * 100)) : 0;
    cols.push({ label: "主屋", value: `${hpPct}%`, warn: hpPct < 35 });
    const cw = (w - 16) / cols.length;
    cols.forEach((col, k) => {
      const cx = x + 8 + k * cw;
      if (k) { c.fillStyle = COLORS.goldDim; c.fillRect(cx, by + 6, 1, rowB - 10); }
      c.font = font(9); c.fillStyle = COLORS.textDim; c.textAlign = "left"; c.textBaseline = "middle";
      c.fillText(col.label, cx + 8, by + 9);
      const vy = by + 21;
      let vx = cx + 8;
      if (col.icon) { drawRich(c, [{ icon: col.icon }], vx, vy, 11, COLORS.text); vx += 15; }
      c.font = font(14, true); c.fillStyle = col.warn ? "#ff8a70" : COLORS.text; c.textAlign = "left";
      c.fillText(col.value, vx, vy + 0.5);
    });
    // 最下一道主屋血条
    const hy = y + h - 6 - 3, hw = w - 16;
    c.fillStyle = COLORS.hpDark; c.fillRect(x + 8, hy, hw, 3);
    if (house && house.hp > 0) { c.fillStyle = COLORS.cinnabar; c.fillRect(x + 8, hy, (hw * house.hp) / house.maxHp, 3); }
    return y + h;
  };

  /** 底栏上方右侧两行目标说明（像视频里右下角的“守住XX / 操作提示”） */
  const drawObjective = () => {
    if (familyOpen || !started) return;
    const c = ui.c;
    const night = g.phase === "night";
    const houseName = g.houseLevel === 1 ? "茅草小院" : g.houseLevel === 2 ? "青瓦正房" : "青砖大院";
    const goal = night ? `守住${houseName}`
      : !g.married ? "攒钱修房 · 迎娶阿莲" : g.houseLevel < 3 ? "添丁兴家 · 扩建大院" : "守寨传家";
    const hint = night ? (cfg.waves.nights[g.day - 1]?.title.split("·")[0]?.trim() ?? "无尽之夜") + " · 族人驻守触发羁绊"
      : tool ? "点地块放置 · 再点一次按钮收起" : "选建筑 → 点地块放置 · 双指缩放 · 拖动察看";
    const rx = ui.w - 14, y = layout.bottomTop - 10;
    c.save();
    c.textAlign = "right"; c.textBaseline = "alphabetic";
    c.shadowColor = "rgba(0,0,0,0.85)"; c.shadowBlur = 6;
    c.font = font(10); c.fillStyle = "rgba(239,228,204,0.78)"; c.fillText(hint, rx, y);
    c.font = `700 15px ${KAI}`; c.fillStyle = COLORS.text; c.fillText(goal, rx, y - 15);
    c.restore();
  };

  // ---------------------------------------------------------------- 底栏
  const drawBottom = (draw: boolean): number => {
    const ins = platform.safeInsets();
    const x = 8, w = ui.w - 16;
    const btns = bottomButtons();
    const innerH = ui.flow(btns, x + 8, 0, w - 16, 6, false);
    const h = innerH + 12;
    const y = ui.h - ins.bottom - 8 - h;
    if (draw) {
      ui.block("bottom", { x, y, w, h });
      ui.panel({ x, y, w, h });
      ui.flow(btns, x + 8, y + 6, w - 16, 6, true);
    }
    return y;
  };

  // ---------------------------------------------------------------- 建筑信息面板（点已有建筑）
  const drawInfo = () => {
    const b = selected !== null ? g.buildings.get(selected) : undefined;
    if (!b) { selected = null; return; }
    const c = ui.c;
    const name = cfg.defense.towers[b.kind]?.name ?? cfg.defense.walls[b.kind]?.name ?? cfg.economy.buildings[b.kind]?.name ?? (b.category === "house" ? cfg.economy.house[`lv${g.houseLevel}` as "lv1"].name : b.kind);
    const crew = g.members.filter((m) => m.post === b.id).map((m) => `${m.name}（${cfg.family.roles[m.role ?? ""]?.bond.name ?? ""}）`);
    const up = cfg.defense.towers[b.kind]?.upgrade ?? cfg.defense.walls[b.kind]?.upgrade;
    const upDef = up ? cfg.defense.towers[up] ?? cfg.defense.walls[up] : null;
    // 放在提示条（顶栏下 10px、高 30px）下面，免得两者重叠
    const w = Math.max(170, ui.w * 0.46), x = ui.w - 8 - w, y = layout.topBottom + 48;
    const lines: Rich[] = [[{ b: name }, `　${Math.round(b.hp)}/${b.maxHp}`]];
    if (crew.length) lines.push(...wrapRich(c, [`驻守：${crew.join("、")}`], 12, w - 16));
    const btn: ButtonSpec[] = upDef ? [{ key: `up:${b.id}`, label: `升级为${upDef.name}`, sub: costRich(upDef.cost), disabled: g.phase !== "day",
      onClick: () => { const r = upgrade(g, b.id); toast(r.ok ? `已升级为${upDef.name}` : r.reason); audio.sfx(r.ok ? "upgrade" : "deny"); } }] : [];
    btn.push({ key: "info:close", label: "收起", onClick: () => { selected = null; } });
    const bh = ui.flow(btn, 0, 0, w - 16, 6, false);
    const h = 8 + lines.length * 18 + 4 + bh + 8;
    ui.block("info", { x, y, w, h });
    ui.panel({ x, y, w, h });
    lines.forEach((l, k) => drawRich(c, l, x + 8, y + 8 + 9 + k * 18, 12, COLORS.text));
    ui.flow(btn, x + 8, y + 8 + lines.length * 18 + 4, w - 16, 6, true);
  };

  // ---------------------------------------------------------------- 家族面板：子女分工（长成那天的分工定身份）、少年驻守
  const WORKS: { work: string; label: string }[] = [
    { work: "hunt_lodge", label: "打猎" }, { work: "farmer", label: "砍柴" }, { work: "fish_weir", label: "打渔" }, { work: "farm_rice", label: "种田" },
  ];
  const ROLE_OF_WORK: Record<string, string> = Object.fromEntries(Object.entries(cfg.family.roles).map(([id, r]) => [r.work, id]));
  const bName = (b: Building) => cfg.defense.towers[b.kind]?.name ?? cfg.defense.walls[b.kind]?.name ?? (b.category === "house" ? "主屋" : b.kind);
  const postsFor = (slot: string) => [...g.buildings.values()].filter((b) => (slot === "tower" ? b.category === "tower" : slot === "wall" ? b.category === "wall" : b.category === "house"));
  const SLOT_ZH: Record<string, string> = { tower: "塔", wall: "墙", house: "主屋" };
  /** 家族面板内容：一行说明 + 若干按钮；draw=false 只量高度 */
  const familyRows = (): { text: Rich; buttons: ButtonSpec[] }[] => {
    const rows: { text: Rich; buttons: ButtonSpec[] }[] = [];
    rows.push({ text: [{ b: "家族" }, "　", { dim: "白天分工产出加成；长成少年那天的分工定身份；少年驻守触发羁绊" }], buttons: [] });
    rows.push({ text: [{ b: cfg.family.hero.name }, "　白天下田干活 · 夜里守在主屋门口补刀"], buttons: [] });
    if (g.married) rows.push({ text: [{ b: cfg.family.wife.name }, "　白天自动收割 · 夜里熬汤回血"], buttons: [] });
    else rows.push({ text: [{ dim: "（未成家）" }, "　修好青瓦正房即迎娶阿莲"], buttons: [] });
    for (const m of g.members.filter((x) => x.kind === "child")) {
      if (!m.role) {
        const left = Math.max(0, cfg.family.growth.daysToYouth - (g.day - m.bornDay));
        rows.push({
          text: [{ b: m.name }, "　", { dim: `幼年 · ${left > 0 ? `再过 ${left} 个黎明长成` : "明早长成"} → 将成${cfg.family.roles[ROLE_OF_WORK[m.work] ?? ""]?.name ?? "？"}` }],
          buttons: WORKS.map((w) => ({ key: `work:${m.id}:${w.work}`, label: w.label, on: m.work === w.work, onClick: () => { const res = assignWork(g, m.id, w.work); if (!res.ok) toast(res.reason); } })),
        });
      } else {
        const role = cfg.family.roles[m.role]!;
        const posts = postsFor(role.bond.slot);
        const slot = SLOT_ZH[role.bond.slot] ?? "";
        rows.push({
          text: [{ b: m.name }, "　", { dim: `${role.name} · 羁绊「${role.bond.name}」驻${slot}` }, ...(posts.length ? [] : ["　", { dim: `还没有可驻守的${slot}` }])],
          buttons: [
            { key: `post:${m.id}:none`, label: "不驻守", on: m.post === null, onClick: () => garrison(g, m.id, null) },
            ...posts.slice(0, 6).map((b) => ({ key: `post:${m.id}:${b.id}`, label: `${bName(b)}#${b.id}`, on: m.post === b.id, onClick: () => { const res = garrison(g, m.id, b.id); if (!res.ok) toast(res.reason); } })),
          ],
        });
      }
    }
    if (!g.members.some((x) => x.kind === "child")) rows.push({ text: [{ dim: "成家后建厢房，每个黎明添丁" }], buttons: [] });
    rows.push({ text: [], buttons: [
      { key: "fam:auto", label: "一键安排", onClick: () => { const log = botFamily(g); toast(log[log.length - 1] ?? "家人已各就各位"); } },
      { key: "fam:close", label: "收起", onClick: () => { familyOpen = false; } },
    ] });
    return rows;
  };
  const drawFamily = () => {
    const c = ui.c;
    const x = 8, w = ui.w - 16, innerW = w - 16;
    const rows = familyRows();
    const layoutRows = rows.map((r) => ({ lines: r.text.length ? wrapRich(c, r.text, 12, innerW) : [], buttons: r.buttons, bh: r.buttons.length ? ui.flow(r.buttons, 0, 0, innerW, 4, false) : 0 }));
    const rowH = (r: typeof layoutRows[0]) => r.lines.length * 18 + (r.buttons.length ? r.bh + (r.lines.length ? 3 : 0) : 0);
    const contentH = layoutRows.reduce((s, r) => s + rowH(r) + 6, 0) - 6;
    const maxH = ui.h * 0.46;
    const h = Math.min(maxH, contentH + 16);
    const y = layout.bottomTop - 8 - h;
    ui.block("family", { x, y, w, h });
    ui.panel({ x, y, w, h });
    const view: Rect = { x, y: y + 6, w, h: h - 12 };
    const s = ui.scrollArea("family", { x, y, w, h }, contentH + 4);
    c.save();
    c.beginPath(); c.rect(view.x, view.y, view.w, view.h); c.clip();
    ui.clip = view;
    let cy = y + 8 - s;
    for (const r of layoutRows) {
      for (const l of r.lines) { drawRich(c, l, x + 8, cy + 9, 12, COLORS.text); cy += 18; }
      if (r.buttons.length) { if (r.lines.length) cy += 3; ui.flow(r.buttons, x + 8, cy, innerW, 4, true); cy += r.bh; }
      cy += 6;
    }
    ui.clip = null;
    c.restore();
    // 内容超出时右侧一道细滚动条
    if (contentH + 4 > h) {
      const k = h / (contentH + 4), th = Math.max(20, (h - 12) * k), ty = y + 6 + (h - 12 - th) * (s / Math.max(1, contentH + 4 - h));
      roundRect(c, x + w - 6, ty, 3, th, 1.5); c.fillStyle = COLORS.goldDim; c.fill();
    }
  };

  /** 读档：换掉局面，表现层（家人位置、特效、朝向缓存）全部重置 */
  const continueSaved = (d: SaveData) => {
    const r = restoreGame(cfg, d);
    if (!r) { clearSave(); toast("存档读不出来，重新开局"); return; }
    g = r;
    villagers.clear(); fx.length = 0; lastPos.clear(); facing.clear(); animFacing.clear(); hitAt.clear();
    tool = null; selected = null; nightA = 0;
    toast(`接着上回 · 第${NUM[g.day] ?? g.day}天`);
  };

  // ---------------------------------------------------------------- 封面 / 结局横幅
  const drawCover = () => {
    const c = ui.c, W = ui.w, H = ui.h;
    ui.block("cover", { x: 0, y: 0, w: W, h: H });
    const grad = c.createRadialGradient(W / 2, H * 0.45, 0, W / 2, H * 0.45, Math.max(W, H) * 0.7);
    grad.addColorStop(0, "rgba(10,14,10,0.35)"); grad.addColorStop(1, "rgba(4,7,4,0.82)");
    c.fillStyle = grad; c.fillRect(0, 0, W, H);
    const cw = W * 0.74, innerW = cw - 36;
    const lines = wrapRich(c, ["流落深山，白天开荒种田、攒钱娶妻生子；", "\n", "入夜举家上楼，守住这一方寨子。"], 14, innerW);
    const tip = wrapRich(c, [opts.coverTip ?? "底栏选建筑 → 点地块放置 · 拖动看地图 · 点“入夜”开战"], 11, innerW);
    const extra = saved ? 46 : 0; // 有存档：多一行“新开一局”
    const ch = 26 + 52 + 22 + lines.length * 25 + 14 + 42 + extra + 12 + tip.length * 15 + 18;
    const cx = W / 2 - cw / 2, cy = H / 2 - ch / 2;
    c.save();
    c.shadowColor = "rgba(0,0,0,0.35)"; c.shadowBlur = 30; c.shadowOffsetY = 10;
    roundRect(c, cx - 6, cy - 6, cw + 12, ch + 12, 8); c.fillStyle = "rgba(14,17,15,0.92)"; c.fill();
    c.restore();
    // 泥金双线框（宋画印信风）
    c.lineWidth = 1; c.strokeStyle = COLORS.gold;
    roundRect(c, cx - 5.5, cy - 5.5, cw + 11, ch + 11, 8); c.stroke();
    c.strokeStyle = COLORS.goldDim;
    roundRect(c, cx - 1.5, cy - 1.5, cw + 3, ch + 3, 5); c.stroke();
    // 标题四字错落
    c.font = `700 52px ${KAI}`; c.fillStyle = "#e9d6a6"; c.textAlign = "center"; c.textBaseline = "middle";
    const chars = ["深", "山", "传", "家"], offs = [0, 6, 0, -4], step = 52 * 1.06;
    // 整体略偏左，给右上角的朱砂印让出位置
    chars.forEach((t, k) => c.fillText(t, W / 2 - Math.min(14, cw * 0.05) + (k - 1.5) * step, cy + 26 + 26 + offs[k]!));
    // 朱砂印
    c.save();
    c.translate(cx + cw - 12 - 23, cy + 12 + 23); c.rotate((-6 * Math.PI) / 180);
    roundRect(c, -23, -23, 46, 46, 4); c.fillStyle = COLORS.cinnabar; c.fill();
    roundRect(c, -21, -21, 42, 42, 3); c.lineWidth = 1.5; c.strokeStyle = "rgba(246,236,214,0.6)"; c.stroke();
    c.font = `15px ${KAI}`; c.fillStyle = COLORS.toastText; c.fillText("开荒", 0, -9); c.fillText("守寨", 0, 11);
    c.restore();
    let y = cy + 26 + 52 + 22;
    for (const l of lines) { const lw = richW(c, l, 14); drawRich(c, l, W / 2 - lw / 2, y + 12, 14, COLORS.text); y += 25; }
    y += 14;
    const sv = saved;
    const bw = sv ? 168 : 132, bh = 40;
    const br = { x: W / 2 - bw / 2, y, w: bw, h: bh };
    ui.button({ key: "cover:start", label: "", onClick: () => { if (sv) continueSaved(sv); started = true; } }, br);
    roundRect(c, br.x, br.y, bw, bh, 4); c.fillStyle = COLORS.cinnabar; c.fill(); c.lineWidth = 1; c.strokeStyle = "#e7b38a"; c.stroke();
    if (ui.isPressed("cover:start")) { c.fillStyle = "rgba(28,21,16,0.14)"; c.fill(); }
    c.font = `17px ${FONT}`; c.fillStyle = COLORS.cream; c.textAlign = "center"; c.textBaseline = "middle";
    c.fillText(sv ? `继续 · 第${NUM[sv.day] ?? sv.day}天 ▶` : "开 荒 ▶", W / 2, br.y + bh / 2 + 0.5);
    y += bh + 12;
    if (sv) {
      const ago = Math.max(0, Date.now() - sv.savedAt) / 60000;
      const when = ago < 1 ? "刚刚" : ago < 60 ? `${Math.round(ago)} 分钟前` : ago < 60 * 24 ? `${Math.round(ago / 60)} 小时前` : `${Math.round(ago / 1440)} 天前`;
      const nb: ButtonSpec = { key: "cover:new", label: "新开一局（放弃存档）", size: 12, onClick: () => { clearSave(); started = true; } };
      const s2 = ui.measureButton(nb);
      ui.button(nb, { x: W / 2 - s2.w / 2, y: y - 4, w: s2.w, h: s2.h });
      c.font = font(10); c.fillStyle = COLORS.text; c.globalAlpha = 0.55; c.textAlign = "center"; c.textBaseline = "middle";
      c.fillText(`存档于${when}`, W / 2, y - 4 + s2.h + 9);
      c.globalAlpha = 1;
      y += extra;
    }
    c.globalAlpha = 0.65;
    for (const l of tip) { const lw = richW(c, l, 11); drawRich(c, l, W / 2 - lw / 2, y + 7, 11, COLORS.text); y += 15; }
    c.globalAlpha = 1;
  };
  const drawBanner = (text: string) => {
    const c = ui.c, W = ui.w, H = ui.h;
    ui.block("banner", { x: 0, y: 0, w: W, h: H });
    c.fillStyle = "rgba(15,21,40,0.72)"; c.fillRect(0, 0, W, H);
    const lines = text.split("\n");
    c.font = font(26); c.fillStyle = COLORS.toastText; c.textAlign = "center"; c.textBaseline = "middle";
    const y0 = H / 2 - (lines.length * 36 + 14 + 38) / 2;
    lines.forEach((l, k) => c.fillText(l, W / 2, y0 + 18 + k * 36));
    const bw = 120, bh = 38, by = y0 + lines.length * 36 + 14;
    const r = { x: W / 2 - bw / 2, y: by, w: bw, h: bh };
    ui.button({ key: "banner:again", label: "", onClick: () => { g = createGame(cfg, seed + Math.floor(Math.random() * 1000)); bannerText = null; selected = null; tool = null; } }, r);
    roundRect(c, r.x, r.y, bw, bh, 10); c.fillStyle = COLORS.cinnabar; c.fill(); c.lineWidth = 2; c.strokeStyle = COLORS.toastText; c.stroke();
    if (ui.isPressed("banner:again")) { c.fillStyle = "rgba(28,21,16,0.14)"; c.fill(); }
    c.font = font(15); c.fillStyle = COLORS.cream; c.fillText("再来一局", W / 2, by + bh / 2 + 0.5);
  };

  const drawUi = () => {
    const dpr = platform.pixelRatio(), { w, h } = platform.screenSize();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ui.begin(ctx, w, h);
    layout.topBottom = drawTop(true);
    layout.bottomTop = drawBottom(true);
    if (familyOpen) drawFamily();
    if (!bannerText && !adBusy) drawObjective();
    if (selected !== null) drawInfo();
    ui.toast(toastMsg, layout.topBottom + 10, Math.min(1, toastT / 0.3));
    if (!started) drawCover();
    if (bannerText) drawBanner(bannerText);
    if (adBusy?.demo) drawDemoAd(adBusy.kind);
    if (started && !bannerText && !adBusy) drawMuteButton();
    if (opts.diag) {
      const lines = [...(platform.diagnostics?.() ?? []), `帧 ${(fpsDt * 1000).toFixed(0)}ms · 游戏时间 ${g.t.toFixed(1)}s · ${speed}×`, audio.diag()];
      ctx.save(); ctx.font = font(9); ctx.textAlign = "left"; ctx.textBaseline = "top";
      const y0 = layout.bottomTop - 6 - lines.length * 12;
      // 声音测试按钮（一排小按钮，点了各用一种方式放声音，结果写进上面的日志）
      const tests = platform.diagTests?.() ?? {};
      const btns: ButtonSpec[] = Object.entries(tests).map(([k, fn]) => ({ key: `diag:${k}`, label: k, size: 11, onClick: fn }));
      if (btns.length) { const bh = ui.flow(btns, 6, 0, ui.w - 12, 4, false); ui.flow(btns, 6, y0 - 8 - bh, ui.w - 12, 4, true); }
      ctx.fillStyle = "rgba(0,0,0,0.6)"; ctx.fillRect(4, y0 - 2, ui.w - 8, lines.length * 12 + 4);
      ctx.fillStyle = "#e8ffd0"; lines.forEach((l, k) => ctx.fillText(l, 7, y0 + k * 12));
      ctx.restore();
    }
  };
  /** 右上角（顶栏下方）一个圆形小按钮：开 / 关声音 */
  const drawMuteButton = () => {
    const c = ui.c, r = 15, cx = ui.w - 8 - r - 2, cy = layout.topBottom + 8 + r;
    ui.button({ key: "mute", label: "", onClick: () => audio.setMuted(!audio.muted) }, { x: cx - r, y: cy - r, w: r * 2, h: r * 2 });
    c.save();
    c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2);
    c.fillStyle = COLORS.lacquer; c.fill(); c.lineWidth = 1; c.strokeStyle = COLORS.gold; c.stroke();
    // 喇叭
    c.fillStyle = COLORS.text; c.beginPath();
    c.moveTo(cx - 8, cy - 3); c.lineTo(cx - 4, cy - 3); c.lineTo(cx + 1, cy - 7); c.lineTo(cx + 1, cy + 7); c.lineTo(cx - 4, cy + 3); c.lineTo(cx - 8, cy + 3); c.closePath(); c.fill();
    c.strokeStyle = audio.muted ? "#ff8a70" : COLORS.text; c.lineWidth = 1.6; c.lineCap = "round";
    if (audio.muted) { c.beginPath(); c.moveTo(cx + 4, cy - 4); c.lineTo(cx + 9, cy + 4); c.moveTo(cx + 9, cy - 4); c.lineTo(cx + 4, cy + 4); c.stroke(); }
    else { for (const rr of [4.5, 8]) { c.beginPath(); c.arc(cx + 1, cy, rr, -0.7, 0.7); c.stroke(); } }
    c.restore();
  };
  /** 只量顶栏 / 底栏位置（相机 fit 要用） */
  const measureUi = () => {
    const { w, h } = platform.screenSize();
    ui.begin(ctx, w, h);
    layout.topBottom = drawTop(false);
    layout.bottomTop = drawBottom(false);
  };

  // ---------------------------------------------------------------- 输入：UI 优先，其次地图（单指拖动 / 点选，双指缩放）
  const touches = new Map<number, Vec2>();
  let drag: { x: number; y: number; cx: number; cy: number; moved: boolean } | null = null;
  let pinch: { d0: number; zoom0: number; mx: number; my: number; cx: number; cy: number } | null = null;
  const toTile = (x: number, y: number) => iso.screenToTile({ x: (x - cam.x) / cam.zoom, y: (y - cam.y) / cam.zoom });
  /**
   * 拖动 / 缩放后把相机拉回来：谷地必须一直盖住屏幕中间一块（横向中间 40%、纵向可视区中间 40%，地图比这块小时就盖住中心点），
   * 免得把地图拖出屏幕、只剩背景（缩小后背景下半截是雾，会显得空）。
   */
  const clampCam = () => {
    const { w } = platform.screenSize();
    const z = cam.zoom;
    const axis = (lo0: number, hi0: number, min: number, max: number, cur: number) => {
      const mid = (lo0 + hi0) / 2, k = Math.min((hi0 - lo0) * 0.2, ((max - min) * z) / 2);
      const lo = mid - k, hi = mid + k;
      // 需要：cur + min*z <= lo 且 cur + max*z >= hi
      const a = hi - max * z, b = lo - min * z;
      return a <= b ? Math.max(a, Math.min(b, cur)) : (a + b) / 2;
    };
    cam.x = axis(0, w, valley.minX, valley.maxX, cam.x);
    cam.y = axis(layout.topBottom, layout.bottomTop, valley.minY, valley.maxY, cam.y);
  };
  const zoomAt = (mx: number, my: number, z: number, from = { zoom: cam.zoom, cx: cam.x, cy: cam.y, mx, my }) => {
    const nz = Math.max(fitZoom * 0.7, Math.min(fitZoom * 3, z));
    const k = nz / from.zoom;
    cam.x = mx - (from.mx - from.cx) * k; cam.y = my - (from.my - from.cy) * k; cam.zoom = nz;
    clampCam();
  };
  const tap = (x: number, y: number) => {
    const t = toTile(x, y);
    if (tool) {
      const r = build(g, tool, t.i, t.j);
      if (!r.ok) toast(r.reason);
      audio.sfx(r.ok ? "build" : "deny");
    } else {
      selected = pickBuilding(x, y, t);
    }
  };
  /** 点选建筑：先看脚下的格子；没有就看点到了哪栋建筑的“身子”（塔楼高，手指多半点在楼身上），取最靠前的一栋 */
  const pickBuilding = (x: number, y: number, t: { i: number; j: number }): number | null => {
    const id = g.grid.occupant(t.i, t.j);
    if (id) return id;
    let best: number | null = null, bestY = -Infinity;
    for (const b of g.buildings.values()) {
      if (b.category === "trap" || b.kind === "farm_rice") continue;
      const cs = [S(b.i * T, b.j * T), S((b.i + b.w) * T, b.j * T), S((b.i + b.w) * T, (b.j + b.d) * T), S(b.i * T, (b.j + b.d) * T)];
      const stem = spriteFor(b);
      const hgt = (stem ? atlas.sprites[stem]?.actual_height_m : undefined) ?? 2.4;
      const top = S((b.i + b.w / 2) * T, (b.j + b.d / 2) * T, hgt).y;
      const x0 = Math.min(...cs.map((p) => p.x)), x1 = Math.max(...cs.map((p) => p.x)), y1 = Math.max(...cs.map((p) => p.y));
      if (x >= x0 && x <= x1 && y >= top && y <= y1 && y1 > bestY) { best = b.id; bestY = y1; }
    }
    return best;
  };
  const onPointer = (e: PointerEvt) => {
    if (e.type === "move" && !e.pressed && !touches.has(e.id)) { hoverTile = toTile(e.x, e.y); return; } // 鼠标悬停：只更新选址预览
    if (!touches.has(e.id) && ui.pointer(e)) return;
    if (e.type === "down") {
      touches.set(e.id, { x: e.x, y: e.y });
      if (touches.size === 1) { drag = { x: e.x, y: e.y, cx: cam.x, cy: cam.y, moved: false }; hoverTile = toTile(e.x, e.y); }
      else if (touches.size === 2) {
        const [a, b] = [...touches.values()] as [Vec2, Vec2];
        pinch = { d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), zoom0: cam.zoom, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, cx: cam.x, cy: cam.y };
        drag = null;
      }
      return;
    }
    if (!touches.has(e.id)) return;
    if (e.type === "move") {
      touches.set(e.id, { x: e.x, y: e.y });
      if (pinch && touches.size >= 2) {
        const [a, b] = [...touches.values()] as [Vec2, Vec2];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, pinch.zoom0 * (d / pinch.d0), { zoom: pinch.zoom0, cx: pinch.cx, cy: pinch.cy, mx: pinch.mx, my: pinch.my });
      } else if (drag) {
        const dx = e.x - drag.x, dy = e.y - drag.y;
        if (Math.hypot(dx, dy) > 6) drag.moved = true;
        if (drag.moved) { cam.x = drag.cx + dx; cam.y = drag.cy + dy; clampCam(); }
        else hoverTile = toTile(e.x, e.y);
      }
      return;
    }
    // up / cancel
    touches.delete(e.id);
    if (pinch) { if (touches.size < 2) pinch = null; drag = null; return; }
    const d = drag; drag = null;
    if (e.type === "up" && d && !d.moved) tap(e.x, e.y);
  };
  platform.onPointer(onPointer);
  platform.onWheel((x, y, dy) => zoomAt(x, y, cam.zoom * Math.exp(-dy * 0.0015)));

  // ---------------------------------------------------------------- 场景同步
  const scene = new Scene(map.cols, map.rows, atlas);
  /** 玩法里的建筑 id → 资产 id（厢房在玩法里叫 wing_room，资产叫 house_wing_room） */
  const spriteKind = (kind: string) => (kind === "wing_room" ? "house_wing_room" : kind);
  const isWallAt = (i: number, j: number) => {
    const id = g.grid.occupant(i, j);
    return !!id && g.buildings.get(id)?.category === "wall";
  };
  const spriteFor = (b: Building): string | null => {
    const has = (s: string) => (atlas.sprites[s] ? s : null);
    if (b.category === "house") return has(["house_lv1_thatch", "house_lv2_tile", "house_lv3_courtyard"][g.houseLevel - 1]!);
    if (b.kind === "tower_crossbow") return has("tower_crossbow") ?? has("tower_bamboo");
    if (["tower_bamboo", "house_wing_room", "hunt_lodge", "granary", "tower_oil_fire", "tower_rolling_log", "ancestral_hall", "fish_weir"].includes(spriteKind(b.kind))) return has(spriteKind(b.kind));
    if (b.category === "wall") {
      // 只和 ±Y 方向的墙相连 → 用 90° 那张，墙段就能接成一条线
      const alongY = (isWallAt(b.i, b.j - 1) || isWallAt(b.i, b.j + 1)) && !(isWallAt(b.i - 1, b.j) || isWallAt(b.i + 1, b.j));
      const base = b.kind === "wall_brick" ? "wall_brick" : "fence_wood";
      return has(`${base}_a${alongY ? 90 : 0}`);
    }
    if (b.kind === "farm_rice") {
      const ripe = b.cycleT / (cfg.economy.buildings.farm_rice!.cycleS ?? 1) > 0.65;
      return has(ripe ? "farm_rice_ripe" : "farm_rice_young");
    }
    if (b.category === "trap") return has("trap_bear");
    return null;
  };
  /** 纯装饰：路口两侧山石上的石灯（山石格不可建，不会和玩家的建筑打架）；货郎来的白天，门前停一辆货郎车。只占空地，不进玩法 */
  const freeTile = (i: number, j: number) =>
    i >= 0 && j >= 0 && i < map.cols && j < map.rows && map.terrain[j]![i] !== "r" && map.terrain[j]![i] !== "w" && !g.grid.occupant(i, j);
  const addHouseProps = () => {
    const h = g.buildings.get(g.houseId);
    if (!h) return;
    const front = h.j - 1; // 正面朝画面左下 = −j 方向
    if (atlas.sprites.prop_stone_lantern) for (const l of lanterns) scene.addSprite("prop_stone_lantern", l.i, l.j, `lantern@${l.i},${l.j}`);
    if (atlas.sprites.prop_beacon_brazier) for (const b of braziers) scene.addSprite("prop_beacon_brazier", b.i, b.j, `beacon@${b.i},${b.j}`);
    if (atlas.sprites.prop_bamboo_clump) for (const b of bamboo) scene.addSprite("prop_bamboo_clump", b.i, b.j, `bamboo@${b.i},${b.j}`);
    if (atlas.sprites.prop_plum_tree && plum) scene.addSprite("prop_plum_tree", plum.i, plum.j, "plum");
    if (atlas.sprites.prop_peddler_cart && g.phase === "day" && g.peddler) {
      const spot = [[h.i + h.w, front], [h.i - 1, front], [h.i + h.w, h.j], [h.i, front - 1]].find(([i, j]) => freeTile(i!, j!));
      if (spot) scene.addSprite("prop_peddler_cart", spot[0]!, spot[1]!, "peddler_cart");
    }
  };
  const syncScene = () => {
    scene.objects.length = 0;
    if (atlas.sprites.prop_pine_tree) for (const d of decor) scene.addSprite("prop_pine_tree", d.i, d.j, `pine@${d.i},${d.j}`);
    addHouseProps();
    // 路边火把 / 红旗（那一格被玩家盖了东西就不画）
    const lit = Math.max(0, Math.min(1, (nightA - 0.15) / 0.35));
    for (const t of torches) {
      if (g.grid.occupant(t.i, t.j)) continue;
      scene.addCustom({ id: `torch@${t.i},${t.j}`, pos: { x: t.x, y: t.y, z: 0 }, radius: 0, draw: (c, _p, ppm) => drawTorchPost(c, S, t.x, t.y, ppm, nightA, clock, t.seed, lit, flameDot) });
    }
    for (const pr of props) {
      if (g.grid.occupant(pr.i, pr.j)) continue;
      const draw = pr.kind === "shrub" ? (c: CanvasRenderingContext2D, _p: Vec2, ppm: number) => shrubs.draw(c, S, pr.x, pr.y, ppm, nightA, pr.seed / 100, pr.size, platform.pixelRatio())
        : pr.kind === "stone" ? (c: CanvasRenderingContext2D, _p: Vec2, ppm: number) => drawStone(c, S, pr.x, pr.y, ppm, nightA, pr.seed, pr.size)
        : (c: CanvasRenderingContext2D, _p: Vec2, ppm: number) => drawReeds(c, S, pr.x, pr.y, ppm, nightA, clock, pr.seed);
      scene.addCustom({ id: `prop@${pr.x.toFixed(2)},${pr.y.toFixed(2)}`, pos: { x: pr.x, y: pr.y, z: 0 }, radius: 0, draw });
    }
    for (const b of banners) {
      if (g.grid.occupant(b.i, b.j)) continue;
      scene.addCustom({ id: `banner@${b.i},${b.j}`, pos: { x: b.x, y: b.y, z: 0 }, radius: 0, draw: (c, _p, ppm) => drawBannerPole(c, S, b.x, b.y, ppm, nightA, clock, b.seed) });
    }
    for (const b of g.buildings.values()) {
      const stem = spriteFor(b);
      if (!stem && (b.category === "trap" || b.kind === "farm_rice" || b.kind === "fish_weir")) continue; // 没有精灵的贴地物件画在贴地图层
      if (stem) { scene.addSprite(stem, b.i, b.j, `b${b.id}`); continue; }
      const cx = (b.i + b.w / 2) * T, cy = (b.j + b.d / 2) * T;
      scene.addCustom({ id: `b${b.id}`, pos: { x: cx, y: cy, z: 0 }, radius: (Math.min(b.w, b.d) * T) / 2 - 0.01, draw: (c) => drawBuilding(c, b) });
    }
    addVillagers();
    for (const e of g.enemies) {
      const prev = lastPos.get(e.id);
      if (prev) {
        const dxs = (e.x - prev.x) + (e.y - prev.y); // 屏幕 x ∝ x + y
        const dys = (e.x - prev.x) - (e.y - prev.y); // 屏幕 y ∝ x − y
        if (Math.abs(dxs) > 1e-3) facing.set(e.id, dxs > 0 ? 1 : -1);
        animFacing.set(e.id, facingFromScreenDelta(dxs, dys, animFacing.get(e.id) ?? { dir: "front", flip: false }));
      }
      lastPos.set(e.id, { x: e.x, y: e.y });
      const face = facing.get(e.id) ?? -1;
      const anim = animIndex?.chars[e.type];
      const animImg = anims.get(e.type);
      scene.addCustom({
        id: `e${e.id}`, pos: { x: e.x, y: e.y, z: 0 }, radius: 0,
        draw: anim && animImg
          ? (c, p, ppm) => {
            let f = animFacing.get(e.id) ?? { dir: "front" as const, flip: false };
            // 正在砍建筑：播攻击动作并转向目标
            const tb = e.attacking ? g.buildings.get(e.attacking) : undefined;
            if (tb) {
              const tx = (tb.i + tb.w / 2) * T - e.x, ty = (tb.j + tb.d / 2) * T - e.y;
              f = facingFromScreenDelta(tx + ty, tx - ty, f);
            }
            // 脚下墨色小地影
            c.globalAlpha = 0.3 * (1 - 0.4 * nightA); c.fillStyle = "#141c12";
            c.beginPath(); c.ellipse(p.x, p.y, ppm * 0.45 * CHAR_SCALE, ppm * 0.18 * CHAR_SCALE, 0, 0, Math.PI * 2); c.fill(); c.globalAlpha = 1;
            const animT = tb ? clock : clock * e.def.speed / 1.8, act = tb ? "attack" : "walk";
            drawAnimFrame(c, anim, animImg, p, ppm, CHAR_SCALE, f.dir, f.flip, animT, nightA, act);
            // 受击：叠加混合再画一遍同一帧，闪一下白（0.12 秒内淡掉）
            const since = clock - (hitAt.get(e.id) ?? -9);
            if (since < 0.12) {
              c.save(); c.globalCompositeOperation = "lighter"; c.globalAlpha = 0.55 * (1 - since / 0.12);
              drawAnimFrame(c, anim, animImg, p, ppm, CHAR_SCALE, f.dir, f.flip, animT, 0, act);
              c.restore();
            }
            if (e.hp < e.maxHp) {
              const w = ppm * 0.7 * CHAR_SCALE, h = Math.max(2, ppm * 0.07), y = p.y - anim.anchor_px[1] * (ppm / anim.px_per_meter) * CHAR_SCALE - 4;
              c.fillStyle = "rgba(28,21,16,0.75)"; c.fillRect(p.x - w / 2 - 1, y - 1, w + 2, h + 2);
              c.fillStyle = "#b8352a"; c.fillRect(p.x - w / 2, y, w * Math.max(0, e.hp / e.maxHp), h);
            }
          }
          : (c, p, ppm) => drawEnemy(c, e.type, p, ppm * 0.1 * ENEMY_SCALE, nightA, face, (clock * e.def.speed * 0.9) % 1, e.hp / e.maxHp, clock),
      });
    }
  };

  const drawBuilding = (c: CanvasRenderingContext2D, b: Building) => {
    const lw = Math.max(0.8, iso.cfg.pxPerMeter * cam.zoom * 0.035);
    const x0 = b.i * T, y0 = b.j * T, x1 = (b.i + b.w) * T, y1 = (b.j + b.d) * T;
    const n = nightA;
    if (b.category === "wall") { drawFence(c, S, b.i, b.j, T, n, lw, b.kind === "wall_brick"); return; }
    if (b.category === "house") {
      if (g.houseLevel === 1) drawHouseLike(c, S, x0, y0, x1, y1, 2.0, 1.6, { wall: PAL.wood, wallShade: PAL.woodShade, roof: PAL.thatch, roofShade: PAL.thatchShade }, n, lw);
      else drawHouseLike(c, S, x0, y0, x1, y1, 2.6, 1.8, { wall: "#8b9592", wallShade: PAL.stoneShade, roof: PAL.tile, roofShade: PAL.tileShade }, n, lw, (z) => {
        isoBox(c, S, x0 + 0.6, y0 + 0.05, x1 - 0.6, y0 + 0.35, 0, z * 0.85, { top: tone(PAL.cinnabar, n), left: tone(PAL.cinnabar, n), right: tone("#8e2a20", n) }, lw);
      });
      return;
    }
    if (b.kind === "tower_oil_fire" || b.kind === "tower_rolling_log") {
      const big = b.kind === "tower_rolling_log";
      isoBox(c, S, x0 + 0.35, y0 + 0.35, x1 - 0.35, y1 - 0.35, 0, big ? 3.6 : 3.2, { top: tone(PAL.wood, n), left: tone(PAL.wood, n), right: tone(PAL.woodShade, n) }, lw);
      isoBox(c, S, x0 + 0.1, y0 + 0.1, x1 - 0.1, y1 - 0.1, big ? 3.6 : 3.2, big ? 4.6 : 4.0, { top: tone(PAL.stone, n), left: tone(PAL.stone, n), right: tone(PAL.stoneShade, n) }, lw);
      hipRoof(c, S, x0 + 0.1, y0 + 0.1, x1 - 0.1, y1 - 0.1, big ? 4.6 : 4.0, big ? 6 : 5.1, 0.2, tone(PAL.cinnabar, n), tone("#8e2a20", n), lw);
      if (!big) { const f = S((x0 + x1) / 2, y0 + 0.1, 4.4); c.fillStyle = n > 0.3 ? "#ffb347" : "#f08a2c"; c.beginPath(); c.ellipse(f.x, f.y, lw * 2.5, lw * 4, 0, 0, Math.PI * 2); c.fill(); }
      return;
    }
    const pal = b.kind === "hunt_lodge" ? { wall: PAL.wood, wallShade: PAL.woodShade, roof: PAL.thatch, roofShade: PAL.thatchShade }
      : b.kind === "granary" ? { wall: "#c88f5f", wallShade: PAL.wood, roof: PAL.thatch, roofShade: PAL.thatchShade }
      : b.kind === "ancestral_hall" ? { wall: PAL.cinnabar, wallShade: "#8e2a20", roof: PAL.tile, roofShade: PAL.tileShade }
      : { wall: PAL.lime, wallShade: PAL.limeShade, roof: PAL.tile, roofShade: PAL.tileShade };
    drawHouseLike(c, S, x0, y0, x1, y1, b.kind === "granary" ? 2.4 : 2.0, b.kind === "ancestral_hall" ? 2.2 : 1.5, pal, n, lw);
  };

  const drawDecals = (c: CanvasRenderingContext2D) => {
    const lw = Math.max(0.8, iso.cfg.pxPerMeter * cam.zoom * 0.035);
    for (const b of g.buildings.values()) {
      if (spriteFor(b)) continue;
      if (b.kind === "farm_rice") drawFarmDecal(c, S, b.i, b.j, b.w, b.d, T, nightA, lw, b.cycleT / (cfg.economy.buildings.farm_rice!.cycleS ?? 1));
      else if (b.kind === "fish_weir") drawWeirDecal(c, S, b.i, b.j, b.w, b.d, T, nightA, lw, clock);
      else if (b.category === "trap") drawTrapDecal(c, S, b.i, b.j, T, nightA, lw, b.charges);
    }
    // 选址预览
    if (tool && hoverTile && g.phase === "day") {
      const fp = parseFp(kindInfo(cfg, tool)!.footprint);
      const ok = canBuildAt(g, tool, hoverTile.i, hoverTile.j).ok && canAfford(g, buildCost(g, tool) ?? undefined);
      const { i, j } = hoverTile;
      c.globalAlpha = 0.45;
      c.fillStyle = ok ? "#7fb98a" : "#d9694a";
      c.beginPath();
      [S(i * T, j * T), S((i + fp.w) * T, j * T), S((i + fp.w) * T, (j + fp.d) * T), S(i * T, (j + fp.d) * T)].forEach((p, k) => (k ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
      c.closePath(); c.fill();
      c.globalAlpha = 1;
      // 塔显示射程
      const td = cfg.defense.towers[tool];
      if (td) {
        const ctr = S((i + fp.w / 2) * T, (j + fp.d / 2) * T);
        c.strokeStyle = "rgba(28,21,16,0.55)"; c.setLineDash([4, 4]); c.lineWidth = 1.2;
        c.beginPath(); c.ellipse(ctr.x, ctr.y, td.range * iso.kx * cam.zoom * Math.SQRT2, td.range * iso.ky * cam.zoom * Math.SQRT2, 0, 0, Math.PI * 2); c.stroke();
        c.setLineDash([]);
      }
    }
  };

  // 深山远景（render/backdrop.ts）：远 / 中 / 近三层视差，按屏幕尺寸缓存；夜晚那套第一次入夜前才画（省开机时间和显存）
  let backdrop: { w: number; h: number; day: BackdropLayer[]; night: BackdropLayer[] | null } | null = null;
  const drawBackdrop = (c: CanvasRenderingContext2D, w: number, h: number, a: number) => {
    const dpr = platform.pixelRatio();
    if (!backdrop || backdrop.w !== w || backdrop.h !== h) backdrop = { w, h, day: paintBackdropLayers(off, w, h, false, 5, THEME, dpr), night: null };
    if (a > 0.002 && !backdrop.night) backdrop.night = paintBackdropLayers(off, w, h, true, 5, THEME, dpr);
    const dx = cam.x - fitCam.x, dy = cam.y - fitCam.y;
    if (a < 0.998) drawBackdropLayers(c, backdrop.day, w, h, dx, dy, 1);
    if (backdrop.night && a > 0.002) drawBackdropLayers(c, backdrop.night, w, h, dx, dy, a < 0.998 ? a : 1);
  };
  const drawOverlay = (c: CanvasRenderingContext2D, _S: unknown, ppm: number) => {
    const u = ppm * 0.1;
    // 满谷萤火（入夜后）
    drawFirefliesField(c, S, fireflies, clock, Math.max(0, (nightA - 0.35) / 0.65), u, flyDot);
    // 烽火盆、火把往上飘火星
    if (nightA > 0.2) {
      for (const bz of braziers) drawEmbers(c, S((bz.i + 0.5) * T, (bz.j + 0.5) * T, 1.6), u, clock, bz.i * 3 + bz.j, nightA, emberDot, 6);
      for (const t of torches) if (!g.grid.occupant(t.i, t.j)) drawEmbers(c, S(t.x, t.y, 2.05), u, clock, t.seed, nightA * 0.6, emberDot, 2);
    }
    // 白天主屋 / 厢房屋脊冒炊烟（快天黑时最浓，夜里散掉）；夜里稻田边几点萤火
    const dayA = 1 - nightA;
    for (const b of g.buildings.values()) {
      if (b.category === "house" || b.kind === "wing_room") {
        const stem = spriteFor(b);
        const hgt = (stem ? atlas.sprites[stem]?.actual_height_m : undefined) ?? 3;
        const dusk = g.phase === "day" && g.dayLeft < 12 ? 1.4 : 1;
        const sp = S((b.i + b.w * 0.65) * T, (b.j + b.d * 0.55) * T, hgt * 0.92);
        drawChimneySmoke(c, sp, u, clock + b.id * 2.3, dayA * dusk);
      }
    }
    // 夜里灯笼光晕轻轻闪：位置与烘培夜灯一致（正面偏左、约 0.4 倍高）
    if (nightA > 0.05) {
      const flick = (s: number) => 0.82 + 0.12 * Math.sin(clock * 8.3 + s * 1.7) + 0.06 * Math.sin(clock * 21 + s * 3.1);
      for (const b of g.buildings.values()) {
        if (b.category === "wall" || b.category === "trap" || b.kind === "farm_rice" || b.kind === "fish_weir") continue;
        const stem = spriteFor(b);
        const hgt = (stem ? atlas.sprites[stem]?.actual_height_m : undefined) ?? 2.4;
        const front = Math.max(1.2, (Math.max(b.w, b.d) * T / 2) * 0.88);
        const lz = b.category === "tower" ? hgt * 0.62 : Math.max(1.0, hgt * 0.38);
        const p = S((b.i + b.w / 2) * T - front * 0.25, (b.j + b.d / 2) * T - front * 0.95, lz);
        drawLampGlow(c, p, ppm * (b.w >= 2 ? 1.6 : 1.1), nightA * flick(b.id));
      }
      for (const l of lanterns) drawLampGlow(c, S((l.i + 0.5) * T, (l.j + 0.5) * T, 1.15), ppm * 0.9, nightA * flick(l.i * 7 + l.j));
      for (const bz of braziers) drawLampGlow(c, S((bz.i + 0.5) * T, (bz.j + 0.5) * T, 1.3), ppm * 1.5, nightA * flick(bz.i * 5 + bz.j) * 1.2);
    }
    // 着火的建筑冒火（精灵本身是静态的，火焰叠在屋顶上）；夜里受损的建筑头顶显示血条（主屋看顶栏）
    for (const b of g.buildings.values()) {
      const stem = spriteFor(b);
      const height = (stem ? atlas.sprites[stem]?.actual_height_m : undefined) ?? 2.4;
      const cx = (b.i + b.w / 2) * T, cy = (b.j + b.d / 2) * T;
      if (b.burnUntil > g.t) {
        // 大建筑烧成几处火头，散在屋面上；后面的先画
        const spots = b.w * b.d >= 4 ? [[-0.45, 0.35, 0.9], [0.4, -0.3, 1.1], [0.05, 0.05, 0.75]] : [[0, 0, 1]];
        for (const [ox, oy, sz] of spots.sort((a, b2) => (b2[0]! - b2[1]!) - (a[0]! - a[1]!))) {
          drawFlames(c, S(cx + ox! * b.w * T * 0.5, cy + oy! * b.d * T * 0.5, height * 0.55), u, clock + b.id * 0.37 + ox! * 3, sz!);
        }
        drawEmbers(c, S(cx, cy, height * 0.9), u, clock, b.id, 1, emberDot, 7);
      }
      if (b.id !== g.houseId && b.hp < b.maxHp && g.phase === "night" && b.category !== "trap") {
        drawHpBar(c, S(cx, cy, height + 0.45), ppm * 0.7 * Math.min(2, Math.max(b.w, b.d)), b.hp / b.maxHp);
      }
    }
    for (let k = fx.length - 1; k >= 0; k--) {
      const f = fx[k]!;
      const age = clock - f.t0;
      if (age > f.life) {
        // 火油罐落地：炸一团火（光照层里同时亮一下）
        if (f.kind === "arrow" && f.fire) fx.push({ kind: "boom", x: f.x, y: f.y, t0: clock, life: 0.55 });
        fx.splice(k, 1); continue;
      }
      if (f.kind === "boom") { drawFireBoom(c, S(f.x, f.y, 0.3), u, age / f.life, f.x * 0.7 + f.y, flameDot); continue; }
      if (f.kind === "smoke") drawSmoke(c, S(f.x, f.y), u, age, f.life);
      else if (f.kind === "flee") {
        // 冒烟逃跑：敌人掉头往山外跑，边跑边淡出（不画血腥的倒地）
        const meta = animIndex?.chars[f.enemy!], img = anims.get(f.enemy!);
        if (meta && img) {
          const k2 = age / f.life;
          const x = f.x + f.vx! * age, y = f.y + f.vy! * age;
          const face = facingFromScreenDelta(f.vx! + f.vy!, f.vx! - f.vy!, { dir: "front", flip: false });
          c.save(); c.globalAlpha = (1 - k2) * 0.9;
          drawAnimFrame(c, meta, img, S(x, y), ppm, CHAR_SCALE, face.dir, face.flip, clock * 2.2, nightA, "walk");
          c.restore();
        }
      }
      else if (f.kind === "text") drawFloatText(c, S(f.x, f.y, 2.2), f.text!, f.color!, age, f.life, Math.max(11, u * 2.6));
      else drawArrow(c, S(f.fromX!, f.fromY!, 4.6), S(f.x, f.y, 0.8), Math.min(1, age / f.life), u, !!f.fire);
    }
    drawMistBands(c, S, mists, ppm, clock, nightA, mistDay, mistNight);
    // 地名木牌：选址时淡一点，免得挡住地块
    const pa = (tool ? 0.35 : 0.92) * (started ? 1 : 0.6);
    const fs = Math.max(9, Math.min(12, u * 2.4));
    if (spawnMid) drawPlaque(c, S(spawnMid.x, spawnMid.y, 0), "黑风岭 · 山口", 30, pa, fs);
    if (waterMid) drawPlaque(c, S(waterMid.x, waterMid.y, 0), "清溪", 22, pa, fs);
    if (fieldMid) drawPlaque(c, S(fieldMid.x, fieldMid.y, 0), "开荒地", 22, pa, fs);
    const hb = g.buildings.get(g.houseId);
    if (hb) {
      const stem = spriteFor(hb);
      const hh = (stem ? atlas.sprites[stem]?.actual_height_m : undefined) ?? 3;
      drawPlaque(c, S((hb.i + hb.w / 2) * T, (hb.j + hb.d / 2) * T, hh + 0.4), g.houseLevel === 1 ? "茅草小院" : g.houseLevel === 2 ? "青瓦正房" : "传家大院", 10, pa, fs);
    }
  };

  /** 光照层：收集这一帧所有灯火（屏幕坐标），交给 NightLighting 压夜色、挖亮洞、叠暖光 */
  const drawLighting = (c: CanvasRenderingContext2D, w: number, h: number) => {
    if (nightA <= 0.01) return;
    const ppm = iso.cfg.pxPerMeter * cam.zoom;
    const lights: Light[] = [];
    const flick = (s: number) => 0.85 + 0.1 * Math.sin(clock * 8.3 + s * 1.7) + 0.05 * Math.sin(clock * 21 + s * 3.1);
    const add = (x: number, y: number, r: number, a: number, extra?: Partial<Light>) => { const p = S(x, y, 0); lights.push({ x: p.x, y: p.y, r: r * ppm, a, ...extra }); };
    for (const b of g.buildings.values()) {
      if (b.category === "wall" || b.category === "trap" || b.kind === "farm_rice" || b.kind === "fish_weir") continue;
      const front = Math.max(1.2, (Math.max(b.w, b.d) * T / 2) * 0.88);
      const lx = (b.i + b.w / 2) * T - front * 0.25, ly = (b.j + b.d / 2) * T - front * 0.95;
      const big = Math.max(b.w, b.d);
      add(lx, ly, big >= 3 ? 5.2 : big >= 2 ? 4.4 : 3.4, flick(b.id));
      // 屋子本身也稍微提亮一点（窗里透出来的光照在墙上）
      if (big >= 2) add((b.i + b.w / 2) * T, (b.j + b.d / 2) * T, big * 1.9, 0.5, { noGlow: true });
      if (b.burnUntil > g.t) add((b.i + b.w / 2) * T, (b.j + b.d / 2) * T, 6, 1.1 * flick(b.id * 3 + 1));
    }
    const lit = Math.max(0, Math.min(1, (nightA - 0.15) / 0.35));
    for (const t of torches) if (!g.grid.occupant(t.i, t.j)) add(t.x, t.y, 3.6, lit * flick(t.seed));
    for (const l of lanterns) add((l.i + 0.5) * T, (l.j + 0.5) * T, 3.0, flick(l.i * 7 + l.j));
    for (const bz of braziers) add((bz.i + 0.5) * T, (bz.j + 0.5) * T, 5.2, 1.1 * flick(bz.i * 5 + bz.j));
    // 当家的夜里提着灯守门
    const hero = villagers.get("hero");
    if (hero && g.phase === "night") add(hero.x, hero.y, 2.6, 0.8 * flick(9));
    for (const f of fx) {
      const age = clock - f.t0;
      if (f.kind === "boom") { const k = age / f.life; add(f.x, f.y, 3 + 4 * k, 1.6 * Math.max(0, 1 - k)); }
      else if (f.kind === "arrow" && f.fire) { const k = Math.min(1, age / f.life); add(lerp(f.fromX!, f.x, k), lerp(f.fromY!, f.y, k), 1.8, 0.8); }
    }
    lighting.apply(c, w, h, nightA, lights, 0.5);
  };

  // ---------------------------------------------------------------- 事件 → 特效 / 提示
  const handleEvents = () => {
    for (const e of drainEvents(g)) {
      if (e.type === "hit") { hitAt.set(e.target, clock); audio.sfx("hit"); }
      else if (e.type === "shot") {
        const b = g.buildings.get(e.tower);
        if (b) fx.push({ kind: "arrow", fromX: (b.i + b.w / 2) * T, fromY: (b.j + b.d / 2) * T, x: e.x, y: e.y, t0: clock, life: 0.35 / speed, fire: b.kind === "tower_oil_fire" });
        audio.sfx(b?.kind === "tower_oil_fire" ? "fire_shot" : "shot");
      } else if (e.type === "enemyFled") {
        // 掉头往离主屋更远的方向跑
        const h = g.buildings.get(g.houseId);
        const ax = h ? e.x - (h.i + h.w / 2) * T : 1, ay = h ? e.y - (h.j + h.d / 2) * T : 0;
        const al = Math.hypot(ax, ay) || 1, fleeSpeed = 4.5;
        if (animIndex?.chars[e.enemy]) fx.push({ kind: "flee", enemy: e.enemy, x: e.x, y: e.y, vx: (ax / al) * fleeSpeed, vy: (ay / al) * fleeSpeed, t0: clock, life: 0.8 });
        fx.push({ kind: "smoke", x: e.x, y: e.y, t0: clock, life: 0.9 });
        audio.sfx("flee");
        if (e.reward.coin) audio.sfx("coin", 0.6);
        if (e.reward.coin) fx.push({ kind: "text", x: e.x, y: e.y, t0: clock, life: 1.1, text: `+${e.reward.coin}`, color: "#d9a838" });
        // 野猪掉肉（计入口粮）：第二行飘“+15 肉”
        const names = cfg.enemies[e.enemy]?.rewardNames;
        if (e.reward.food && names?.food) fx.push({ kind: "text", x: e.x + 0.4, y: e.y - 0.4, t0: clock, life: 1.3, text: `+${e.reward.food}${names.food}`, color: "#c4512e" });
        lastPos.delete(e.id); facing.delete(e.id); animFacing.delete(e.id); hitAt.delete(e.id);
      } else if (e.type === "nightStart") { toast(e.title); audio.sfx("night"); waveTotal = 0; }
      else if (e.type === "married") { toast("修好青瓦正房，迎娶阿莲！"); audio.sfx("joy"); }
      else if (e.type === "peddler") toast("货郎进山了！可以卖掉余粮余木");
      else if (e.type === "birth") { toast(`厢房添丁：${e.name}`); audio.sfx("joy"); }
      else if (e.type === "grownUp") { toast(`${e.name}长成少年：${cfg.family.roles[e.role]?.name}`); audio.sfx("joy", 0.8); }
      else if (e.type === "buildingDestroyed") {
        audio.sfx("destroyed");
        toast(`${cfg.defense.towers[e.kind]?.name ?? cfg.economy.buildings[e.kind]?.name ?? cfg.defense.walls[e.kind]?.name ?? "建筑"}被毁！`);
      }
      else if (e.type === "dawn") { toast(`天亮了 · 收获 ${costPlain(e.reward)}${e.starved ? " · 口粮不够！" : ""}`); saveT = 0; audio.sfx("dawn"); }
      else if (e.type === "victory") { bannerText = "击退黑风大当家\n深山传家 · 大获全胜"; clearSave(); audio.sfx("victory"); }
      else if (e.type === "defeat") { bannerText = `第${NUM[e.night] ?? e.night}夜 · 寨破`; clearSave(); audio.sfx("defeat"); audio.music(null); }
    }
  };

  // ---------------------------------------------------------------- 主循环
  const nextFrame = (cb: (t: number) => void) => (opts.timerFrames ? setTimeout(() => cb(platform.now()), 60) : platform.requestFrame(cb));
  loading.done();
  resize();
  let last = platform.now();
  let fpsDt = 0;
  const lastSize = { ...platform.screenSize() };
  const frame = (now: number) => {
    // requestAnimationFrame 给的时间戳和 now() 可能不是同一个钟（小游戏），统一用 now()
    now = platform.now();
    // 自动模式允许大步长（后台标签页被降帧时也能推进；模拟内部仍按 1/30 秒定步长）
    const dt = Math.max(0, Math.min(auto ? 1.0 : 0.1, (now - last) / 1000));
    last = now;
    fpsDt = fpsDt * 0.9 + dt * 0.1;
    clock += dt;
    if (auto && g.phase === "day") { autoTimer -= dt * speed; if (autoTimer <= 0) { botDay(g); autoTimer = 4; } }
    if (!started || bannerText || adBusy) { /* 封面 / 结局横幅 / 放广告时：只渲染不推进 */ }
    else if (auto && g.phase === "day" && g.dayLeft > 3 && g.day > 0) step(g, dt * speed * 3); else step(g, dt * speed);
    handleEvents();
    syncVillagers(dt);
    const target = g.phase === "night" ? 1 : g.phase === "day" && g.dayLeft < 5 ? ((5 - g.dayLeft) / 5) * 0.75 : 0;
    nightA += Math.sign(target - nightA) * Math.min(Math.abs(target - nightA), dt * 0.8);
    if (g.phase !== "day") tool = null;
    syncScene();
    const { w, h } = platform.screenSize();
    // 屏幕尺寸变了但没收到 resize 事件（横竖屏切换、开发台缩放时偶尔漏发）：自己补一次
    if (w !== lastSize.w || h !== lastSize.h) { lastSize.w = w; lastSize.h = h; resize(); }
    renderer.render(scene, cam, nightA, { w, h, dpr: platform.pixelRatio() }, { ground, paper, paperAlpha: THEME === "aged" ? 1 : undefined, drawDecals, drawLighting, drawOverlay, drawBackdrop });
    vignette.draw(ctx, w, h, nightA);
    if (toastT > 0) toastT -= dt;
    // 背景音乐：开局后按昼夜切换（浏览器要等第一次点击才能出声，“开荒 / 继续”那一下就是）；寨破时停
    if (started && g.phase !== "defeat") audio.music(g.phase === "night" ? "night" : "day");
    audio.update(dt);
    // 白天每 5 秒自动存一次（天亮时 saveT 清零 → 马上存）
    if (started && !bannerText && g.phase === "day") { saveT -= dt; if (saveT <= 0) saveNow(); }
    drawUi();
    nextFrame(frame);
  };
  nextFrame(frame);
}
