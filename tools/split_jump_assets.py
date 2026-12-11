"""Split the jump sprite sheet into lazy-loaded action strips and thumbnails."""
import json
import os
import shutil
import sys

from PIL import Image

REPRESENTATIVE_FRAME = {
    "angry": 15, "bored": 10, "burst": 19, "cheer": 6, "cry": 10,
    "doze": 15, "drag": 22, "fanservice": 13, "groove": 11, "idle": 11,
    "jump": 7, "laugh": 10, "pat": 11, "princess_pose": 15, "run": 13,
    "sad": 11, "shy": 13, "sidestep": 11, "sleep": 20, "spin": 15,
    "surprised": 10, "think": 6, "tiptoe": 13, "wave": 14,
}


def centered_thumbnail(cell: Image.Image, size: tuple[int, int], margin: float = 0.08) -> Image.Image:
    """Fit the visible pose inside a consistent transparent cell without cropping."""
    alpha = cell.getchannel("A")
    box = alpha.point(lambda value: 255 if value > 8 else 0).getbbox()
    output = Image.new("RGBA", size, (0, 0, 0, 0))
    if box is None:
        return output
    pose = cell.crop(box)
    max_width = max(1, round(size[0] * (1.0 - margin * 2)))
    max_height = max(1, round(size[1] * (1.0 - margin * 2)))
    scale = min(max_width / pose.width, max_height / pose.height)
    pose = pose.resize(
        (max(1, round(pose.width * scale)), max(1, round(pose.height * scale))),
        Image.Resampling.LANCZOS,
    )
    x = (size[0] - pose.width) // 2
    y = (size[1] - pose.height) // 2
    output.alpha_composite(pose, (x, y))
    return output


def main() -> int:
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    # 既能在仓库根目录（tools/）下跑，也能在独立工程（pets/tiaotiao/tools/）里跑：
    # 先看脚本上一级是不是就是工程根，再看当前工作目录。
    if os.path.isfile(os.path.join(root, "assets", "pet.json")):
        project = root
    elif os.path.isfile(os.path.join(os.getcwd(), "assets", "pet.json")):
        project = os.getcwd()
    else:
        project = os.path.join(root, "pets", "tiaotiao")
    source = sys.argv[1] if len(sys.argv) > 1 else os.path.join(project, "assets")
    ui_assets = sys.argv[2] if len(sys.argv) > 2 else os.path.join(project, "ui", "assets")
    manifest = json.load(open(os.path.join(source, "pet.json"), encoding="utf-8"))
    sheet = Image.open(os.path.join(source, "spritesheet.webp")).convert("RGBA")
    cell_w = int(manifest["cell"]["w"])
    cell_h = int(manifest["cell"]["h"])
    actions = manifest["actions"]
    order = manifest["order"]

    strips_dir = os.path.join(ui_assets, "sprites")
    os.makedirs(strips_dir, exist_ok=True)
    for action in order:
        meta = actions[action]
        frames = int(meta["frames"])
        row = int(meta["row"])
        strip = sheet.crop((0, row * cell_h, frames * cell_w, (row + 1) * cell_h))
        strip.save(
            os.path.join(strips_dir, f"{action}.webp"),
            lossless=True,
            method=6,
            exact=True,
        )

    thumbnails = Image.new("RGBA", (len(order) * cell_w, cell_h), (0, 0, 0, 0))
    for index, action in enumerate(order):
        row = int(actions[action]["row"])
        frame = max(0, min(int(actions[action]["frames"]) - 1, REPRESENTATIVE_FRAME[action] - 1))
        source_cell = sheet.crop(
            (frame * cell_w, row * cell_h, (frame + 1) * cell_w, (row + 1) * cell_h)
        )
        cell = centered_thumbnail(source_cell, (cell_w, cell_h))
        thumbnails.alpha_composite(cell, (index * cell_w, 0))
    thumbnails.save(
        os.path.join(ui_assets, "thumbnails.webp"),
        lossless=True,
        method=6,
        exact=True,
    )
    avatar_source = sheet.crop(
        (
            (REPRESENTATIVE_FRAME["princess_pose"] - 1) * cell_w,
            actions["princess_pose"]["row"] * cell_h,
            REPRESENTATIVE_FRAME["princess_pose"] * cell_w,
            (actions["princess_pose"]["row"] + 1) * cell_h,
        )
    )
    avatar = centered_thumbnail(avatar_source, (128, 128), margin=0.09)
    avatar.save(os.path.join(ui_assets, "avatar.webp"), lossless=True, method=6, exact=True)
    shutil.copyfile(
        os.path.join(source, "pet.json"),
        os.path.join(ui_assets, "pet.json"),
    )
    print(json.dumps({
        "strips": len(order),
        "stripDir": strips_dir,
        "thumbnails": os.path.join(ui_assets, "thumbnails.webp"),
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
