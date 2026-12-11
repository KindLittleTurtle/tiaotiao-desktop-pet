"""Turn rendered frames into a transparent, aligned sprite sheet.

Pipeline: chroma-key green screen (border flood fill, so interior greens stay),
despill, trim, normalize scale/position, pack into cells, write manifest.

Usage:
  python build_sprites.py <character> <framesRoot> <outDir> [--cols 16]
framesRoot/<action>/frame-*.png
"""
import argparse, glob, json, os
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

CELL_W, CELL_H = 192, 208
SAT = 1.0
CON = 1.0
FOOT_Y = 200.0

# 源帧已经带 alpha（透明视频导出）时整条绿幕链路都要跳过：不抠像、不去绿、
# 不做色度清理，否则会把本来就干净的抗锯齿边缘和绿色设计误伤。
ALPHA_SOURCE = os.environ.get("TIAOTIAO_ALPHA_SOURCE") == "1"


# 动作语义上的特殊处理
KEEP_ALL_FRAMES = {"sleep"}   # 睡觉要保留"躺下"的宽扁帧，不能被离群帧过滤掉
ANCHOR_X = {"run"}
# 跳跃只保留清晰可读的离地幅度。云朵 v2 的 jump 与 idle 角色面积基本一致；
# 过大的位移会被挤进单格时反向迫使整只角色缩小。
LIFT_BOOST = {"jump": 0.36, "tiptoe": 0.32}
ACTION_VISUAL_SCALE = {
    "drag": (1.12, 1.12),
    "sidestep": (1.08, 0.97),
}  # 被拎起时收腿会天然变矮；旧侧向片段沿用已验证的头身比补偿
TIAOTIAO_DURATION_MS = {
    # 跳跳是表演型角色：快动作保持利落，情绪/叙事动作要留给用户看清
    # “起势—表情—收势”，不能把 24 帧压成一闪而过。
    "angry": 2800, "bored": 3200, "burst": 3600, "cheer": 2400,
    "cry": 3600, "doze": 2800, "drag": 2400, "fanservice": 3600,
    "groove": 2200, "idle": 5200, "jump": 1600, "laugh": 2400,
    "pat": 2600, "princess_pose": 3400, "run": 1600, "sad": 3600,
    "shy": 4200, "sidestep": 2400, "sleep": 4800, "spin": 3000,
    "surprised": 2400, "think": 3200, "tiptoe": 2000, "wave": 2600,
}


def load_frames(d):
    return sorted(glob.glob(os.path.join(d, "frame-*.png")))


def bg_color(a):
    h, w, _ = a.shape
    border = np.concatenate([a[0], a[-1], a[:, 0], a[:, -1]])
    return np.median(border, axis=0)


def greenness(a):
    return a[:, :, 1] - np.maximum(a[:, :, 0], a[:, :, 2])


def leg_gap_region(a):
    """Estimate the narrow lower-center gap between the legs from the subject bounds."""
    green_delta = greenness(a)
    subject = (green_delta < 28.0) | (a[:, :, 1] < 160.0)
    ys, xs = np.nonzero(subject)
    region = np.zeros(subject.shape, dtype=bool)
    if not len(xs):
        return region
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    width = x1 - x0
    height = y1 - y0
    left = x0 + round(width * 0.43)
    right = x0 + round(width * 0.57)
    top = y0 + round(height * 0.76)
    bottom = y0 + round(height * 0.96)
    region[top:bottom, left:right] = True
    return region


def _key_frame_bytes(path):
    with Image.open(path) as image:
        if ALPHA_SOURCE:
            return image.convert("RGBA").tobytes(), image.size
        keyed = key_frame(image.convert("RGB"))
    return keyed.tobytes(), keyed.size


def key_frames(paths, workers=None):
    """Key frames in parallel; falls back to serial for tiny batches."""
    if ALPHA_SOURCE:
        result = []
        for path in paths:
            with Image.open(path) as image:
                result.append(image.convert("RGBA"))
        return result
    if len(paths) < 4 or os.environ.get("TIAOTIAO_SERIAL_KEY"):
        return [key_frame(Image.open(path)) for path in paths]
    from multiprocessing import Pool

    workers = workers or min(16, os.cpu_count() or 1)
    with Pool(workers) as pool:
        results = pool.map(_key_frame_bytes, paths, chunksize=1)
    return [Image.frombytes("RGBA", size, data) for data, size in results]


def outline_tuning():
    """描边厚度旋钮（用环境变量传给子进程，Windows spawn 也能生效）。

    inner: 向内把描边带加宽 N 像素（改色不改轮廓，风险为零）。
    grow:  向外把轮廓整体外扩 N 像素并填描边色（描边真正变粗）。
    """
    inner = int(os.environ.get("TIAOTIAO_OUTLINE_INNER", "0") or 0)
    grow = int(os.environ.get("TIAOTIAO_OUTLINE_GROW", "0") or 0)
    return max(0, inner), max(0, grow)


def _open_mask(mask, size=3):
    """Morphological opening that drops 1px lines but keeps real holes."""
    img = Image.fromarray((mask * 255).astype(np.uint8), "L")
    opened = img.filter(ImageFilter.MinFilter(size)).filter(ImageFilter.MaxFilter(size))
    return np.asarray(opened) > 0


