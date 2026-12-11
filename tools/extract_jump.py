"""把「跳跳公主」的视频抽成 24 帧：<JUMP_WORK_ROOT>/frames/<action>/frame-XXX.png

用法：python tools/extract_jump.py [--only idle,wave,run]
窗口按动作节奏：慢动作 2.4s@10fps，中速 2.0s@12fps，快动作 1.0s@24fps（run 用 0.8s@30fps）。
害羞源视频前约 1 秒仍在中性站姿，必须从动作起势后取完整窗口。
"""
import argparse
import os
import shutil
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FFMPEG = os.path.join(ROOT, "_promo", "tools", "video", "node_modules", "ffmpeg-static", "ffmpeg.exe")
SRC = "D:/dsh/tmp/jump/vid"
DST = "D:/dsh/tmp/jump/frames"
_WORK_ROOT = os.path.abspath(os.environ.get("JUMP_WORK_ROOT", "D:/dsh/tmp/jump"))
SRC = os.path.join(_WORK_ROOT, "vid")
DST = os.path.join(_WORK_ROOT, "frames")
FRAME_SIZE = int(os.environ.get("JUMP_FRAME_SIZE", "960"))

WINDOWS = {
    "idle": (0.2, 2.4, 10),
    "wave": (0.3, 2.0, 12),
    "run": (2.6, 1.2, 20),
    "jump": (2.43, 1.47, 16.4),   # 起跳→最高点(f95, lift 49px@480)→落地，30fps 探针自动定位
    "laugh": (0.3, 2.0, 12),
    "angry": (0.3, 2.0, 12),
    "surprised": (2.35, 1.20, 20.0),  # 只取"受惊瞬间"1.2s@20fps，50ms/帧，避免跨帧突变
    "cry": (0.3, 2.4, 10),
    "burst": (1.95, 3.00, 8),   # 1.95+3.00=4.95<5.0，避免超出片长被复制出重复尾帧
    "shy": (1.0, 3.4, 8),   # 1.0s 起取 3.4s，覆盖抬手、遮脸、停留，24 帧落点约 1.0–4.0s
    "sad": (0.3, 2.4, 10),
    "bored": (0.2, 2.4, 10),
    "sleep": (0.2, 3.8, 6.3),
    "think": (0.3, 2.4, 10),
    "pat": (0.3, 2.0, 12),
    "drag": (0.3, 2.4, 10),
    "tiptoe": (0.3, 2.0, 12),
    "sidestep": (0.3, 2.0, 12),
    "fanservice": (1.0, 3.0, 8),  # 取跑近后的停步、肩头回报和提裙饭撒
    "groove": (0.3, 2.0, 12),
    "princess_pose": (0.5, 3.0, 8),  # 保留抬手、提裙、抬下巴和稳定收势
    "spin": (0.60, 2.80, 8.6),
    "cheer": (0.3, 2.0, 12),
    "doze": (0.3, 2.4, 10),
}

# 原视频整段约每 1 秒眨一次眼，直接抽 2.4 秒会出现两次眨眼。
# 保留身体呼吸与摇摆，只留下一次完整眨眼，并重复开头 3 个睁眼帧补足 24 帧。
IDLE_FRAME_ORDER = [0, 1, 2, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 0, 1, 2]


def _video_dur(mp4, default=5.0):
    """拿视频时长：优先 ffprobe，其次解析 ffmpeg -i 的 stderr，最后回退 default。"""
    import re
    try:
        out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                              "-of", "default=nw=1:nk=1", mp4], capture_output=True, text=True)
        v = float((out.stdout or "").strip())
        if v > 0:
            return v
    except Exception:
        pass
    try:
        out = subprocess.run(["ffmpeg", "-i", mp4], capture_output=True, text=True)
        m = re.search(r"Duration:\s*(\d+):(\d+):(\d+\.\d+)", out.stderr or "")
        if m:
            h, mi, se = int(m.group(1)), int(m.group(2)), float(m.group(3))
            return h * 3600 + mi * 60 + se
    except Exception:
        pass
    return default


def pick(mp4, out, start, dur, fps, count=24):
    total = _video_dur(mp4)
    if total and start + dur > total - 0.02:
        start = max(0.0, total - dur - 0.02)
    shutil.rmtree(out, ignore_errors=True)
    os.makedirs(out, exist_ok=True)
    subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-ss", f"{start:.2f}", "-t", f"{dur:.2f}",
                    "-i", mp4, "-vf", f"fps={fps},scale={FRAME_SIZE}:{FRAME_SIZE}:flags=lanczos",
                    "-y", os.path.join(out, "f%03d.png")], check=True)
    files = sorted(f for f in os.listdir(out) if f.endswith(".png"))
    if not files:
        raise SystemExit(f"no frames for {mp4}")
    while len(files) < count:
        last = files[-1]
        name = f"x{len(files)+1:03d}.png"
        shutil.copy(os.path.join(out, last), os.path.join(out, name))
        files.append(name)
    for f in files[:count]:
        os.rename(os.path.join(out, f), os.path.join(out, "frame-" + f[1:]))
    for f in files[count:]:
        os.remove(os.path.join(out, f))
    return len([f for f in os.listdir(out) if f.startswith("frame-")])


def reorder_frames(out, order):
    files = sorted(os.path.join(out, f) for f in os.listdir(out) if f.startswith("frame-"))
    if len(files) != len(order):
        raise SystemExit(f"{out}: expected {len(order)} frames, got {len(files)}")
    temp = [os.path.join(out, f"reorder-{i:03d}.png") for i in range(len(order))]
    for target, source in zip(temp, order):
        shutil.copy2(files[source], target)
    for target, original in zip(temp, files):
        os.replace(target, original)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    a = ap.parse_args()
    only = set(a.only.split(",")) if a.only else None
    for act, (st, du, fps) in WINDOWS.items():
        if only and act not in only:
            continue
        mp4 = os.path.join(SRC, f"{act}.mp4")
        if not os.path.isfile(mp4):
            continue
        out = os.path.join(DST, act)
        n = pick(mp4, out, st, du, fps)
        if act == "idle":
            reorder_frames(out, IDLE_FRAME_ORDER)
        print(f"{act:14s} {n} frames")
