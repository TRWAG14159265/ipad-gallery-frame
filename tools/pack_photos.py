#!/usr/bin/env python3
"""
Gallery Frame — Windows Batch Photo Packer for iPad Air 3

Reads a folder of photos (or a Google Photos / Takeout .zip), extracts EXIF / Takeout JSON
capture dates and GPS coordinates, converts GPS into clean Traditional Chinese place names
(with local cache), resizes photos to iPad Air 3's native 2224px Retina resolution, and
packages everything into an offline-ready .zip photo pack for one-click import into the PWA.

Usage:
    python tools/pack_photos.py "C:\\path\\to\\your\\photos"
    python tools/pack_photos.py "C:\\path\\to\\google-photos-album.zip" --output kyoto-pack.zip
    python tools/pack_photos.py "C:\\path\\to\\photos" --no-geocode
"""

from __future__ import annotations

import argparse
import datetime
import io
import json
import os
import re
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

try:
    from PIL import Image, ImageOps
    HAS_PIL = True
except ImportError:
    HAS_PIL = False

if HAS_PIL:
    try:
        import pillow_heif  # type: ignore
        pillow_heif.register_heif_opener()
        HAS_HEIF = True
    except ImportError:
        HAS_HEIF = False
else:
    HAS_HEIF = False

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".heic", ".heif"}
CACHE_FILE = Path(__file__).resolve().parent / ".geocode_cache.json"


# ---------------------------------------------------------------------------
# Pure-Python JPEG EXIF fallback (works even without Pillow!)
# ---------------------------------------------------------------------------

def _read_ascii(buf: bytes, offset: int, length: int) -> str:
    chunk = buf[offset : offset + length]
    zero = chunk.find(b"\x00")
    if zero != -1:
        chunk = chunk[:zero]
    return chunk.decode("ascii", errors="ignore").strip()


def _parse_ifd(buf: bytes, tiff_start: int, ifd_offset: int, le: bool) -> Dict[int, Any]:
    endian = "<" if le else ">"
    base = tiff_start + ifd_offset
    if base + 2 > len(buf):
        return {}
    count = struct.unpack_from(endian + "H", buf, base)[0]
    entries: Dict[int, Any] = {}
    type_sizes = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8}

    for i in range(count):
        off = base + 2 + i * 12
        if off + 12 > len(buf):
            break
        tag, typ, num = struct.unpack_from(endian + "HHI", buf, off)
        val_field = off + 8
        total_bytes = type_sizes.get(typ, 1) * num
        if total_bytes <= 4:
            data_off = val_field
        else:
            rel = struct.unpack_from(endian + "I", buf, val_field)[0]
            data_off = tiff_start + rel
        if data_off < 0 or data_off + total_bytes > len(buf):
            continue

        if typ == 2:
            entries[tag] = _read_ascii(buf, data_off, num)
        elif typ == 3 and num == 1:
            entries[tag] = struct.unpack_from(endian + "H", buf, data_off)[0]
        elif typ == 4 and num == 1:
            entries[tag] = struct.unpack_from(endian + "I", buf, data_off)[0]
        elif typ == 5:
            vals = []
            for j in range(num):
                p = data_off + j * 8
                if p + 8 <= len(buf):
                    n, d = struct.unpack_from(endian + "II", buf, p)
                    vals.append(0.0 if d == 0 else n / d)
            entries[tag] = vals
        elif typ == 10:
            vals = []
            for j in range(num):
                p = data_off + j * 8
                if p + 8 <= len(buf):
                    n, d = struct.unpack_from(endian + "ii", buf, p)
                    vals.append(0.0 if d == 0 else n / d)
            entries[tag] = vals
    return entries


def _to_float(v: Any) -> Optional[float]:
    try:
        return float(v)
    except Exception:
        if isinstance(v, tuple) and len(v) == 2 and v[1] != 0:
            return float(v[0]) / float(v[1])
        return None


