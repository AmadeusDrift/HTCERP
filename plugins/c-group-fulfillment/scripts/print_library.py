"""Store reviewed individual prints in the shared library."""

import hashlib
import json
import os
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile
from time import sleep

from PIL import Image, PngImagePlugin
from special_products import FULL_BLEED_UV_RULE, full_bleed_uv

RECORD = "SellerFlexPrint"
SHA256 = re.compile(r"[0-9a-f]{64}\Z")


def file_hash(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def valid_png(path, craft, *, sku="", render_rule=None):
    with Image.open(path) as raw:
        canvas = craft == "帆布画"
        if raw.format != "PNG":
            raise ValueError("归档需要 PNG")
        if not canvas and raw.size != (1000, 1000):
            raise ValueError("归档需要 1000 × 1000 PNG")
        source = raw.convert("RGBA")
        alpha = source.getchannel("A")
        minimum, maximum = alpha.getextrema()
        full_bleed = render_rule == FULL_BLEED_UV_RULE
        if full_bleed and (not full_bleed_uv(craft, sku) or minimum != 255):
            raise ValueError("方形 UV 画要求 1000 × 1000 满版 PNG，四边无透明留边")
        if maximum == 0 or (not canvas and not full_bleed and minimum != 0):
            raise ValueError("归档需要透明背景和可见印花")
        return source, raw.info.get("icc_profile"), raw.info.get(RECORD)


def artwork_hash(image, profile):
    content = hashlib.sha256()
    content.update(image.tobytes())
    if profile:
        content.update(profile)
    return content.hexdigest()


def write_with_retry(operation):
    for attempt in range(5):
        try:
            return operation()
        except PermissionError as error:
            if attempt == 4 or getattr(error, "winerror", None) not in (5, 32, 33):
                raise
            sleep(0.04 * 2 ** attempt)


def write_png(path, image, profile, metadata):
    write_with_retry(lambda: path.parent.mkdir(parents=True, exist_ok=True))
    png_info = PngImagePlugin.PngInfo()
    png_info.add_text(RECORD, json.dumps(metadata, ensure_ascii=True, separators=(",", ":")))
    with NamedTemporaryFile(dir=path.parent, prefix=".sellerflex-", suffix=".tmp", delete=False) as stream:
        staged = Path(stream.name)
        try:
            image.save(stream, format="PNG", pnginfo=png_info, icc_profile=profile, dpi=image.info.get("dpi"))
            stream.flush()
            os.fsync(stream.fileno())
            stream.close()
            write_with_retry(lambda: os.replace(staged, path))
        finally:
            stream.close()
            staged.unlink(missing_ok=True)


class PrintLibrary:
    def __init__(self, root=None):
        configured = os.environ.get("SELLER_FLEX_LIBRARY_ROOT")
        self.root = root if root is not None else Path(configured) if configured else None
        self.warned = False

    def warn(self, message):
        if not self.warned:
            print(f"印花库 {self.root}：{message}", file=sys.stderr)
            self.warned = True

    def reviewed_version(self, craft, sku, fingerprint, *, render_rule=None):
        if fingerprint is None or self.root is None or self.warned:
            return None
        try:
            if not self.root.is_dir():
                self.warn("当前不可用，按本地源图继续出单。")
                return None
            directory = self.root / craft
            versions = directory / "已验证版本" / fingerprint
            if render_rule is not None:
                versions /= render_rule
            for path in (directory / f"{sku}.png", versions / f"{sku}.png"):
                try:
                    image, profile, record = valid_png(path, craft, sku=sku, render_rule=render_rule)
                    if record is None:
                        continue
                    metadata = json.loads(record)
                    expected = {
                        "version": 1, "craft": craft, "sku": sku, "sourceSha256": fingerprint,
                        "artSha256": artwork_hash(image, profile),
                    }
                    if render_rule is not None:
                        expected["renderRule"] = render_rule
                    if metadata != expected:
                        continue
                except FileNotFoundError:
                    continue
                except (ValueError, Image.UnidentifiedImageError):
                    print(f"印花库：无法验证 {craft}/{sku}.png，按本地源图继续。", file=sys.stderr)
                    continue
                return path, image, profile
        except OSError:
            self.warn("读取失败，按本地源图继续出单。")
        return None

    def locate(self, craft, sku, fingerprint, destination, *, render_rule=None):
        version = self.reviewed_version(craft, sku, fingerprint, render_rule=render_rule)
        if version is None:
            return False
        _, image, profile = version
        try:
            image.save(destination, format="PNG", icc_profile=profile, dpi=image.info.get("dpi"))
        except OSError:
            self.warn("复用图保存失败，按本地源图继续。")
            return False
        return True

    def store(self, craft, sku, source_art, fingerprint, *, render_rule=None):
        if self.root is None:
            raise OSError("请通过 --library-root 或 SELLER_FLEX_LIBRARY_ROOT 配置印花库")
        if fingerprint is not None and (not isinstance(fingerprint, str) or not SHA256.fullmatch(fingerprint)):
            raise ValueError("原图 SHA-256 应为 64 位小写十六进制")
        image, profile, _ = valid_png(source_art, craft, sku=sku, render_rule=render_rule)
        metadata = {
            "version": 1, "craft": craft, "sku": sku, "sourceSha256": fingerprint,
            "artSha256": artwork_hash(image, profile),
        }
        if render_rule is not None:
            metadata["renderRule"] = render_rule
        directory = self.root / craft
        if fingerprint is None:
            path = directory / "未关联源图" / f"{sku}.png"
            write_png(path, image, profile, metadata)
            return path
        versions = directory / "已验证版本" / fingerprint
        if render_rule is not None:
            versions /= render_rule
        version = versions / f"{sku}.png"
        write_png(version, image, profile, metadata)
        path = directory / f"{sku}.png"
        write_png(path, image, profile, metadata)
        return path