def key_frame(img: Image.Image, tol=24.0):
    """Key the green screen while keeping the drawn outline and its soft matte.

    Only pixels that are essentially the screen colour seed the background.
    Pixels that picked up green spill stay in the frame: their alpha is solved
    from the green excess and the luma drop, then the colour is decontaminated
    from nearby opaque pixels and despilled.  The previous ``g > 24`` seed also
    matched outline pixels (for example [79,154,46] against a [59,204,39]
    screen), so the flood fill ate the contour and left chewed edges.
    """
    a = np.asarray(img.convert("RGB")).astype(np.float32)
    h, w, _ = a.shape
    bg = bg_color(a)
    dist = np.sqrt(((a - bg) ** 2).sum(axis=2))
    g = greenness(a)

    # 预先把"暗绿地面阴影"涂成背景色：wan 有时会在脚下画一层暗绿阴影，
    # 其绿色分量仍占主导，但亮度低、离背景色远，原逻辑会把它留成灰块。
    # 只清理脚底附近的暗绿地面阴影；不能把角色中部的暗色描边一起涂成背景，
    # 那会在左/右侧留下一刀切的直边。
    shadow_luma = a[:, :, 0] * 0.299 + a[:, :, 1] * 0.587 + a[:, :, 2] * 0.114
    shadow_rows = np.indices(shadow_luma.shape)[0] > h * 0.72
    shadow = (g > 60) & (shadow_luma < 105) & (a.max(axis=2) < 160) & shadow_rows
    a[shadow] = bg
    dist = np.sqrt(((a - bg) ** 2).sum(axis=2))
    g = greenness(a)

    mask_source = a.copy()
    seeds = dist < tol
    candidate_mask = Image.fromarray(seeds.astype(np.uint8) * 255, "L").copy()
    for x in range(w):
        for y in (0, h - 1):
            if candidate_mask.getpixel((x, y)) == 255:
                ImageDraw.floodfill(candidate_mask, (x, y), 128, thresh=0)
    for y in range(h):
        for x in (0, w - 1):
            if candidate_mask.getpixel((x, y)) == 255:
                ImageDraw.floodfill(candidate_mask, (x, y), 128, thresh=0)
    outer = np.asarray(candidate_mask) == 128

    bg_excess = max(float(bg[1] - max(bg[0], bg[2])), 1.0)
    chroma_alpha = np.clip((bg_excess - np.clip(g, 0.0, None) - 4.0) / max(bg_excess - 4.0, 1.0), 0.0, 1.0)
    bg_luma = float(bg[0] * 0.299 + bg[1] * 0.587 + bg[2] * 0.114)
    luma = a[:, :, 0] * 0.299 + a[:, :, 1] * 0.587 + a[:, :, 2] * 0.114
    # 深色描边与绿幕混合后亮度低于背景，用亮度差补回描边 alpha。
    luma_alpha = np.clip((bg_luma - luma - 6.0) / 70.0, 0.0, 1.0)

    leg_gap = leg_gap_region(a)
    # 只清理成片的封闭绿幕（腿间、手臂内侧）；opening 保住 1px 描边。
    enclosed = _open_mask((~outer) & (dist < 60.0) & (g > 40.0), 3)
    enclosed_leg = _open_mask(
        leg_gap & (dist < 200.0) & (g > 30.0) & (chroma_alpha < 0.25), 3
    )
    # 裙摆与腿之间的封闭纯绿细缝可能只有 1px，opening 会把它当成描边保留；
    # 纯背景色（dist < 24）无条件清掉。
    strict_screen = (~outer) & (dist < 24.0)
    mask = outer | enclosed | enclosed_leg | strict_screen

    edge_band = np.asarray(
        Image.fromarray((mask * 255).astype(np.uint8), "L").filter(ImageFilter.MaxFilter(7))
    ) > 0
    edge_zone = edge_band & (~mask)
    alpha = np.ones((h, w), np.float32)
    alpha[mask] = 0.0
    alpha[edge_zone] = np.maximum(chroma_alpha[edge_zone], luma_alpha[edge_zone])
    alpha[edge_zone & (chroma_alpha < 0.08)] = 0.0
    alpha[edge_zone & (dist < 10.0)] = 0.0

    # 对部分透明像素做绿幕反混合，恢复"角色色 + alpha"。
    edge = alpha < 0.995
    safe_alpha = np.maximum(alpha[:, :, None], 0.04)
    reconstructed = np.clip((a - (1.0 - alpha[:, :, None]) * bg) / safe_alpha, 0.0, 255.0)
    a = np.where(edge[:, :, None], reconstructed, a)

    # 从最近的实心像素取色（4px 内），去掉半透明边上的绿/黄污染，同时
    # 避免 BoxBlur 把描边和脸颊的平均色抹成灰点。
    opaque = alpha > 0.9
    filled = np.zeros_like(opaque)
    offsets = sorted(
        ((dy, dx) for dy in range(-4, 5) for dx in range(-4, 5) if dy or dx),
        key=lambda o: o[0] * o[0] + o[1] * o[1],
    )
    for dy, dx in offsets:
        if filled[edge].all():
            break
        src_y = slice(max(0, -dy), h - max(0, dy))
        dst_y = slice(max(0, dy), h - max(0, -dy))
        src_x = slice(max(0, -dx), w - max(0, dx))
        dst_x = slice(max(0, dx), w - max(0, -dx))
        take = np.zeros_like(edge)
        take[dst_y, dst_x] = opaque[src_y, src_x]
        take &= edge & (~filled)
        mask = take[dst_y, dst_x]
        if mask.any():
            a[dst_y, dst_x][mask] = a[src_y, src_x][mask]
        filled |= take

    # 没有实心邻居的细边退化为轻度去色，避免留下橄榄色描边。
    other = np.maximum(a[:, :, 0], a[:, :, 2])
    spill = edge & (a[:, :, 1] > other + 1.0)
    a[:, :, 1] = np.where(spill, other + 1.0, a[:, :, 1])

    # 裙摆两侧/下摆是半透明蓝布，绿幕透过来会留下淡绿色。只在裙摆 ROI 内
    # 去绿，保护中间的薄荷色围兜、腰封和头顶绿芽。
    ys, xs = np.nonzero(alpha > 0.16)
    if len(xs):
        x0, x1, y0, y1 = int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())
        body_h = max(y1 - y0, 1)
        body_w = max(x1 - x0, 1)
        Y, X = np.indices(alpha.shape)
        skirt_roi = (Y > y0 + body_h * 0.60) & (
            (X < x0 + body_w * 0.33)
            | (X > x1 - body_w * 0.33)
            | (Y > y0 + body_h * 0.80)
        )
        g_now = a[:, :, 1] - np.maximum(a[:, :, 0], a[:, :, 2])
        pale_green = skirt_roi & (alpha > 0.2) & (g_now > 4.0)
        if pale_green.any():
            avg = (a[:, :, 0] + a[:, :, 2]) / 2.0 + 3.0
            a[:, :, 1] = np.where(pale_green, np.minimum(a[:, :, 1], avg), a[:, :, 1])

        # 极少数压缩噪声仍会留下纯绿幕色；头顶绿芽区域之外直接清掉。
        screen_green = (
            (alpha > 0.1)
            & (a[:, :, 1] > 120)
            & (a[:, :, 0] < 110)
            & (a[:, :, 2] < 110)
            & (a[:, :, 1] - a[:, :, 0] > 55)
            & (a[:, :, 1] - a[:, :, 2] > 55)
        )
        screen_green[: y0 + int(body_h * 0.22)] = False
        if screen_green.any():
            a[screen_green] = 0
            alpha[screen_green] = 0

    # 以“描边也属于主体”的硬分界重建 alpha：先圈出所有非纯绿像素
    # （含被绿幕污染的描边），再羽化外沿。描边不再被色度蒙版啃掉，
    # 描边内的残留绿用最近实心像素的颜色填充。
    mdist = np.sqrt(((mask_source - bg) ** 2).sum(axis=2))
    mg = greenness(mask_source)
    mluma = mask_source[:, :, 0] * 0.299 + mask_source[:, :, 1] * 0.587 + mask_source[:, :, 2] * 0.114
    subject = (mdist > 24.0) & (
        (mg < 30.0) | (mluma < bg_luma - 14.0) | (mdist > 80.0)
    )
    smask = Image.fromarray((subject * 255).astype(np.uint8), "L")
    smask = smask.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(3))
    smask = smask.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(3))
    inner, grow = outline_tuning()
    solid = np.asarray(smask) > 0
    # 描边带整体填成正常描边色：不抠、不删，绿幕污染和缺口都被覆盖。
    eroded = np.asarray(smask.filter(ImageFilter.MinFilter(5 + 2 * inner))) > 0
    ring = solid & (~eroded)
    clean = ring & (mg < 15.0) & (mluma < 220.0) & (mluma > 60.0)
    outline = None
    if clean.any():
        keep = max(1, min(100, int(os.environ.get("TIAOTIAO_OUTLINE_KEEP", "100") or 100)))
        pick = clean
        if keep < 100:
            # 描边带的取样里混着大量体色/抗锯齿浅灰；只取最暗的一截才是真正的描边色。
            pick = clean & (mluma <= np.percentile(mluma[clean], keep))
            if not pick.any():
                pick = clean
        outline = np.median(mask_source[pick], axis=0)
        # 只覆盖绿幕污染/灰色描边；彩色设计（粉蝴蝶结、绿叶子）保持原色。
        a[ring, :3] = outline

    blurred = np.asarray(smask.filter(ImageFilter.GaussianBlur(0.9))).astype(np.float32) / 255.0
    new_alpha = np.clip((blurred - 0.30) / 0.40, 0.0, 1.0)
    # 手臂/脸颊之间的窄缝是纯绿幕；羽化不能把它桥接成“粘连”。
    new_alpha[mdist < 30.0] = 0.0
    new_alpha[(mdist < 70.0) & (mg > 55.0)] = 0.0
    if grow and outline is not None:
        # 向外加粗描边：轮廓外扩 grow 像素，整段填描边色后再羽化。
        grown_img = smask.filter(ImageFilter.MaxFilter(2 * grow + 1))
        grown = np.asarray(grown_img) > 0
        band = grown & (~solid)
        if band.any():
            grown_blur = np.asarray(grown_img.filter(ImageFilter.GaussianBlur(0.9))).astype(
                np.float32
            ) / 255.0
            new_alpha = np.maximum(new_alpha, np.clip((grown_blur - 0.30) / 0.40, 0.0, 1.0))
            a[band, :3] = outline

    # 新纳入的边缘像素从最近的实心像素取色（正常描边色），并去绿。
    opaque = alpha > 0.8
    filled = opaque.copy()
    edge = (new_alpha > 0.05) & (~opaque)
    offsets = sorted(
        ((dy, dx) for dy in range(-4, 5) for dx in range(-4, 5) if dy or dx),
        key=lambda o: o[0] * o[0] + o[1] * o[1],
    )
    for dy, dx in offsets:
        if filled[edge].all():
            break
        src_y = slice(max(0, -dy), h - max(0, dy))
        dst_y = slice(max(0, dy), h - max(0, -dy))
        src_x = slice(max(0, -dx), w - max(0, dx))
        dst_x = slice(max(0, dx), w - max(0, -dx))
        take = np.zeros_like(edge)
        take[dst_y, dst_x] = opaque[src_y, src_x]
        take &= edge & (~filled)
        mask = take[dst_y, dst_x]
        if mask.any():
            a[dst_y, dst_x][mask] = a[src_y, src_x][mask]
        filled |= take

    other = np.maximum(a[:, :, 0], a[:, :, 2])
    spill = (
        (new_alpha > 0.05)
        & (mdist < 80.0)
        & (a[:, :, 1] > other + 2.0)
    )
    a[:, :, 1] = np.where(spill, other + 2.0, a[:, :, 1])
    alpha = new_alpha

    alpha[alpha < 0.01] = 0.0
    a[alpha <= 0.0] = 0.0
    return Image.fromarray(
        np.dstack([a, np.clip(alpha, 0.0, 1.0) * 255.0]).astype(np.uint8),
        "RGBA",
    )


