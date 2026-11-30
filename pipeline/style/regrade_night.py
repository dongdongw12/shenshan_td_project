"""
夜晚精灵调色（v1.1，按参考视频的配色）：把烘培出来偏靛蓝的夜晚图（*_night.png）改成墨绿近黑的夜色，
门窗灯光、火把这类暖色像素不动。只改客户端导出的精灵，不动烘培母版；要回到靛蓝夜色就 git checkout 这些 PNG。

做法：按像素算“冷度”（蓝比红多多少），冷的像素换成同亮度的墨绿灰，按冷度混合；alpha 不变。
跑过一次会在目录里写 night_grade.json 标记，再跑会跳过（--force 强制再跑，会叠加调色，一般不要）。

用 Blender 自带 Python（有 numpy + OpenImageIO）：
  /Applications/Blender.app/Contents/Resources/5.3/python/bin/python3.13 -I pipeline/style/regrade_night.py client/assets/dev
"""
import argparse
import json
import sys
from pathlib import Path

import numpy as np
import OpenImageIO as oiio

GRADE_VERSION = 1
# 墨绿灰（乘在亮度上）：绿通道略高、红蓝压低
TINT = np.array([0.84, 1.06, 0.80], dtype=np.float32)


def regrade(rgb: np.ndarray) -> np.ndarray:
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    lum = 0.3 * r + 0.59 * g + 0.11 * b
    cool = np.clip((b - r) / (0.08 + b) * 2.2, 0.0, 1.0)[..., None]
    tinted = lum[..., None] * TINT * 1.04
    k = cool * 0.92
    return np.clip(rgb * (1 - k) + tinted * k, 0.0, 1.0)


def process(path: Path) -> None:
    inp = oiio.ImageInput.open(str(path))
    if not inp:
        raise RuntimeError(f"打不开 {path}: {oiio.geterror()}")
    spec = inp.spec()
    px = inp.read_image(0, 0, 0, spec.nchannels, "float")
    inp.close()
    px = np.asarray(px, dtype=np.float32).reshape(spec.height, spec.width, spec.nchannels)
    if spec.nchannels < 3:
        return
    px[..., :3] = regrade(px[..., :3])
    out = oiio.ImageOutput.create(str(path))
    ospec = oiio.ImageSpec(spec.width, spec.height, spec.nchannels, "uint8")
    out.open(str(path), ospec)
    out.write_image((np.round(px * 255)).astype(np.uint8))
    out.close()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("dir", type=Path)
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    marker = a.dir / "night_grade.json"
    if marker.exists() and not a.force:
        print(f"已调过色（{marker}），跳过；要再调加 --force")
        return 0
    files = sorted(a.dir.rglob("*_night.png"))
    for n, f in enumerate(files, 1):
        process(f)
        print(f"[{n}/{len(files)}] {f.relative_to(a.dir)}")
    marker.write_text(json.dumps({"version": GRADE_VERSION, "tint": TINT.tolist(), "files": len(files)}, ensure_ascii=False, indent=1) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
