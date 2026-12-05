import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import importlib.util

MODULE_PATH = Path(__file__).with_name("download.py")
MODULE_SPEC = importlib.util.spec_from_file_location("download", MODULE_PATH)
download = importlib.util.module_from_spec(MODULE_SPEC)
assert MODULE_SPEC.loader is not None
MODULE_SPEC.loader.exec_module(download)


PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000d49444154789c6360000000020001e221bc330000000049454e44ae426082"
)


class Response:
    def __init__(self, body: bytes, status: int = 200):
        self.body = body
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self, _size=-1):
        return self.body


class DownloadTests(unittest.TestCase):
    def test_plan_reads_exact_manifest_url_and_integrity_fields(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "data/shisei").mkdir(parents=True)
            image = b"manifest-image"
            (root / "data/shisei/images-manifest.json").write_text(json.dumps([{
                "path": "img/costumes/shisei/C001.webp",
                "source": "https://example.test/C001.webp",
                "bytes": len(image),
                "sha256": hashlib.sha256(image).hexdigest(),
            }]))
            (root / "data/costume-gia-anime-zh.json").write_text(json.dumps([{
                "id": "gia-anime-SPR-0001",
                "缩略图": "https://example.test/thumb.webp",
                "预览图": "https://example.test/preview.webp",
                "原图": "https://example.test/full.png",
            }]))
            (root / "data/costume-anime-zh.json").write_text("[]")
            (root / "data/costume-zh.json").write_text("[]")
            plan = download.build_download_plan(root, {"costume"})
            by_url = {target.url: target for target in plan}
            self.assertEqual(by_url["https://example.test/C001.webp"].expected_bytes, len(image))
            self.assertEqual(by_url["https://example.test/C001.webp"].expected_sha256, hashlib.sha256(image).hexdigest())
            self.assertEqual(by_url["https://example.test/full.png"].path.relative_to(root).as_posix(), "img/costume/gia-anime-SPR-0001.png")

    def test_catalog_download_targets_keep_duplicate_ids_in_separate_namespaces(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "data").mkdir()
            (root / "data/costume-zh.json").write_text(json.dumps([{
                "id": "SHARED", "原图": "img/costume/SHARED.webp",
            }]))
            (root / "data/costume-gia-anime-zh.json").write_text(json.dumps([{
                "id": "SHARED", "原图": "https://ai-costume-anime-gallery.pages.dev/png/SHARED.png",
            }]))
            (root / "data/costume-anime-zh.json").write_text(json.dumps([{
                "id": "SHARED", "原图": "https://charadb-2fi.pages.dev/img/SHARED.jpg",
            }]))

            plan = download.build_download_plan(root, {"costume"})
            paths = {target.url: target.path.relative_to(root).as_posix() for target in plan}
            self.assertEqual(paths["https://ai-costume-anime-gallery.pages.dev/png/SHARED.png"], "img/costume/gia-anime-SHARED.png")
            self.assertEqual(paths["https://charadb-2fi.pages.dev/img/SHARED.jpg"], "img/costume/charadb-SHARED.jpg")

    def test_catalog_download_targets_keep_duplicate_ids_in_separate_namespaces(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'data').mkdir()
            (root / 'data/costume-zh.json').write_text(json.dumps([{'id': 'SHARED', '原图': 'img/costume/SHARED.webp'}]))
            (root / 'data/costume-gia-anime-zh.json').write_text(json.dumps([{'id': 'SHARED', '原图': 'https://ai-costume-anime-gallery.pages.dev/png/SHARED.png'}]))
            (root / 'data/costume-anime-zh.json').write_text(json.dumps([{'id': 'SHARED', '原图': 'https://charadb-2fi.pages.dev/img/SHARED.jpg'}]))
            plan = download.build_download_plan(root, {'costume'})
            paths = {target.url: target.path.relative_to(root).as_posix() for target in plan}
            self.assertEqual(paths['https://ai-costume-anime-gallery.pages.dev/png/SHARED.png'], 'img/costume/gia-anime-SHARED.png')
            self.assertEqual(paths['https://charadb-2fi.pages.dev/img/SHARED.jpg'], 'img/costume/charadb-SHARED.jpg')

    def test_fetch_retries_and_leaves_no_part_after_success(self):
        with tempfile.TemporaryDirectory() as directory:
            target = download.DownloadTarget("https://example.test/image.png", Path(directory) / "image.png")
            attempts = 0

            def opener(_request, timeout):
                nonlocal attempts
                attempts += 1
                if attempts < 3:
                    raise OSError("temporary failure")
                return Response(PNG)

            with patch.object(download.urllib.request, "urlopen", opener):
                status = download.fetch(target, retries=3, retry_delay=0)
            self.assertEqual(status[0], "ok")
            self.assertEqual(attempts, 3)
            self.assertEqual(target.path.read_bytes(), PNG)
            self.assertFalse(target.path.with_name("image.png.part").exists())

    def test_fetch_rejects_zero_bytes_and_integrity_mismatch(self):
        with tempfile.TemporaryDirectory() as directory:
            empty = download.DownloadTarget("https://example.test/empty.png", Path(directory) / "empty.png")
            with patch.object(download.urllib.request, "urlopen", lambda *_args, **_kwargs: Response(b"")):
                status = download.fetch(empty, retries=1, retry_delay=0)
            self.assertEqual(status[0], "fail")
            self.assertFalse(empty.path.exists())

            mismatch = download.DownloadTarget(
                "https://example.test/image.png",
                Path(directory) / "mismatch.png",
                expected_bytes=len(PNG),
                expected_sha256="0" * 64,
            )
            with patch.object(download.urllib.request, "urlopen", lambda *_args, **_kwargs: Response(PNG)):
                status = download.fetch(mismatch, retries=1, retry_delay=0)
            self.assertEqual(status[0], "fail")
            self.assertFalse(mismatch.path.exists())


if __name__ == "__main__":
    unittest.main()