def resize_rgba_premultiplied(im: Image.Image, size):
    """按预乘 alpha 缩放 RGBA，避免透明背景色污染原生软边。"""
    source = np.asarray(im).astype(np.float32)
    alpha = source[:, :, 3:4] / 255.0
    premultiplied = np.dstack([source[:, :, :3] * alpha, source[:, :, 3:4]])
    scaled = Image.fromarray(np.clip(premultiplied, 0.0, 255.0).astype(np.uint8), "RGBA")
    shrinking = size[0] < im.width or size[1] < im.height
    # 缩小使用面积平均，避免 Lanczos 在透明边界产生振铃色点；
    # 确需放大时再用 Lanczos 保留细节。
    resample = Image.Resampling.BOX if shrinking else Image.Resampling.LANCZOS
    scaled = scaled.resize(size, resample)
    result = np.asarray(scaled).astype(np.float32)
    out_alpha = result[:, :, 3:4] / 255.0
    out_rgb = result[:, :, :3] / np.maximum(out_alpha, 1e-6)
    out_rgb = np.where(out_alpha > 0.0, np.clip(out_rgb, 0.0, 255.0), 0.0)
    return Image.fromarray(
        np.dstack([out_rgb, result[:, :, 3:4]]).astype(np.uint8),
        "RGBA",
    )


