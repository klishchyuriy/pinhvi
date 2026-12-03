#!/usr/bin/env python3
"""Стискає фото в assets/photos/: довша сторона до 1600px, розмір до ~300 КБ, без EXIF (геолокації).

Обробляє лише те, що потрібно: завеликі, важкі, з EXIF або у форматі, який браузер не покаже
(HEIC тощо). Вже стиснені фото не чіпає, тож повторний запуск нічого не змінює.
Якщо файл змінює розширення (PNG/HEIC → JPG), шлях оновлюється в data/photos.json.
"""
import io, json, sys
from pathlib import Path
from PIL import Image, ImageOps

try:
    from pillow_heif import register_heif_opener
    register_heif_opener()
except ImportError:
    pass

ROOT = Path(__file__).resolve().parent.parent
PHOTOS = ROOT / "assets" / "photos"
DATA = ROOT / "data" / "photos.json"
MAX_W, MAX_BYTES = 1600, 300 * 1024
EXTS = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".gif", ".bmp", ".tif", ".tiff"}


def encode_jpeg(img):
    """Якість 85→55; якщо й так важке — зменшуємо розмір, доки не вкладеться в MAX_BYTES."""
    while True:
        for q in (85, 80, 75, 70, 65, 60, 55):
            buf = io.BytesIO()
            img.save(buf, "JPEG", quality=q, optimize=True, progressive=True)
            data = buf.getvalue()
            if len(data) <= MAX_BYTES:
                return data
        if max(img.size) <= 480:
            return data
        img = img.resize((round(img.width * .85), round(img.height * .85)), Image.LANCZOS)


def process(path):
    size = path.stat().st_size
    with Image.open(path) as im:
        fmt = (im.format or "").upper()
        has_exif = bool(im.info.get("exif")) or bool(im.getexif())
        if fmt == "GIF" and getattr(im, "is_animated", False):
            return None  # анімацію не чіпаємо
        alpha = im.mode in ("RGBA", "LA", "PA") or (im.mode == "P" and "transparency" in im.info)
        if (max(im.size) <= MAX_W and size <= MAX_BYTES and not has_exif and fmt in ("JPEG", "PNG", "WEBP")):
            return None
        img = ImageOps.exif_transpose(im)  # фото з телефона: правильний поворот
        if max(img.size) > MAX_W:  # довша сторона до 1600px (і для вертикальних фото)
            img.thumbnail((MAX_W, MAX_W), Image.LANCZOS)
        if alpha:
            img = img.convert("RGBA")
            buf = io.BytesIO()
            img.save(buf, "PNG", optimize=True)
            data, ext = buf.getvalue(), ".png"
        else:
            data, ext = encode_jpeg(img.convert("RGB")), ".jpg"
    keep_ext = path.suffix.lower() in ((".jpg", ".jpeg") if ext == ".jpg" else (ext,))
    target = path if keep_ext else path.with_suffix(ext)
    n = 1
    while target != path and target.exists():
        target = path.with_name(f"{path.stem}-{n}{ext}")
        n += 1
    target.write_bytes(data)
    if target != path:
        path.unlink()
    print(f"{path.name}: {size // 1024} КБ → {target.name}: {len(data) // 1024} КБ")
    return target


def main():
    if not PHOTOS.is_dir():
        return 0
    renamed = {}
    for p in sorted(PHOTOS.iterdir()):
        if p.is_file() and p.suffix.lower() in EXTS:
            try:
                t = process(p)
            except Exception as e:  # один битий файл не зупиняє решту
                print(f"{p.name}: пропущено ({e})", file=sys.stderr)
                continue
            if t and t != p:
                renamed[p.name] = t.name
    if renamed and DATA.exists():
        data = json.loads(DATA.read_text(encoding="utf-8"))
        for slot in data.get("slots", []):
            for photo in slot.get("photos", []) or []:
                src = photo.get("src") or ""
                head, _, name = src.rpartition("/")
                if name in renamed:
                    photo["src"] = (head + "/" if head or src.startswith("/") else "") + renamed[name]
        DATA.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
