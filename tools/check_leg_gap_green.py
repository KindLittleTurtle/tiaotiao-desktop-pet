#!/usr/bin/env python3
"""Measure green-dominant pixels in the lower-center leg-gap region."""

from __future__ import annotations

import argparse
import csv
from pathlib import Path

import numpy as np
from PIL import Image


DEFAULT_FRAMES_ROOT = Path("D:/dsh/tmp/jump/frames")
DEFAULT_SIDE_ACTIONS = "fanservice,run,sidestep,spin,tiptoe"
DEFAULT_X_RANGE = (0.43, 0.57)
DEFAULT_Y_RANGE = (0.76, 0.96)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frames-root", type=Path, default=DEFAULT_FRAMES_ROOT)
    parser.add_argument("--output", type=Path, help="写出逐帧 CSV；省略时只打印到标准输出")
    parser.add_argument("--actions", default=DEFAULT_SIDE_ACTIONS,
                        help="逗号分隔动作 ID；默认覆盖所有侧身/半侧身动作")
    parser.add_argument("--all-actions", action="store_true", help="扫描素材目录中的全部动作")
    parser.add_argument("--keyed", action="store_true", help="先用 build_sprites.key_frame 抠像，再统计")
    parser.add_argument("--fail-on-green", action="store_true", help="存在腿间可见绿像素时返回失败")
    parser.add_argument("--x-range", default="0.43,0.57", help="角色联合轮廓内腿间 ROI 横向比例")
    parser.add_argument("--y-range", default="0.76,0.96", help="角色联合轮廓内腿间 ROI 纵向比例")
    parser.add_argument("--green-delta", type=int, default=28, help="G 通道至少比 R/B 高出的值")
    return parser.parse_args()


def range_pair(value: str) -> tuple[float, float]:
    left, right = (float(part) for part in value.split(",", maxsplit=1))
    if not 0 <= left < right <= 1:
        raise ValueError(f"归一化范围必须满足 0 <= start < end <= 1: {value}")
    return left, right


def inspect_frame(path: Path, x_range: tuple[float, float],
                  y_range: tuple[float, float], green_delta: int,
                  keyed: bool) -> dict[str, object]:
    image = Image.open(path).convert("RGB")
    source = np.asarray(image)
    height, width = source.shape[:2]
    red = source[:, :, 0].astype(np.int16)
    green = source[:, :, 1].astype(np.int16)
    blue = source[:, :, 2].astype(np.int16)
    screen_delta = green - np.maximum(red, blue)
    subject = (screen_delta < green_delta) | (green < 160)
    ys, xs = np.where(subject)
    if not len(xs):
        x0, y0, x1, y1 = 0, 0, width, height
    else:
        x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
    subject_width = max(x1 - x0, 1)
    subject_height = max(y1 - y0, 1)
    roi_x0 = x0 + round(subject_width * x_range[0])
    roi_x1 = x0 + round(subject_width * x_range[1])
    roi_y0 = y0 + round(subject_height * y_range[0])
    roi_y1 = y0 + round(subject_height * y_range[1])
    if keyed:
        from build_sprites import key_frame

        pixels = np.asarray(key_frame(image))
        green_dominant = (
            (pixels[roi_y0:roi_y1, roi_x0:roi_x1, 3] > 0)
            & (pixels[roi_y0:roi_y1, roi_x0:roi_x1, 1].astype(np.int16)
               - np.maximum(pixels[roi_y0:roi_y1, roi_x0:roi_x1, 0].astype(np.int16),
                            pixels[roi_y0:roi_y1, roi_x0:roi_x1, 2].astype(np.int16)) >= green_delta)
        )
    else:
        pixels = source
        roi = pixels[roi_y0:roi_y1, roi_x0:roi_x1]
        red = roi[:, :, 0].astype(np.int16)
        green = roi[:, :, 1].astype(np.int16)
        blue = roi[:, :, 2].astype(np.int16)
        green_dominant = (green >= 80) & (green - red >= green_delta) & (green - blue >= green_delta)
    count = int(green_dominant.sum())
    roi_pixels = int(green_dominant.size)
    return {
        "action": path.parent.name,
        "frame": path.name,
        "width": width,
        "height": height,
        "roi_x0": roi_x0,
        "roi_y0": roi_y0,
        "roi_x1": roi_x1,
        "roi_y1": roi_y1,
        "green_pixels": count,
        "roi_pixels": roi_pixels,
        "green_ratio": f"{count / max(roi_pixels, 1):.8f}",
    }


def main() -> int:
    args = parse_args()
    x_range = range_pair(args.x_range)
    y_range = range_pair(args.y_range)
    action_filter = None if args.all_actions else set(args.actions.split(","))
    rows = []
    for action_dir in sorted(path for path in args.frames_root.iterdir() if path.is_dir()):
        if action_filter is not None and action_dir.name not in action_filter:
            continue
        for frame_path in sorted(action_dir.glob("frame-*.png")):
            rows.append(inspect_frame(frame_path, x_range, y_range, args.green_delta, args.keyed))

    if not rows:
        raise SystemExit(f"没有找到帧: {args.frames_root}")

    fieldnames = list(rows[0])
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        with args.output.open("w", newline="", encoding="utf-8-sig") as handle:
            writer = csv.DictWriter(handle, fieldnames=fieldnames)
            writer.writeheader()
            writer.writerows(rows)
        print(f"CSV: {args.output}")
    else:
        writer = csv.DictWriter(__import__("sys").stdout, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)

    hits = [row for row in rows if row["green_pixels"]]
    action_totals: dict[str, int] = {}
    for row in rows:
        action_totals[row["action"]] = action_totals.get(row["action"], 0) + int(row["green_pixels"])
    print(f"frames={len(rows)} frames_with_green={len(hits)} green_pixels={sum(int(row['green_pixels']) for row in rows)}")
    print("action_green_pixels=" + ",".join(f"{action}:{count}" for action, count in action_totals.items()))
    return 1 if args.fail_on_green and hits else 0


if __name__ == "__main__":
    raise SystemExit(main())