def bbox(im: Image.Image, thr=110, min_frac=0.02):
    """Bounding box of the main silhouette.

    Rows/columns whose opaque mass is negligible (leftover shadow, specks,
    despill fringes) are dropped, so the normalisation follows the character
    rather than stray pixels."""
    a = np.asarray(im.getchannel("A")) > thr
    if not a.any():
        return None
    rows = a.sum(axis=1).astype(np.float32)
    cols = a.sum(axis=0).astype(np.float32)
    rlim = rows.max() * min_frac
    clim = cols.max() * min_frac
    ys = np.where(rows > rlim)[0]
    xs = np.where(cols > clim)[0]
    if len(ys) == 0 or len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def _alpha_metrics(im):
    """角色在画面里的重心与脚底（alpha 掩膜），用来保留原始位移。"""
    a = np.asarray(im.getchannel("A"))
    ys, xs = np.nonzero(a > 110)
    if len(ys) == 0:
        return None
    return {"cx": float(xs.mean()),
            "foot": float(np.percentile(ys, 99.5)),
            "top": float(np.percentile(ys, 0.5)),
            "bbox_bottom": float(ys.max())}


def _loose_box(cell):
    """包含柔边与描边在内的轮廓范围。"""
    alpha = np.asarray(cell.getchannel("A")) > 8
    ys, xs = np.nonzero(alpha)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def _fit_cell_margins(cells, margin=7):
    """按整行动作的联合轮廓缩放并平移，确保每一帧都留出安全边距。"""
    def union_box(boxes):
        valid = [b for b in boxes if b]
        if not valid:
            return None
        return (
            min(b[0] for b in valid),
            min(b[1] for b in valid),
            max(b[2] for b in valid),
            max(b[3] for b in valid),
        )

    boxes = [_loose_box(c) for c in cells]
    whole = union_box(boxes)
    if whole is None:
        return cells

    # 留 2px 给 Pillow 的取整误差；描边在调用本函数后再补，因此最终
    # 仍保留至少 5px 的实际空间。
    available_w = CELL_W - margin * 2 - 2
    available_h = CELL_H - margin * 2 - 2
    whole_w = whole[2] - whole[0]
    whole_h = whole[3] - whole[1]
    fit = min(1.0, available_w / max(whole_w, 1), available_h / max(whole_h, 1))

    anchor_x = (whole[0] + whole[2]) / 2
    anchor_y = (whole[1] + whole[3]) / 2
    fitted = []
    for c, b in zip(cells, boxes):
        if not b:
            fitted.append(c)
            continue
        if fit > 0.999 and c.size == (CELL_W, CELL_H):
            fitted.append(c)
            continue
        crop = c.crop(b)
        nw = max(1, round(crop.width * fit))
        nh = max(1, round(crop.height * fit))
        crop = resize_rgba_premultiplied(crop, (nw, nh))
        cell = Image.new("RGBA", (CELL_W, CELL_H), (0, 0, 0, 0))
        x = round(CELL_W / 2 + (b[0] - anchor_x) * fit)
        y = round(CELL_H / 2 + (b[1] - anchor_y) * fit)
        cell.alpha_composite(crop, (x, y))
        fitted.append(cell)

    # 只绕轮廓中心缩放仍可能让整行落在画布一侧；再给整行动作一个公共
    # 位移，把联合边界平移回安全区。这样不会为“贴底”牺牲头身比例。
    fitted_boxes = [_loose_box(c) for c in fitted]
    fitted_whole = union_box(fitted_boxes)
    if fitted_whole is None:
        return fitted
    shift_x = 0
    shift_y = 0
    if fitted_whole[0] < margin:
        shift_x = margin - fitted_whole[0]
    elif fitted_whole[2] > CELL_W - margin:
        shift_x = CELL_W - margin - fitted_whole[2]
    if fitted_whole[1] < margin:
        shift_y = margin - fitted_whole[1]
    elif fitted_whole[3] > CELL_H - margin:
        shift_y = CELL_H - margin - fitted_whole[3]
    if shift_x == 0 and shift_y == 0:
        return fitted

    shifted = []
    for cell in fitted:
        moved = Image.new("RGBA", (CELL_W, CELL_H), (0, 0, 0, 0))
        moved.alpha_composite(cell, (shift_x, shift_y))
        shifted.append(moved)
    return shifted