def _dms_to_decimal(dms: Any, ref: Any) -> Optional[float]:
    if not isinstance(dms, (list, tuple)) or len(dms) < 3:
        return None
    d0, d1, d2 = _to_float(dms[0]), _to_float(dms[1]), _to_float(dms[2])
    if d0 is None or d1 is None or d2 is None:
        return None
    val = d0 + d1 / 60.0 + d2 / 3600.0
    if isinstance(ref, bytes):
        ref = ref.decode("ascii", errors="ignore").strip()
    if isinstance(ref, str):
        ref = ref.strip().upper()
    if ref in ("S", "W"):
        val = -val
    if abs(val) < 1e-6:
        return None
    return val


def extract_pillow_exif(raw_bytes: bytes) -> Tuple[str, Optional[Tuple[float, float]]]:
    """Full-format EXIF extraction via Pillow (supports JPEG, HEIC, WebP, PNG, large EXIF blocks)."""
    if not HAS_PIL:
        return "", None
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            exif = img.getexif()
            if not exif:
                return "", None

            raw_date = exif.get(0x0132)
            try:
                exif_ifd = exif.get_ifd(0x8769)
                if exif_ifd:
                    raw_date = exif_ifd.get(0x9003) or exif_ifd.get(0x9004) or raw_date
            except Exception:
                pass
            taken_at = parse_exif_date(raw_date if isinstance(raw_date, str) else "")

            gps = None
            try:
                gps_ifd = exif.get_ifd(0x8825)
                if gps_ifd:
                    lat = _dms_to_decimal(gps_ifd.get(2), gps_ifd.get(1))
                    lon = _dms_to_decimal(gps_ifd.get(4), gps_ifd.get(3))
                    if lat is not None and lon is not None:
                        gps = (lat, lon)
            except Exception:
                pass
            return taken_at, gps
    except Exception:
        return "", None


def parse_exif_date(raw: Optional[str]) -> str:
    if not raw or not isinstance(raw, str):
        return ""
    m = re.match(r"^(\d{4})[:\-](\d{2})[:\-](\d{2})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?", raw.strip())
    if not m:
        return ""
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if not (1900 <= y <= 2100 and 1 <= mo <= 12 and 1 <= d <= 31):
        return ""
    hh = m.group(4) or "12"
    mm = m.group(5) or "00"
    ss = m.group(6) or "00"
    return f"{m.group(1)}-{m.group(2)}-{m.group(3)}T{hh}:{mm}:{ss}"


def parse_jpeg_exif_bytes(data: bytes) -> Tuple[str, Optional[Tuple[float, float]]]:
    """Returns (taken_at_iso, (lat, lon) or None)."""
    if len(data) < 12 or data[:2] != b"\xff\xd8":
        return "", None

    offset = 2
    max_scan = min(len(data), 256 * 1024)
    while offset + 4 <= max_scan:
        if data[offset] != 0xFF:
            offset += 1
            continue
        marker = data[offset + 1]
        if marker in (0xDA, 0xD9):
            break
        if marker == 0x01 or 0xD0 <= marker <= 0xD7:
            offset += 2
            continue
        seg_len = struct.unpack_from(">H", data, offset + 2)[0]
        if seg_len < 2 or offset + 2 + seg_len > len(data):
            break

        if marker == 0xE1 and data[offset + 4 : offset + 10] == b"Exif\x00\x00":
            tiff_start = offset + 10
            if tiff_start + 8 > len(data):
                break
            endian_tag = data[tiff_start : tiff_start + 2]
            if endian_tag not in (b"II", b"MM"):
                break
            le = endian_tag == b"II"
            first_ifd = struct.unpack_from("<I" if le else ">I", data, tiff_start + 4)[0]
            ifd0 = _parse_ifd(data, tiff_start, first_ifd, le)

            raw_date = ifd0.get(0x0132)
            if 0x8769 in ifd0:
                exif_ifd = _parse_ifd(data, tiff_start, ifd0[0x8769], le)
                raw_date = exif_ifd.get(0x9003) or exif_ifd.get(0x9004) or raw_date

            taken_at = parse_exif_date(raw_date)
            gps = None
            if 0x8825 in ifd0:
                gps_ifd = _parse_ifd(data, tiff_start, ifd0[0x8825], le)
                lat = _dms_to_decimal(gps_ifd.get(0x0002), gps_ifd.get(0x0001))
                lon = _dms_to_decimal(gps_ifd.get(0x0004), gps_ifd.get(0x0003))
                if lat is not None and lon is not None:
                    gps = (lat, lon)
            return taken_at, gps

        offset += 2 + seg_len

    return "", None


