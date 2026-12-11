"""把带 alpha 通道的透明素材直接切片成精灵图（不抠像）。

用法：
  python tools/alpha_video_to_sprites.py <输入> <输出目录> [选项]

  <输入> 三种都行：
    1) 单个透明视频（prores_4444 .mov / vp9-alpha .webm / qtrle .mov）
    2) 视频目录：文件名就是动作名（idle.mov -> idle）
    3) 逐帧 PNG 平铺目录：`idle.00000042.png` 这种（AE/PR 导出的序列）
       —— 会按项目既有的时间窗口表从整段里挑 24 帧，而不是从头硬切。
  <输出目录>   产出 spritesheet.png / spritesheet.webp / pet.json

  --action NAME   单文件输入时的动作名（默认用文件名）
  --frames N      每个动作取多少帧（默认 24）
  --cols N        图集每行放几格（默认 24）
  --cell-w/--cell-h   单格尺寸（默认跳跳的 384×416）
  --ref ACTION    缩放基准动作（默认 idle，没有则取第一个）
  --no-motion     不保留帧间位移（逐帧对齐）
  --fps F         按固定帧率抽帧，忽略 --frames
  --src-fps F     平铺 PNG 序列的源帧率（默认 24）
  --dump-frames   把每动作的 24 张中间 PNG 也写出来

与绿幕管线共用对齐/缩放/拼图逻辑，只是跳过 key_frame / despill /
去绿，alpha 和颜色原样保留。
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

FFMPEG = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "_promo", "tools", "video", "node_modules", "ffmpeg-static", "ffmpeg.exe",
)
VIDEO_EXT = {".mov", ".webm", ".mp4", ".mkv", ".avi", ".gif", ".apng", ".png", ".m4v"}
SEQ_RE = re.compile(r"^(?P<action>.+)\.(?P<index>\d+)\.png$", re.IGNORECASE)



def probe(path):
    """返回 (宽, 高, 时长秒)；ffmpeg 没有 ffprobe，只能解析日志。"""
    proc = subprocess.run([FFMPEG, "-hide_banner", "-i", path], capture_output=True, text=True)
    log = (proc.stderr or "") + (proc.stdout or "")
    size = (0, 0)
    duration = 0.0
    for line in log.splitlines():
        if "Video:" in line and "x" in line and not size[0]:
            for token in line.replace(",", " ").split():
                if "x" in token:
                    head, _, tail = token.partition("x")
                    if head.isdigit() and tail.isdigit():
                        size = (int(head), int(tail))
                        break
        if "Duration:" in line and not duration:
            stamp = line.split("Duration:")[1].split(",")[0].strip()
            try:
                hh, mm, ss = stamp.split(":")
                duration = int(hh) * 3600 + int(mm) * 60 + float(ss)
            except ValueError:
                pass
    return size[0], size[1], duration


def _decode_args(video):
    """WebM 的 alpha 在同名辅助轨里，内置 vp9 解码器会丢，必须走 libvpx。"""
    if video.lower().endswith((".webm", ".mkv")):
        return ["-c:v", "libvpx-vp9"]
    return []


def flat_sequences(root):
    """识别 `<动作>.<序号>.png` 平铺目录，返回 {动作: [(序号, 路径), ...]}。"""
    buckets = {}
    for name in os.listdir(root):
        match = SEQ_RE.match(name)
        if not match:
            continue
        buckets.setdefault(match.group("action"), []).append(
            (int(match.group("index")), os.path.join(root, name))
        )
    for items in buckets.values():
        items.sort(key=lambda pair: pair[0])
    return buckets


def window_times(action, count, src_fps):
    """按 extract_jump 的时间窗口表算目标帧的源时间点。

    表里是 (起点秒, 时长秒, 目标fps)；拍不出 24 帧时退回均匀撒点，
    这样新动作（表里没有）也能出图集。
    """
    try:
        import extract_jump as EJ
    except Exception:  # noqa: BLE001
        return None
    window = getattr(EJ, "WINDOWS", {}).get(action)
    if not window:
        return None
    start, duration, fps = window
    if fps <= 0 or duration <= 0:
        return None
    return [start + index / fps for index in range(count)]


def select_indices(action, total, count, src_fps):
    """把目标时间点换算成 PNG 序号。"""
    times = window_times(action, count, src_fps)
    if times is None:
        if total <= count:
            indices = list(range(total))
            while len(indices) < count:
                indices.append(indices[-1] if indices else 0)
            return indices
        step = (total - 1) / float(count - 1)
        return [min(total - 1, round(index * step)) for index in range(count)]
    indices = [min(total - 1, max(0, round(t * src_fps))) for t in times]
    try:
        import extract_jump as EJ

        order = getattr(EJ, "IDLE_FRAME_ORDER", None)
        if action == "idle" and order and len(order) == count:
            return [indices[i] for i in order]
    except Exception:  # noqa: BLE001
        pass
    return indices


def copy_sequence(items, action, dst, count, src_fps):
    """从一段 PNG 序列里挑 count 帧写进 frame-XXX.png。"""
    os.makedirs(dst, exist_ok=True)
    indices = select_indices(action, len(items), count, src_fps)
    for slot, index in enumerate(indices, start=1):
        shutil.copyfile(items[index][1], os.path.join(dst, f"frame-{slot:03d}.png"))
    return len(indices)


def _scratch(root, prefix):
    """在工作目录里建临时文件夹。

    不用系统 TEMP：这台机器的 ffmpeg 无法在 C:\...\Temp 下写文件
    （image2 报 "Could not open file"），放在输出目录旁边最稳。
    """
    path = tempfile.mkdtemp(prefix=prefix, dir=root)
    return path


def extract(video, out_dir, frames, fps):
    """抽帧成 frame-001.png ...，alpha 原样保留。"""
    os.makedirs(out_dir, exist_ok=True)
    width, height, duration = probe(video)
    if not width:
        raise RuntimeError(f"不是可解码的视频：{video}")
    args = [FFMPEG, "-y", "-loglevel", "error"] + _decode_args(video) + ["-i", video]
    if fps:
        args += ["-vf", f"fps={fps}"]
    elif duration > 0:
        args += ["-vf", f"fps={frames / duration:.6f}", "-frames:v", str(frames)]
    else:
        args += ["-frames:v", str(frames)]
    args += ["-pix_fmt", "rgba", os.path.join(out_dir, "frame-%03d.png")]
    subprocess.run(args, check=True)
    written = sorted(f for f in os.listdir(out_dir) if f.startswith("frame-"))
    if not written:
        raise RuntimeError(f"抽帧为空：{video}")
    return len(written), (width, height)


def has_alpha(video, scratch_root):
    """单帧探针：判断这个视频是否真的带透明通道。"""
    width, height, _ = probe(video)
    if not width:
        return False
    probe_dir = _scratch(scratch_root, "alpha-probe-")
    out = os.path.join(probe_dir, "probe.png")
    subprocess.run(
        [FFMPEG, "-y", "-loglevel", "error"] + _decode_args(video)
        + ["-i", video, "-frames:v", "1", "-pix_fmt", "rgba", out],
        check=False,
    )
    if not os.path.isfile(out):
        return False
    from PIL import Image

    with Image.open(out) as im:
        if im.mode not in ("RGBA", "LA"):
            return False
        low = im.getchannel("A").getextrema()[0]
    shutil.rmtree(probe_dir, ignore_errors=True)
    return low < 250


def apply_frame_plan(plan, sequences, frames_root, count):
    """用现成动作的帧顶替某个动作（不重新生成视频）。

    plan 形如 {"tiptoe": {"source": "run", "indices": [42, 43, ...]}}；
    省略 indices 时从源动作里均匀取 count 帧。
    """
    for target, spec in plan.items():
        source = spec.get("source") or target
        items = sequences.get(source)
        if not items:
            raise SystemExit(f"帧计划里的源动作不存在：{source}")
        indices = spec.get("indices")
        if indices:
            indices = [min(len(items) - 1, max(0, int(i))) for i in indices]
        else:
            indices = select_indices(target, len(items), count, 24.0)
        dst = os.path.join(frames_root, target)
        os.makedirs(dst, exist_ok=True)
        for name in os.listdir(dst):
            os.remove(os.path.join(dst, name))
        for slot, index in enumerate(indices, start=1):
            shutil.copyfile(items[index][1], os.path.join(dst, f"frame-{slot:03d}.png"))
        print(f"{target}: 借用 {source} 的 {len(indices)} 帧（{indices[0]}…{indices[-1]}）")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("source")
    ap.add_argument("out_dir")
    ap.add_argument("--action")
    ap.add_argument("--char", default="tiaotiao",
                    help="角色名：决定时长表与 idle 视觉归一（默认 tiaotiao）")
    ap.add_argument("--frames", type=int, default=24)
    ap.add_argument("--cols", type=int, default=24)
    ap.add_argument("--cell-w", type=int)
    ap.add_argument("--cell-h", type=int)
    ap.add_argument("--ref")
    ap.add_argument("--fps", type=float)
    ap.add_argument("--src-fps", type=float, default=24.0,
                    help="平铺 PNG 序列的源帧率（默认 24，即视频原帧率）")
    ap.add_argument("--no-motion", action="store_true")
    ap.add_argument("--frame-plan", help="JSON：用现成动作的帧顶替某个动作，例如 {\"tiptoe\":{\"source\":\"run\",\"indices\":[...]}}")
    ap.add_argument("--dump-frames", action="store_true")
    ap.add_argument("--work-dir", help="临时抽帧目录的父目录（默认放在输出目录旁边）")
    ap.add_argument("--keep-work", action="store_true")
    a = ap.parse_args()

    sequences = {}
    if os.path.isdir(a.source):
        names = os.listdir(a.source)
        sequences = flat_sequences(a.source)
        frames_direct = sorted(n for n in names if n.startswith("frame-") and n.endswith(".png"))
        videos = sorted(
            os.path.join(a.source, name)
            for name in names
            if os.path.splitext(name)[1].lower() in VIDEO_EXT and not SEQ_RE.match(name)
        )
        if sequences:
            videos = []
        elif frames_direct:
            videos = [a.source]
        elif not videos:
            raise SystemExit(f"目录里没找到视频或 PNG 序列：{a.source}")
    else:
        videos = [a.source]

    work = _scratch(
        a.work_dir or os.path.dirname(os.path.abspath(a.out_dir)) or ".",
        "alpha-sprites-",
    )
    frames_root = os.path.join(work, "frames")
    actions = []
    try:
        for action, items in sorted(sequences.items()):
            dst = os.path.join(frames_root, action)
            count = copy_sequence(items, action, dst, a.frames, a.src_fps)
            print(f"{action}: {count}/{len(items)} 帧（平铺 PNG 序列）")
            actions.append(action)
        if a.frame_plan:
            plan = json.load(open(a.frame_plan, encoding="utf-8"))
            apply_frame_plan(plan, sequences, frames_root, a.frames)
        for video in videos:
            if os.path.isdir(video):
                # 直接喂一个已经抽好的 PNG 序列目录（frame-*.png）
                action = a.action or os.path.basename(os.path.normpath(video))
                dst = os.path.join(frames_root, action)
                os.makedirs(dst, exist_ok=True)
                for name in sorted(os.listdir(video)):
                    if name.startswith("frame-") and name.endswith(".png"):
                        shutil.copyfile(os.path.join(video, name), os.path.join(dst, name))
                print(f"{action}: {len(os.listdir(dst))} 帧（PNG 序列）")
                actions.append(action)
                continue
            action = a.action if (a.action and len(videos) == 1) else os.path.splitext(
                os.path.basename(video)
            )[0]
            if not has_alpha(video, work):
                raise SystemExit(
                    f"{os.path.basename(video)} 没有 alpha 通道；绿幕素材请用 build_sprites.py"
                )
            count, size = extract(video, os.path.join(frames_root, action), a.frames, a.fps)
            print(f"{action}: {count} 帧 {size[0]}x{size[1]}")
            actions.append(action)

        os.environ["TIAOTIAO_ALPHA_SOURCE"] = "1"
        import build_sprites as BS

        BS.ALPHA_SOURCE = True
        default_cell = (384, 416)
        BS.CELL_W = a.cell_w or default_cell[0]
        BS.CELL_H = a.cell_h or default_cell[1]
        BS.FOOT_Y = BS.CELL_H - 8.0
        BS.pack_character(
            a.char,
            frames_root,
            a.out_dir,
            actions,
            cols=a.cols,
            ref_action=a.ref or ("idle" if "idle" in actions else actions[0]),
            motion=not a.no_motion,
            dump_frames=a.dump_frames,
        )
        manifest = json.load(open(os.path.join(a.out_dir, "pet.json"), encoding="utf-8"))
        print(json.dumps(
            {"actions": len(manifest["order"]), "cell": manifest["cell"],
             "out": os.path.abspath(a.out_dir)},
            ensure_ascii=False,
        ))
    finally:
        if a.keep_work:
            print("work dir", work)
        else:
            shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