def _shift_cells_inside(cells, margin=4):
    """描边完成后再整体微调，保证最终 PNG/WebP 边缘不被裁掉。"""
    boxes = [_loose_box(cell) for cell in cells]
    valid = [box for box in boxes if box]
    if not valid:
        return cells
    left = min(box[0] for box in valid)
    top = min(box[1] for box in valid)
    right = max(box[2] for box in valid)
    bottom = max(box[3] for box in valid)
    shift_x = margin - left if left < margin else CELL_W - margin - right if right > CELL_W - margin else 0
    shift_y = margin - top if top < margin else CELL_H - margin - bottom if bottom > CELL_H - margin else 0
    if shift_x == 0 and shift_y == 0:
        return cells
    shifted = []
    for cell in cells:
        moved = Image.new("RGBA", (CELL_W, CELL_H), (0, 0, 0, 0))
        moved.alpha_composite(cell, (shift_x, shift_y))
        shifted.append(moved)
    return shifted


def clean_extreme_edge_chroma(cell):
    """Remove isolated encoder-only magenta/green pixels on translucent edges."""
    arr = np.asarray(cell).copy()
    alpha = arr[:, :, 3]
    translucent_edge = (alpha > 0) & (alpha < 250)
    rgb = arr[:, :, :3].astype(np.int16)
    other = np.maximum(rgb[:, :, 0], rgb[:, :, 2])
    green_spill = translucent_edge & (rgb[:, :, 1] > other + 8)
    arr[:, :, 1] = np.where(green_spill, other + 2, rgb[:, :, 1]).clip(0, 255)
    rgb = arr[:, :, :3].astype(np.int16)
    magenta = (
        (alpha > 0)
        & (alpha < 160)
        & (rgb[:, :, 0] > 210)
        & (rgb[:, :, 2] > 210)
        & (rgb[:, :, 1] < 110)
    )
    if magenta.any():
        luma = (
            rgb[:, :, 0] * 0.299
            + rgb[:, :, 1] * 0.587
            + rgb[:, :, 2] * 0.114
        ).astype(np.uint8)
        arr[magenta, :3] = luma[magenta, None]
    return Image.fromarray(arr, "RGBA")


def soften_edge(cell, radius=0.6, alpha_radius=1.2, low=0.30, span=0.40):
    """Merge the dashed outline fringe, then feather the matte.

    Step 1 blurs premultiplied colour+alpha so the alternating cream/grey
    dots become one continuous edge colour. Step 2 blurs alpha and steepens
    it, which turns that fringe into a smooth ramp without moving the 50%
    silhouette.
    """
    arr = np.asarray(cell).astype(np.float32)
    alpha = arr[:, :, 3:4] / 255.0
    premultiplied = np.dstack([arr[:, :, :3] * alpha, arr[:, :, 3:4]])
    blurred = Image.fromarray(
        np.clip(premultiplied, 0, 255).astype(np.uint8), "RGBA"
    ).filter(ImageFilter.GaussianBlur(radius))
    data = np.asarray(blurred).astype(np.float32)
    out_alpha = np.maximum(data[:, :, 3:4] / 255.0, 1e-4)
    rgb = np.clip(data[:, :, :3] / out_alpha, 0, 255)
    merged = np.dstack([rgb, data[:, :, 3:4]])
    edge = arr[:, :, 3] < 250
    merged[~edge] = arr[~edge]

    soft = np.asarray(
        Image.fromarray(merged[:, :, 3].astype(np.uint8), "L").filter(
            ImageFilter.GaussianBlur(alpha_radius)
        )
    ).astype(np.float32) / 255.0
    merged[:, :, 3] = np.clip((soft - low) / span, 0.0, 1.0) * 255.0
    return Image.fromarray(np.clip(merged, 0, 255).astype(np.uint8), "RGBA")