def parse_google_takeout_json(raw_bytes: bytes) -> Tuple[str, Optional[Tuple[float, float]]]:
    try:
        obj = json.loads(raw_bytes.decode("utf-8", errors="ignore"))
    except Exception:
        return "", None

    taken_at = ""
    ts_str = (
        (obj.get("photoTakenTime") or {}).get("timestamp")
        or (obj.get("creationTime") or {}).get("timestamp")
    )
    if ts_str:
        try:
            dt = datetime.datetime.fromtimestamp(int(ts_str))
            taken_at = dt.strftime("%Y-%m-%dT%H:%M:%S")
        except Exception:
            pass

    gps = None
    geo = obj.get("geoDataExif") or obj.get("geoData") or {}
    lat = geo.get("latitude")
    lon = geo.get("longitude")
    if isinstance(lat, (int, float)) and isinstance(lon, (int, float)):
        if abs(lat) > 1e-5 or abs(lon) > 1e-5:
            gps = (float(lat), float(lon))

    return taken_at, gps


# ---------------------------------------------------------------------------
# Reverse Geocoding (Strict zh-TW -> Local Language -> English) with disk cache
# Never outputs Simplified Chinese!
# ---------------------------------------------------------------------------

def has_simplified_chinese(text: str) -> bool:
    """Returns True if text contains any Simplified-only CJK character (GB2312 minus Big5/CP950)."""
    if not text:
        return False
    for ch in text:
        cp = ord(ch)
        if 0x4E00 <= cp <= 0x9FFF:
            try:
                ch.encode("cp950")
            except UnicodeEncodeError:
                try:
                    ch.encode("gb2312")
                    return True
                except UnicodeEncodeError:
                    pass
    return False


def pick_clean_variant(raw: Any, allow_local_shinjitai: bool = False) -> str:
    """
    Nominatim sometimes returns multiple variants like '美国;美國' or '冰岛 / 冰島'.
    Splits variants and picks the first pure Traditional Chinese / non-Simplified entry.
    """
    if not isinstance(raw, str):
        return ""
    parts = [p.strip() for p in re.split(r"\s*[;；]\s*|\s+/\s+", raw) if p.strip()]
    if not parts:
        return ""
    if allow_local_shinjitai:
        return parts[0]
    for p in parts:
        if not has_simplified_chinese(p):
            return p
    return ""


def _nominatim_reverse(lat: float, lon: float, lang: Optional[str]) -> Optional[Dict[str, Any]]:
    url = (
        "https://nominatim.openstreetmap.org/reverse"
        f"?format=jsonv2&lat={lat:.5f}&lon={lon:.5f}&zoom=14&addressdetails=1"
    )
    headers = {"User-Agent": "GalleryFramePacker/1.4 (personal-ipad-photo-frame)"}
    if lang:
        headers["Accept-Language"] = lang
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode("utf-8", errors="ignore"))


def _extract_address_parts(
    addr: Dict[str, Any], allow_local_shinjitai: bool = False
) -> Tuple[str, str, str]:
    """Returns (country_code, primary_or_country, secondary_or_city)."""
    cc = (addr.get("country_code") or "").lower()

    if cc == "tw":
        # Taiwan domestic: 縣市 · 鄉鎮區 (e.g., 花蓮 · 壽豐鄉, 台北 · 信義商圈)
        county_raw = addr.get("county") or addr.get("city") or addr.get("state") or ""
        county = pick_clean_variant(county_raw, allow_local_shinjitai)
        county = re.sub(r"^臺", "台", county)

        sub_candidates = [
            addr.get("city_district"),
            addr.get("suburb"),
            addr.get("town"),
            addr.get("borough"),
            addr.get("district"),
            addr.get("city") if addr.get("county") else None,
            addr.get("village"),
        ]
        sub = ""
        for cand in sub_candidates:
            cleaned = pick_clean_variant(cand, allow_local_shinjitai)
            if cleaned and cleaned != county:
                sub = re.sub(r"^臺", "台", cleaned)
                break

        if county and sub:
            short_county = re.sub(r"[縣市]$", "", county)
            return cc, short_county or county, sub
        return cc, county, ""

    # International: 國家 · 城市
    country = pick_clean_variant(addr.get("country") or "", allow_local_shinjitai)
    place_candidates = [
        addr.get("city"),
        addr.get("town"),
        addr.get("municipality"),
        addr.get("county"),
        addr.get("state"),
        addr.get("village"),
    ]
    place = ""
    for cand in place_candidates:
        cleaned = pick_clean_variant(cand, allow_local_shinjitai)
        if cleaned and cleaned != country:
            place = cleaned
            break

    return cc, country, place


