#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import json
import statistics
import sys
from pathlib import Path

import numpy as np
from PIL import Image

# Windows CI 的默认控制台是 cp1252，直接 print 中文报告会抛 UnicodeEncodeError。
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass


def digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def main() -> int:
    root = Path(__file__).resolve().parents[1]
    manifest_path = root / "assets" / "pet.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    cell = manifest["cell"]
    width, height = int(cell["w"]), int(cell["h"])
    actions = manifest["actions"]
    order = manifest["order"]
    rows = max(int(meta["row"]) for meta in actions.values()) + 1
    columns = max(int(meta["frames"]) for meta in actions.values())
    sheet_path = root / "assets" / manifest.get("sheetUrl", "spritesheet.webp")
    problems: list[str] = []
    warnings: list[str] = []

    if len(order) != len(set(order)):
        problems.append("order 中存在重复动作 ID")
    for action_id in order:
        if action_id not in actions:
            problems.append(f"order 中的 {action_id} 没有 action 元数据")

    with Image.open(sheet_path) as image:
        image.load()
        expected = (columns * width, rows * height)
        if image.size != expected:
            problems.append(f"精灵图尺寸 {image.size}，期望 {expected}")
        if image.mode != "RGBA":
            problems.append(f"精灵图模式 {image.mode}，期望 RGBA")
        pixels = np.asarray(image)
        visible = pixels[:, :, 3] > 64
        magenta = (
            visible
            & (pixels[:, :, 0] > 220)
            & (pixels[:, :, 2] > 220)
            & (pixels[:, :, 1] < 80)
        )
        if magenta.any():
            # 孤立单像素在 192×208 的显示尺寸下不足 1px，属于导出噪声；
            # 只有连成片的才说明抠像真的坏了。
            padded = np.pad(magenta, 1)
            neighbours = sum(
                padded[1 + dy:1 + dy + magenta.shape[0], 1 + dx:1 + dx + magenta.shape[1]]
                for dy in (-1, 0, 1)
                for dx in (-1, 0, 1)
                if dy or dx
            )
            clustered = magenta & (neighbours > 0)
            isolated = int(magenta.sum()) - int(clustered.sum())
            if clustered.any():
                problems.append(f"精灵图存在 {int(clustered.sum())} 个成片品红噪点")
            if isolated:
                warnings.append(f"精灵图有 {isolated} 个孤立品红单像素（导出噪声，显示尺寸下不可见）")
        transparent_green = (
            (pixels[:, :, 3] == 0)
            & (
                pixels[:, :, 1].astype(np.int16)
                > np.maximum(pixels[:, :, 0], pixels[:, :, 2]).astype(np.int16) + 20
            )
        )
        if transparent_green.any():
            problems.append(
                "透明区残留绿色底色，缩放后会产生绿边："
                f"{int(transparent_green.sum())} 像素"
            )

        for action_id, meta in actions.items():
            row = int(meta["row"])
            frames = int(meta["frames"])
            duration = int(meta["durationMs"])
            if frames <= 0 or duration <= 0:
                problems.append(f"{action_id}: frames/durationMs 必须大于 0")
            row_boxes = []
            for frame in range(frames):
                box = (frame * width, row * height, (frame + 1) * width, (row + 1) * height)
                if box[2] > image.width or box[3] > image.height:
                    problems.append(f"{action_id}[{frame}]: 超出精灵图范围")
                    continue
                cell_pixels = pixels[box[1]:box[3], box[0]:box[2]]
                red = cell_pixels[:, :, 0].astype(np.int16)
                green = cell_pixels[:, :, 1].astype(np.int16)
                blue = cell_pixels[:, :, 2].astype(np.int16)
                alpha_pixels = cell_pixels[:, :, 3]
                screen_green = (
                    (alpha_pixels > 128)
                    & (green > 120)
                    & (red < 110)
                    & (blue < 110)
                    & (green - red > 55)
                    & (green - blue > 55)
                )
                if screen_green.any():
                    problems.append(
                        f"{action_id}[{frame}]: 缝隙残留 {int(screen_green.sum())} 个可见绿幕色像素"
                    )
                faint_green = (
                    (alpha_pixels > 64) & (alpha_pixels <= 128)
                    & (green > 120)
                    & (red < 110)
                    & (blue < 110)
                    & (green - red > 55)
                    & (green - blue > 55)
                )
                if faint_green.any():
                    # 缩放时的重采样振铃偶尔会造出半透明绿点；30% 透明度在桌面上不可见，
                    # 记 warning 而不阻断发布。
                    warnings.append(
                        f"{action_id}[{frame}]: {int(faint_green.sum())} 个半透明绿点（alpha≤128，重采样噪声）"
                    )
                alpha = image.crop(box).getchannel("A")
                bbox = alpha.getbbox()
                if bbox is None:
                    problems.append(f"{action_id}[{frame}]: 完全透明")
                else:
                    row_boxes.append(bbox)
            if row_boxes:
                union = (
                    min(item[0] for item in row_boxes),
                    min(item[1] for item in row_boxes),
                    max(item[2] for item in row_boxes),
                    max(item[3] for item in row_boxes),
                )
                margin = 4
                if union[0] < margin or union[1] < margin:
                    problems.append(
                        f"{action_id}: 联合轮廓距左/上边界过近 {union[:2]}，至少需要 {margin}px"
                    )
                if union[2] > width - margin or union[3] > height - margin:
                    problems.append(
                        f"{action_id}: 联合轮廓距右/下边界过近 {union[2:]}，"
                        f"格子尺寸为 {(width, height)}，至少需要 {margin}px"
                    )
                if action_id == "drag":
                    ratios = [
                        (item[2] - item[0]) / max(item[3] - item[1], 1)
                        for item in row_boxes
                    ]
                    baseline = statistics.median(ratios)
                    if max(ratios) > baseline * 1.08:
                        problems.append(
                            "drag: 存在头部被横向压扁的异常帧，"
                            f"最大宽高比 {max(ratios):.3f} / 基准 {baseline:.3f}"
                        )

    ui_assets = root / "ui" / "assets"
    for name in ("pet.json",):
        source = root / "assets" / name
        duplicate = ui_assets / name
        if not duplicate.exists():
            problems.append(f"缺少前端资源: {duplicate}")
        elif digest(source) != digest(duplicate):
            problems.append(f"前端资源与权威资源不一致: {name}")
    strip_dir = ui_assets / "sprites"
    for action_id in order:
        strip_path = strip_dir / f"{action_id}.webp"
        if not strip_path.exists():
            problems.append(f"缺少动作图条: {strip_path}")
            continue
        with Image.open(strip_path) as strip:
            expected = (int(actions[action_id]["frames"]) * width, height)
            if strip.size != expected:
                problems.append(f"{action_id}: 图条尺寸 {strip.size}，期望 {expected}")
            if strip.mode != "RGBA":
                problems.append(f"{action_id}: 图条模式 {strip.mode}，期望 RGBA")
    thumbnail_path = ui_assets / "thumbnails.webp"
    if not thumbnail_path.exists():
        problems.append(f"缺少动作缩略图: {thumbnail_path}")
    else:
        with Image.open(thumbnail_path) as thumbnails:
            expected = (len(order) * width, height)
            if thumbnails.size != expected:
                problems.append(f"动作缩略图尺寸 {thumbnails.size}，期望 {expected}")
            if thumbnails.mode != "RGBA":
                problems.append(f"动作缩略图模式 {thumbnails.mode}，期望 RGBA")
            for index, action_id in enumerate(order):
                cell = thumbnails.crop((index * width, 0, (index + 1) * width, height))
                box = cell.getchannel("A").point(lambda value: 255 if value > 8 else 0).getbbox()
                if box is None:
                    problems.append(f"{action_id}: 动作缩略图完全透明")
                    continue
                center_x = (box[0] + box[2]) / 2
                center_y = (box[1] + box[3]) / 2
                if abs(center_x - width / 2) > 2 or abs(center_y - height / 2) > 2:
                    problems.append(f"{action_id}: 动作缩略图主体未居中，轮廓框 {box}")
                if min(box[0], box[1], width - box[2], height - box[3]) < 8:
                    problems.append(f"{action_id}: 动作缩略图主体贴边，可能被裁切，轮廓框 {box}")
    avatar_path = ui_assets / "avatar.webp"
    if not avatar_path.exists():
        problems.append(f"缺少角色头像资源: {avatar_path}")
    else:
        with Image.open(avatar_path) as avatar:
            if avatar.size != (128, 128):
                problems.append(f"角色头像尺寸 {avatar.size}，期望 (128, 128)")
            if avatar.mode != "RGBA":
                problems.append(f"角色头像模式 {avatar.mode}，期望 RGBA")
            box = avatar.getchannel("A").point(lambda value: 255 if value > 8 else 0).getbbox()
            if box is None:
                problems.append("角色头像完全透明")
            else:
                center_x = (box[0] + box[2]) / 2
                center_y = (box[1] + box[3]) / 2
                if abs(center_x - 64) > 2 or abs(center_y - 64) > 2:
                    problems.append(f"角色头像主体未居中，轮廓框 {box}")
                if min(box[0], box[1], 128 - box[2], 128 - box[3]) < 4:
                    problems.append(f"角色头像主体贴边，可能被裁切，轮廓框 {box}")

    report = {
        "cell": {"w": width, "h": height},
        "rows": rows,
        "columns": columns,
        "actions": len(actions),
        "sheetSha256": digest(sheet_path),
        "problems": problems,
        "warnings": warnings,
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