def clean_screen_green(cell):
    """Keep design greens, mute screen-green specks instead of deleting them."""
    arr = np.asarray(cell).copy()
    alpha = arr[:, :, 3]
    rgb = arr[:, :, :3].astype(np.int16)
    green = rgb[:, :, 1]
    red = rgb[:, :, 0]
    blue = rgb[:, :, 2]
    mask = (
        (alpha > 24)
        & (green > 120)
        & (red < 110)
        & (blue < 110)
        & (green - red > 55)
        & (green - blue > 55)
    )
    subject = alpha > 128
    recolor = mask & subject
    if recolor.any():
        other = np.maximum(red, blue)
        arr[:, :, 1] = np.where(recolor, np.minimum(green, other + 25), green).astype(np.uint8)
    clear = mask & (~subject)
    if clear.any():
        arr[clear] = 0
    return Image.fromarray(arr, "RGBA")


def pack_character(char, frames_root, out_dir, actions, cols=16, ref_action="idle", motion=True,
                   bbox_baseline=(), side_actions=(), side_sx=1.0, side_sy=1.0,
                   dump_frames=None):
    if dump_frames is None:
        dump_frames = char != "tiaotiao"
    os.makedirs(out_dir, exist_ok=True)
    sheet_rows = []
    manifest = {"cell": {"w": CELL_W, "h": CELL_H}, "actions": {}, "order": []}

    # Normalise by silhouette AREA, not bounding-box height: bbox height is
    # easily inflated by a leftover shadow or a despill fringe, which is why
    # some frames came out noticeably smaller than the rest.
    def mass(im):
        return float((np.asarray(im.getchannel("A")) > 110).sum())

    target_mass = None
    calib = 1.0
    ref_files = load_frames(os.path.join(frames_root, ref_action)) or []
    if ref_files:
        ms, hs = [], []
        for im in key_frames(ref_files):
            b = bbox(im)
            ms.append(mass(im))
            hs.append((b[3] - b[1]) if b else 0)
        ms = [m for m in ms if m > 0]
        if ms:
            target_mass = float(np.median(ms))
            i0 = int(np.argmax(ms))
            if hs[i0]:
                target_height = CELL_H * 186.0 / 208.0
                calib = target_height / (hs[i0] * (target_mass / ms[i0]) ** 0.5)
    print("target mass", target_mass, "calib", round(calib, 4))

    for ai, action in enumerate(actions):
        files = load_frames(os.path.join(frames_root, action))
        if not files:
            print("skip", action)
            continue
        keyed = key_frames(files)
        boxes = [bbox(im) for im in keyed]

        # drop frames whose silhouette size is an outlier: those are the tail
        # frames where the generator zoomed away or froze a shadow into frame
        if boxes and action not in KEEP_ALL_FRAMES:
            hs = [b[3] - b[1] for b in boxes]
            med = float(np.median(hs))
            keep = [i for i, h in enumerate(hs) if abs(h - med) <= 0.18 * med]
            if len(keep) >= 4 and len(keep) < len(boxes):
                print(f"  {action}: drop frames {[i for i in range(len(boxes)) if i not in keep]}")
                keyed = [keyed[i] for i in keep]
                boxes = [boxes[i] for i in keep]

        # 先把每帧剪出来量好，再统一决定缩放/位移，保留跑跳的离地位移
        items = []
        action_mass = None
        if ALPHA_SOURCE:
            # 透明素材按整段中位面积定一个统一倍率：逐帧各自缩放会让
            # 呼吸/摆臂变成"忽大忽小"，而且要反复重采样。
            masses = [mass(im) for im in keyed]
            masses = [m for m in masses if m > 0]
            if masses:
                action_mass = float(np.median(masses))
        for im, b in zip(keyed, boxes):
            if not b:
                items.append(None)
                continue
            crop = im.crop(b)
            m = action_mass if action_mass else max(mass(im), 1.0)
            scale = (
                calib * (target_mass / m) ** 0.5
                if target_mass
                else (CELL_H * 186.0 / 208.0) / max(float(b[3] - b[1]), 1.0)
            )
            _sx = side_sx if action in side_actions else 1.0
            _sy = side_sy if action in side_actions else 1.0
            nw, nh = max(1, round(crop.width * scale * _sx)), max(1, round(crop.height * scale * _sy))
            items.append([crop, nw, nh, _alpha_metrics(im)])

        cells = []
        valid = [it for it in items if it is not None and it[3] is not None]
        if motion and valid:
            ref_cx = float(np.median([it[3]["cx"] for it in valid]))
            ref_foot = float(np.median([it[3]["foot"] for it in valid]))
        else:
            ref_cx = ref_foot = None

        # 位移：以"中位脚底/中位重心"为基准，保留每帧相对位移（跑跳才有离地感）
        raw = []
        for it in items:
            if it is None:
                raw.append(None)
                continue
            crop, nw, nh, mt = it
            if ref_cx is None:
                dx = dy = 0.0
            elif action in bbox_baseline:
                # 躺姿没有"脚底"：每帧轮廓下沿一律贴到基准线，躺下后不悬空
                dx = (mt["cx"] - ref_cx)
                dy = 0.0
            else:
                # 奔跑要像原地跑：每帧重心对齐到统一锚点，只保留上下起伏。
                if action in ANCHOR_X:
                    dx = -(mt["cx"] - ref_cx)
                else:
                    dx = (mt["cx"] - ref_cx)
                dy = (mt["foot"] - ref_foot) * LIFT_BOOST.get(action, 1.0)
            raw.append([crop, nw, nh, dx, dy])

        # 统一收缩系数：保证"最高的一帧 + 最大上抬"和"最宽的一帧 + 最大横移"都塞得进格子
        k = 1.0
        hs = [it[2] - it[4] for it in raw if it]          # 头顶到基线距离
        ws = [it[1] / 2.0 + abs(it[3]) for it in raw if it]
        if hs and max(hs) > CELL_H - 10:
            k = min(k, (CELL_H - 10) / max(hs))
        if ws and max(ws) > CELL_W / 2 - 4:
            k = min(k, (CELL_W / 2 - 4) / max(ws))

        for it in raw:
            if it is None:
                cells.append(Image.new("RGBA", (CELL_W, CELL_H), (0, 0, 0, 0)))
                continue
            crop, nw, nh, dx, dy = it
            nw, nh = max(1, round(nw * k)), max(1, round(nh * k))
            crop = resize_rgba_premultiplied(crop, (nw, nh))
            cell = Image.new("RGBA", (CELL_W, CELL_H), (0, 0, 0, 0))
            _kx = side_sx if action in side_actions else 1.0
            _ky = side_sy if action in side_actions else 1.0
            x = round(CELL_W / 2 + dx * k * _kx - nw / 2)
            y = round(FOOT_Y + dy * k * _ky - nh)
            x = min(max(x, 1), CELL_W - nw - 1)
            y = min(max(y, 1), CELL_H - nh - 1)
            cell.alpha_composite(crop, (x, y))
            if SAT != 1.0 or CON != 1.0:
                from PIL import ImageEnhance
                import numpy as _np
                arr = _np.asarray(cell).astype(_np.float32)
                vis = arr[..., 3] > 8
                rgb = Image.merge("RGB", cell.split()[:3])
                if vis.any():
                    # 透明像素是纯黑，会污染 Contrast 的均值 → 先用可见像素均值填底再增强，最后按 alpha 贴回
                    mean = tuple(int(v) for v in arr[..., :3][vis].mean(0))
                    base = Image.new("RGB", cell.size, mean)
                    tmp = Image.composite(rgb, base, cell.getchannel("A").point(lambda v: 255 if v > 8 else 0))
                    if SAT != 1.0:
                        tmp = ImageEnhance.Color(tmp).enhance(SAT)
                    if CON != 1.0:
                        tmp = ImageEnhance.Contrast(tmp).enhance(CON)
                    rgb = Image.composite(tmp, rgb, cell.getchannel("A").point(lambda v: 255 if v > 8 else 0))
                cell = Image.merge("RGBA", (*rgb.split(), cell.getchannel("A")))
            cells.append(cell)

        # 跳跳运行时只读取 WebP 图集；不再把 24×24 张中间帧 PNG 放进
        # 发布资源目录，避免便携包和 Git 工作区被无用帧文件撑大。
        if dump_frames:
            for i, c in enumerate(cells):
                c.save(os.path.join(out_dir, f"{action}_{i:02d}.png"))

        manifest["order"].append(action)
        duration_ms = (TIAOTIAO_DURATION_MS.get(action, 1800) if char == "tiaotiao"
                       else 2400 if action in ("idle", "sleep")
                       else 2600 if action == "burst"
                       else 2200 if action in ("spin", "fanservice", "surprised")
                       else 1600)
        manifest["actions"][action] = {
            "row": ai,
            "frames": len(cells),
            "durationMs": duration_ms,
        }
        sheet_rows.append(cells)
        print(f"{action}: {len(cells)} frames, scale {scale:.3f}")

    # 跳跳的动作来自不同生成片段，按轮廓面积归一后仍会出现“拖拽/睡觉缩一圈”。
    # 以 idle 的轮廓高度为视觉基准，对每个动作绕脚底中心整体缩放，保留帧间位移。
    if char == "tiaotiao" and "idle" in manifest["order"]:
        idle_index = manifest["order"].index("idle")
        idle_heights = [bbox(c)[3] - bbox(c)[1] for c in sheet_rows[idle_index] if bbox(c)]
        target_height = float(np.median(idle_heights)) if idle_heights else CELL_H * 186.0 / 208.0
        for index, (action, cells) in enumerate(zip(manifest["order"], sheet_rows)):
            if action == "idle":
                continue
            boxes = [bbox(c) for c in cells]
            heights = [b[3] - b[1] for b in boxes if b]
            if not heights:
                continue
            base_factor = target_height / max(float(np.median(heights)), 1.0)
            extra_x, extra_y = ACTION_VISUAL_SCALE.get(action, (1.0, 1.0))
            # 透明素材不做二次重采样：比例已经由中位面积定死，1% 内的
            # 微调只会白白糊一遍边缘。
            if ALPHA_SOURCE and abs(base_factor * extra_x - 1.0) < 0.02 \
                    and abs(base_factor * extra_y - 1.0) < 0.02:
                continue
            # 被拎起没有脚底锚点，但收腿后的脚底仍可作为缩放基线：向上放大，
            # 不改变最高点/最低点范围，避免把整只角色缩成一小团。
            anchor_y = FOOT_Y
            if action == "drag":
                anchor_y = float(max(b[3] for b in boxes if b))
            factor_x = base_factor * extra_x
            factor_y = base_factor * extra_y
            scaled_cells = []
            padding = 96
            working_size = (CELL_W + padding * 2, CELL_H + padding * 2)
            for c, b in zip(cells, boxes):
                if not b:
                    scaled_cells.append(c)
                    continue
                crop = c.crop(b)
                nw = max(1, round(crop.width * factor_x))
                nh = max(1, round(crop.height * factor_y))
                crop = resize_rgba_premultiplied(crop, (nw, nh))
                cell = Image.new("RGBA", working_size, (0, 0, 0, 0))
                x = padding + round(CELL_W / 2 + (b[0] - CELL_W / 2) * factor_x)
                y = padding + round(anchor_y + (b[1] - anchor_y) * factor_y)
                cell.alpha_composite(crop, (x, y))
                scaled_cells.append(cell)
            sheet_rows[index] = scaled_cells
            print(
                f"{action}: visual scale x={factor_x:.3f} y={factor_y:.3f} "
                f"-> {target_height:.1f}px"
            )
        for index, (action, cells) in enumerate(zip(manifest["order"], sheet_rows)):
            cells = _fit_cell_margins(cells, margin=4 if action == "jump" else 7)
            sheet_rows[index] = _shift_cells_inside(cells)

    # assemble
    if sheet_rows:
        rows = len(sheet_rows)
        sheet = Image.new("RGBA", (cols * CELL_W, rows * CELL_H), (0, 0, 0, 0))
        for r, cells in enumerate(sheet_rows):
            for c, cell in enumerate(cells[:cols]):
                if ALPHA_SOURCE:
                    sheet.alpha_composite(cell, (c * CELL_W, r * CELL_H))
                    continue
                cell = clean_extreme_edge_chroma(cell)
                cell = clean_screen_green(cell)
                sheet.alpha_composite(cell, (c * CELL_W, r * CELL_H))
        sheet.save(os.path.join(out_dir, "spritesheet.png"))
        if char == "tiaotiao" or ALPHA_SOURCE:
            # 跳跳的边缘质量以保留视频原画的抗锯齿为准；避免有损 WebP
            # 在透明边界重新引入色块和逐帧噪点。
            sheet.save(os.path.join(out_dir, "spritesheet.webp"), lossless=True, method=6, exact=True)
        else:
            sheet.save(os.path.join(out_dir, "spritesheet.webp"), quality=92, method=6)
        print("sheet", sheet.size)

    json.dump(manifest, open(os.path.join(out_dir, "pet.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("char")
    ap.add_argument("frames_root")
    ap.add_argument("out_dir")
    ap.add_argument("--actions", default="")
    ap.add_argument("--cols", type=int, default=16)
    ap.add_argument("--sat", type=float, default=1.0)
    ap.add_argument("--contrast", type=float, default=1.0)
    ap.add_argument("--no-motion", action="store_true", help="关掉位移保留（默认保留）")
    ap.add_argument("--ref", default="idle")
    ap.add_argument("--bbox-baseline", default="", help="逗号分隔的动作，用轮廓下沿当基线（躺姿用）")
    ap.add_argument("--side-actions", default="run,sidestep", help="按侧视参考生成的动作，做头身比补偿")
    ap.add_argument("--side-sx", type=float, default=1.08, help="侧向动作横向倍率（放大头宽）")
    ap.add_argument("--side-sy", type=float, default=0.97, help="侧向动作纵向倍率（压低身高）")
    ap.add_argument("--cell-w", type=int, help="输出精灵格宽度")
    ap.add_argument("--cell-h", type=int, help="输出精灵格高度")

    a = ap.parse_args()
    default_cell = (384, 416) if a.char == "tiaotiao" else (192, 208)
    CELL_W = a.cell_w or default_cell[0]
    CELL_H = a.cell_h or default_cell[1]
    FOOT_Y = CELL_H - 8.0
    SAT = a.sat          # 模块级作用域，直接赋值即可（加 global 会被判「先赋值后声明」）
    CON = a.contrast
    acts = a.actions.split(",") if a.actions else sorted(
        [d for d in os.listdir(a.frames_root) if os.path.isdir(os.path.join(a.frames_root, d))])
    side_actions = [] if a.char == "tiaotiao" else [x for x in a.side_actions.split(",") if x]
    pack_character(a.char, a.frames_root, a.out_dir, acts, cols=a.cols, ref_action=a.ref,
                   motion=not a.no_motion,
                   bbox_baseline=[x for x in a.bbox_baseline.split(",") if x],
                   side_actions=side_actions,
                   side_sx=a.side_sx, side_sy=a.side_sy)