def load_geocode_cache() -> Dict[str, str]:
    if CACHE_FILE.exists():
        try:
            return json.loads(CACHE_FILE.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def save_geocode_cache(cache: Dict[str, str]) -> None:
    try:
        CACHE_FILE.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


TAIWAN_PART_MAP: Dict[str, str] = {
    # Countries & microstates
    "意大利": "義大利",
    "澳大利亞": "澳洲",
    "新西蘭": "紐西蘭",
    "大韓民國": "韓國",
    "美利堅合眾國": "美國",
    "法蘭西共和國": "法國",
    "德意志聯邦共和國": "德國",
    "瑞士聯邦": "瑞士",
    "西班牙王國": "西班牙",
    "荷蘭王國": "荷蘭",
    "Civitas Vaticana - Città del Vaticano": "梵蒂岡",
    "Città del Vaticano": "梵蒂岡",
    "Vatican City": "梵蒂岡",
    # Major cities / regions (Taiwan phrasing & concise plaque labels)
    "Roma Capitale": "羅馬",
    "Roma": "羅馬",
    "Firenze": "佛羅倫斯",
    "Pisa": "比薩",
    "Verona": "維洛納",
    "Toscana": "托斯卡納",
    "Venezia": "威尼斯",
    "Milano": "米蘭",
    "布里斯班": "布里斯本",
    "悉尼": "雪梨",
    "Gold Coast": "黃金海岸",
    "Queensland": "昆士蘭",
    "Los Angeles County": "洛杉磯",
    "Monterey County": "蒙特瑞",
    "蒙特雷": "蒙特瑞",
    "Napa County": "納帕",
    "餘市町": "余市町",
}


def normalize_taiwan_label(label: str) -> str:
    """Polishes country/city names into natural Taiwan Traditional Chinese & concise plaque text."""
    if not label:
        return ""
    if label in TAIWAN_PART_MAP:
        return TAIWAN_PART_MAP[label]
    parts = [p.strip() for p in label.split(" · ") if p.strip()]
    normalized: List[str] = []
    for p in parts:
        mapped = TAIWAN_PART_MAP.get(p, p)
        if mapped and mapped not in normalized:
            normalized.append(mapped)
    return " · ".join(normalized)


def reverse_geocode_zh_tw(lat: float, lon: float, cache: Dict[str, str]) -> str:
    # Versioned cache key so old BigDataCloud/Simplified entries are cleanly superseded
    key = f"v2:{lat:.2f},{lon:.2f}"
    if key in cache:
        return normalize_taiwan_label(cache[key])

    try:
        # 1. Query strict Traditional Chinese (zh-TW)
        tw_data = _nominatim_reverse(lat, lon, "zh-TW") or {}
        tw_addr = tw_data.get("address") or {}
        cc, part1, part2 = _extract_address_parts(tw_addr, allow_local_shinjitai=False)
        time.sleep(1.05)  # Respect Nominatim 1 req/sec policy

        # 2. If either part is missing (no pure zh-TW or rejected Simplified Chinese),
        #    fetch Local Official Language (for JP/EU/US/etc.) or English (if CN/SG Simplified local)
        need_fallback = (cc == "tw" and not part1) or (cc != "tw" and (not part1 or not part2))
        if need_fallback:
            local_lang = "en" if cc in ("cn", "sg") else None
            allow_shinjitai = cc == "jp"
            fb_data = _nominatim_reverse(lat, lon, local_lang) or {}
            fb_addr = fb_data.get("address") or {}
            _, fb1, fb2 = _extract_address_parts(fb_addr, allow_local_shinjitai=allow_shinjitai)
            time.sleep(1.05)

            part1 = part1 or fb1
            part2 = part2 or fb2

            # Safety net: if local language still yielded nothing (e.g. unexpected Simplified), fallback to English
            if (not part1 or (cc != "tw" and not part2)) and local_lang != "en":
                en_data = _nominatim_reverse(lat, lon, "en") or {}
                en_addr = en_data.get("address") or {}
                _, en1, en2 = _extract_address_parts(en_addr, allow_local_shinjitai=False)
                time.sleep(1.05)
                part1 = part1 or en1
                part2 = part2 or en2

        if part1 and part2 and part1 != part2:
            label = f"{part1} · {part2}"
        else:
            label = part1 or part2 or ""

        label = normalize_taiwan_label(label)
        cache[key] = label
        return label
    except Exception as exc:
        print(f"       [地名查詢失敗] ({lat:.4f}, {lon:.4f}) -> {exc}")
        return ""


# ---------------------------------------------------------------------------
# Image Optimization (Pillow) or Passthrough Fallback
# ---------------------------------------------------------------------------

def process_image_bytes(
    raw_bytes: bytes, ext: str, max_size: int, quality: int
) -> Tuple[bytes, Optional[bytes], int, int]:
    """
    Returns (display_jpeg_bytes, thumb_jpeg_bytes_or_None, width, height).
    """
    if HAS_PIL:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            img = ImageOps.exif_transpose(img)
            if img.mode in ("RGBA", "LA", "P"):
                bg = Image.new("RGB", img.size, (12, 12, 14))
                rgba = img.convert("RGBA")
                bg.paste(rgba, mask=rgba.split()[-1])
                img = bg
            elif img.mode != "RGB":
                img = img.convert("RGB")

            display_img = img.copy()
            display_img.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
            w, h = display_img.size
            disp_buf = io.BytesIO()
            display_img.save(disp_buf, format="JPEG", quality=quality, optimize=True)

            thumb_img = display_img.copy()
            thumb_img.thumbnail((360, 360), Image.Resampling.LANCZOS)
            thumb_buf = io.BytesIO()
            thumb_img.save(thumb_buf, format="JPEG", quality=78, optimize=True)

            return disp_buf.getvalue(), thumb_buf.getvalue(), w, h

    # Pure-Python fallback (no Pillow): keep JPEG/PNG/WebP bytes as-is
    if ext in (".heic", ".heif"):
        raise RuntimeError("HEIC 照片需要安裝 Pillow 與 pillow-heif（請執行 pip install Pillow pillow-heif）")
    return raw_bytes, None, 0, 0


# ---------------------------------------------------------------------------
# Source Collectors (Folder or ZIP)
# ---------------------------------------------------------------------------

def collect_from_folder(folder: Path) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    for root, _, files in os.walk(folder):
        for fname in sorted(files):
            path = Path(root) / fname
            ext = path.suffix.lower()
            if ext not in IMAGE_EXTS:
                continue

            # Look for Google Takeout JSON sidecar
            json_candidates = [
                Path(str(path) + ".json"),
                Path(str(path) + ".supplemental-metadata.json"),
            ]
            sidecar_path = next((p for p in json_candidates if p.exists()), None)

            items.append({
                "name": fname,
                "ext": ext,
                "read_image": lambda p=path: p.read_bytes(),
                "read_json": (lambda sp=sidecar_path: sp.read_bytes()) if sidecar_path else None,
                "mtime": path.stat().st_mtime,
            })
    return items


def collect_from_zip(zip_path: Path) -> Tuple[zipfile.ZipFile, List[Dict[str, Any]]]:
    zf = zipfile.ZipFile(zip_path, "r")
    names_set = set(zf.namelist())
    items: List[Dict[str, Any]] = []

    for info in zf.infolist():
        if info.is_dir() or info.filename.startswith("__MACOSX/"):
            continue
        ext = Path(info.filename).suffix.lower()
        if ext not in IMAGE_EXTS:
            continue

        json_name = None
        for cand in (f"{info.filename}.json", f"{info.filename}.supplemental-metadata.json"):
            if cand in names_set:
                json_name = cand
                break

        mtime = 0.0
        try:
            mtime = datetime.datetime(*info.date_time).timestamp()
        except Exception:
            pass

        items.append({
            "name": Path(info.filename).name,
            "ext": ext,
            "read_image": lambda n=info.filename, z=zf: z.read(n),
            "read_json": (lambda jn=json_name, z=zf: z.read(jn)) if json_name else None,
            "mtime": mtime,
        })
    return zf, items


# ---------------------------------------------------------------------------
# Main Pack Routine
# ---------------------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser(
        description="將照片資料夾或 Google 相簿 ZIP 打包成 iPad 美術館數位相框離線相片包 (.zip)"
    )
    parser.add_argument("source", nargs="?", help="照片資料夾路徑，或 Google 相簿下載的 .zip 路徑（留空會進入互動選擇）")
    parser.add_argument("-o", "--output", help="輸出的 .zip 檔案路徑（預設自動命名於目前目錄）")
    parser.add_argument("--max-size", type=int, default=2224, help="長邊最大像素（預設 2224，符合 iPad Air 3 原生解析度）")
    parser.add_argument("--quality", type=int, default=88, help="JPEG 畫質 1-95（預設 88）")
    parser.add_argument("--no-geocode", action="store_true", help="跳過網路查詢中文地點（純離線打包）")
    parser.add_argument("--default-location", default="", help="若照片無 GPS 時套用的預設地點名稱（例如：日本 · 京都）")
    args = parser.parse_args()

    source_str = args.source
    if not source_str:
        print("============================================================")
        print("  Gallery Frame — Windows 相片批次打包工具 (for iPad Air 3)")
        print("============================================================")
        print("使用方式 1：直接把「照片資料夾」或「Google 相簿 .zip」拖曳到 pack_photos.bat 圖示上")
        print("使用方式 2：把資料夾或 .zip 路徑貼在下方按 Enter（或直接按 Enter 跳出視窗選資料夾）")
        print()
        try:
            raw_in = input("請貼上路徑（直接按 Enter 開啟資料夾選擇視窗）：").strip().strip('"').strip("'")
        except EOFError:
            raw_in = ""
        if raw_in:
            source_str = raw_in
        else:
            try:
                import tkinter as tk
                from tkinter import filedialog
                root_tk = tk.Tk()
                root_tk.withdraw()
                root_tk.attributes("-topmost", True)
                picked = filedialog.askdirectory(title="請選擇要打包的照片資料夾")
                root_tk.destroy()
                source_str = picked
            except Exception:
                source_str = ""

    if not source_str:
        print("未選擇任何資料夾或檔案，已取消。")
        return 0

    src = Path(source_str).expanduser().resolve()
    if not src.exists():
        print(f"[錯誤] 找不到來源路徑：{src}", file=sys.stderr)
        return 1

    if not HAS_PIL:
        print("[提示] 尚未安裝 Pillow，將略過自動縮圖（原檔直出）；若要自動最佳化解析度與轉 HEIC/PNG，請先執行：")
        print("       pip install -r tools/requirements.txt\n")

    zf_in: Optional[zipfile.ZipFile] = None
    if src.is_dir():
        items = collect_from_folder(src)
    elif src.is_file() and src.suffix.lower() == ".zip":
        zf_in, items = collect_from_zip(src)
    else:
        print("[錯誤] 來源必須是照片資料夾或 .zip 檔案。", file=sys.stderr)
        return 1

    if not items:
        print("[錯誤] 在來源中找不到任何支援的照片檔案。", file=sys.stderr)
        if zf_in:
            zf_in.close()
        return 1

    today_tag = datetime.datetime.now().strftime("%Y%m%d")
    default_out = src.parent / f"gallery-pack-{src.stem}-{today_tag}.zip"
    out_path = Path(args.output).expanduser().resolve() if args.output else default_out
    out_path.parent.mkdir(parents=True, exist_ok=True)

    geo_cache = load_geocode_cache()
    manifest_photos: List[Dict[str, Any]] = []
    skipped = 0
    gps_found_count = 0

    print(f"找到 {len(items)} 張照片，開始處理並打包至：{out_path.name}")
    print("-" * 60)

    # Use ZIP_STORED so iPad Air 3 extracts photos instantaneously with zero CPU decompression overhead
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_STORED) as zout:
        for idx, item in enumerate(items, start=1):
            fname = item["name"]
            ext = item["ext"]
            try:
                raw_bytes = item["read_image"]()
                pil_date, pil_gps = extract_pillow_exif(raw_bytes)
                raw_exif_date, raw_exif_gps = parse_jpeg_exif_bytes(raw_bytes)
                exif_date = pil_date or raw_exif_date
                exif_gps = pil_gps or raw_exif_gps

                json_date, json_gps = "", None
                if item["read_json"]:
                    json_date, json_gps = parse_google_takeout_json(item["read_json"]())

                taken_at = exif_date or json_date
                if not taken_at and item["mtime"] > 0:
                    taken_at = datetime.datetime.fromtimestamp(item["mtime"]).strftime("%Y-%m-%dT%H:%M:%S")

                gps = exif_gps or json_gps
                if gps:
                    gps_found_count += 1
                location = ""
                if gps and not args.no_geocode:
                    location = reverse_geocode_zh_tw(gps[0], gps[1], geo_cache)
                if not location and args.default_location:
                    location = args.default_location

                disp_bytes, thumb_bytes, width, height = process_image_bytes(
                    raw_bytes, ext, args.max_size, args.quality
                )

                out_ext = ".jpg" if HAS_PIL else ext
                photo_rel = f"photos/{idx:04d}{out_ext}"
                zout.writestr(photo_rel, disp_bytes)

                thumb_rel = ""
                if thumb_bytes is not None:
                    thumb_rel = f"thumbs/{idx:04d}.jpg"
                    zout.writestr(thumb_rel, thumb_bytes)

                manifest_photos.append({
                    "file": photo_rel,
                    "thumb": thumb_rel,
                    "originalName": fname,
                    "width": width,
                    "height": height,
                    "takenAt": taken_at,
                    "location": location,
                })

                date_disp = taken_at[:10] if taken_at else "無日期"
                if location:
                    loc_disp = location
                elif gps:
                    loc_disp = f"有GPS但查無地名 ({gps[0]:.3f},{gps[1]:.3f})"
                else:
                    loc_disp = "檔案內無 GPS 座標"
                print(f"[{idx:03d}/{len(items):03d}] {fname}  ->  {date_disp} | {loc_disp}")
            except Exception as exc:
                skipped += 1
                print(f"[{idx:03d}/{len(items):03d}] 略過 {fname}（{exc}）")

        manifest = {
            "version": 1,
            "generator": "GalleryFramePacker",
            "generatedAt": datetime.datetime.now().isoformat(timespec="seconds"),
            "count": len(manifest_photos),
            "photos": manifest_photos,
        }
        zout.writestr(
            "manifest.json",
            json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"),
        )

    if zf_in:
        zf_in.close()
    save_geocode_cache(geo_cache)

    size_mb = out_path.stat().st_size / (1024 * 1024)
    print("-" * 60)
    print(f"打包完成！成功 {len(manifest_photos)} 張（其中 {gps_found_count} 張含 GPS 座標），略過 {skipped} 張。")
    if gps_found_count == 0 and manifest_photos:
        print("[提示] 這批檔案的 EXIF 裡都沒有 GPS 座標。")
        print("       常見原因：Google 相簿的「推估地點」或未開「分享地點」的共用相簿下載時不會寫入 EXIF。")
        print("       解法：若整包屬於同趟旅行可加上 --default-location \"地點\"，或改用 Google Takeout（含 .json）匯出。")
    print(f"輸出檔案：{out_path}（{size_mb:.1f} MB）")
    print("請將這個 .zip 檔傳到 iPad「檔案」App，再打開相框的「匯入相片包 (.zip)」即可一鍵離線匯入！")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
