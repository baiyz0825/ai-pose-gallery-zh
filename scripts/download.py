#!/usr/bin/env python3
"""Download the built-in gallery images with verified, resumable fetches.

The catalog JSON files are the source of truth for URLs.  The script never
executes downloaded content and only writes image bytes after format and
manifest integrity checks pass.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterable

ROOT = Path(__file__).resolve().parent.parent
POSE_BASE = "https://ai-pose-gallery.pages.dev/"
POSE_DEPTH_BASE = "https://ai-pose-depth-gallery.pages.dev/"
COSTUME_BASE = "https://ai-costume-gallery.pages.dev/"
PORTRAIT_BASE = "https://ai-portrait-gallery.pages.dev/"
DEFAULT_WORKERS = int(os.environ.get("WORKERS", "24"))
DEFAULT_RETRIES = int(os.environ.get("RETRIES", "4"))
DEFAULT_TIMEOUT = float(os.environ.get("TIMEOUT", "60"))


@dataclass(frozen=True)
class DownloadTarget:
    url: str
    path: Path
    referer: str = ""
    expected_bytes: int | None = None
    expected_sha256: str | None = None


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def remote_target(source: str, value: str, root: Path, catalog_id: str, kind: str) -> DownloadTarget:
    if value.startswith(("http://", "https://")):
        url = value
    else:
        url = source.rstrip("/") + "/" + value.lstrip("/")
    path = local_path_for_catalog_url(url, catalog_id, kind)
    return DownloadTarget(url, root / path, source)


def local_path_for_catalog_url(url: str, catalog_id: str, kind: str) -> str:
    if "ai-costume-anime-gallery.pages.dev" in url:
        if "/thumbs/" in url:
            return f"thumbs/costume/{catalog_id}.webp"
        return f"img/costume/{catalog_id}.{'png' if url.lower().split('?', 1)[0].endswith('.png') else 'webp'}"
    if "charadb-2fi.pages.dev" in url:
        if "/thumb/" in url:
            return f"thumbs/costume/{catalog_id}.webp"
        return f"img/costume/{catalog_id}.jpg" if url.lower().split('?', 1)[0].endswith((".jpg", ".jpeg")) else f"img/costume/{catalog_id}.webp"
    if "ai-costume-gallery.pages.dev" in url:
        parsed_path = urllib.request.url2pathname(urllib.parse.urlparse(url).path).lstrip("/")
        if parsed_path.startswith("png/"):
            return f"img/costume/{Path(parsed_path).name}"
        return parsed_path
    return kind


def add_catalog_targets(plan: list[DownloadTarget], root: Path, relative: str, source: str, kind: str) -> None:
    file = root / relative
    if not file.exists():
        return
    value = read_json(file)
    if not isinstance(value, list):
        return
    for item in value:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str):
            continue
        catalog_id = item["id"]
        for field in ("缩略图", "预览图", "原图"):
            image = item.get(field)
            if not isinstance(image, str) or not image.strip():
                continue
            if source == COSTUME_BASE:
                target_path = image.replace("\\", "/").lstrip("./")
                url = image if image.startswith(("http://", "https://")) else source + image.lstrip("/")
                plan.append(DownloadTarget(url, root / target_path, source))
            else:
                plan.append(remote_target(source, image, root, catalog_id, kind))


def build_download_plan(root: Path = ROOT, datasets: set[str] | None = None) -> list[DownloadTarget]:
    root = Path(root).resolve()
    selected = {value.lower() for value in (datasets or {"all"})}
    all_data = "all" in selected
    plan: list[DownloadTarget] = []

    if all_data or "pose" in selected:
        file = root / "data/pose.json"
        if file.exists():
            for item in read_json(file):
                if not isinstance(item, dict):
                    continue
                plan.append(DownloadTarget(POSE_BASE + item["サムネ"], root / item["サムネ"], POSE_BASE))
                plan.append(DownloadTarget(POSE_BASE + item["原寸"], root / item["原寸"], POSE_BASE))

    if all_data or selected.intersection({"depth", "pose_depth"}):
        file = root / "data/pose-zh.json"
        if file.exists():
            for item in read_json(file):
                if not isinstance(item, dict):
                    continue
                thumb = item["缩略图"]
                full = item["原图"]
                plan.append(DownloadTarget(POSE_DEPTH_BASE + thumb, root / thumb.replace("thumbs/", "thumbs/depth/", 1), POSE_DEPTH_BASE))
                plan.append(DownloadTarget(POSE_DEPTH_BASE + full, root / full.replace("img/", "img/depth/", 1), POSE_DEPTH_BASE))

    if all_data or "costume" in selected:
        add_catalog_targets(plan, root, "data/costume-zh.json", COSTUME_BASE, "legacy")
        add_catalog_targets(plan, root, "data/costume-gia-anime-zh.json", "https://ai-costume-anime-gallery.pages.dev/", "gia-anime")
        add_catalog_targets(plan, root, "data/costume-anime-zh.json", "https://charadb-2fi.pages.dev/", "charadb")
        manifest = root / "data/shisei/images-manifest.json"
        if manifest.exists():
            for item in read_json(manifest):
                if not isinstance(item, dict) or not isinstance(item.get("path"), str) or not isinstance(item.get("source"), str):
                    continue
                plan.append(DownloadTarget(
                    item["source"], root / item["path"], "https://github.com/wquguru/shisei",
                    item.get("bytes") if isinstance(item.get("bytes"), int) else None,
                    item.get("sha256") if isinstance(item.get("sha256"), str) else None,
                ))

    if all_data or "portrait" in selected:
        file = root / "data/portrait.json"
        if file.exists():
            for item in read_json(file):
                if not isinstance(item, dict):
                    continue
                plan.append(DownloadTarget(PORTRAIT_BASE + item["thumb"], root / "thumbs/portrait" / f"{item['id']}.webp", PORTRAIT_BASE))
                plan.append(DownloadTarget(PORTRAIT_BASE + item["full"], root / "img/portrait" / f"{item['id']}.webp", PORTRAIT_BASE))
    return plan


def unique_targets(targets: Iterable[DownloadTarget]) -> list[DownloadTarget]:
    seen: set[tuple[str, Path]] = set()
    output: list[DownloadTarget] = []
    for target in targets:
        key = (target.url, target.path)
        if key in seen:
            continue
        seen.add(key)
        output.append(target)
    return output


def detect_image_format(body: bytes) -> str | None:
    if body.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if body.startswith(b"\xff\xd8"):
        return "jpg"
    if len(body) >= 12 and body[:4] == b"RIFF" and body[8:12] == b"WEBP":
        return "webp"
    return None


def validate_body(target: DownloadTarget, body: bytes) -> None:
    if not body:
        raise ValueError("zero-byte response")
    actual_format = detect_image_format(body)
    if actual_format is None:
        raise ValueError("response is not a supported PNG, JPEG, or WebP image")
    extension = target.path.suffix.lower().lstrip(".")
    expected_format = "jpg" if extension in {"jpg", "jpeg"} else extension
    if expected_format in {"png", "jpg", "webp"} and actual_format != expected_format:
        raise ValueError(f"image format {actual_format} does not match .{extension}")
    if target.expected_bytes is not None and len(body) != target.expected_bytes:
        raise ValueError(f"byte count {len(body)} does not match manifest {target.expected_bytes}")
    if target.expected_sha256 is not None:
        digest = hashlib.sha256(body).hexdigest()
        if digest.lower() != target.expected_sha256.lower():
            raise ValueError(f"sha256 {digest} does not match manifest {target.expected_sha256}")


def existing_is_valid(target: DownloadTarget) -> bool:
    if not target.path.is_file():
        return False
    try:
        validate_body(target, target.path.read_bytes())
        return True
    except (OSError, ValueError):
        return False


def fetch(target: DownloadTarget, retries: int = DEFAULT_RETRIES, retry_delay: float = 0.4) -> tuple[str, str, int | str, int]:
    if existing_is_valid(target):
        return "skip", str(target.path), target.path.stat().st_size, 0
    target.path.parent.mkdir(parents=True, exist_ok=True)
    part = target.path.with_name(target.path.name + ".part")
    last_error = "unknown failure"
    for attempt in range(1, max(1, retries) + 1):
        try:
            offset = part.stat().st_size if part.exists() else 0
            headers = {"User-Agent": "ai-pose-gallery-downloader/1.0"}
            if target.referer:
                headers["Referer"] = target.referer
            if offset:
                headers["Range"] = f"bytes={offset}-"
            request = urllib.request.Request(target.url, headers=headers)
            with urllib.request.urlopen(request, timeout=DEFAULT_TIMEOUT) as response:
                body = response.read()
                status = getattr(response, "status", 200)
            if offset and status == 206:
                body = part.read_bytes() + body
            validate_body(target, body)
            part.write_bytes(body)
            os.replace(part, target.path)
            return "ok", str(target.path), len(body), attempt
        except Exception as error:  # noqa: BLE001
            last_error = str(error)
            if part.exists() and "zero-byte" in last_error:
                part.unlink(missing_ok=True)
            time.sleep(retry_delay * attempt)
    part.unlink(missing_ok=True)
    return "fail", str(target.path), last_error, max(1, retries)


def run_download(root: Path, targets: list[DownloadTarget], workers: int, retries: int, report_path: Path | None, dry_run: bool) -> dict:
    targets = unique_targets(targets)
    report = {"dry_run": dry_run, "target_count": len(targets), "ok": 0, "skip": 0, "fail": 0, "bytes": 0, "failures": [], "results": []}
    if dry_run:
        report["planned"] = [{"url": target.url, "path": str(target.path.relative_to(root))} for target in targets]
    else:
        with ThreadPoolExecutor(max_workers=max(1, workers)) as executor:
            futures = {executor.submit(fetch, target, retries): target for target in targets}
            for future in as_completed(futures):
                target = futures[future]
                status, path_value, info, attempts = future.result()
                report[status] += 1
                if status in {"ok", "skip"} and isinstance(info, int):
                    report["bytes"] += info
                result = {"url": target.url, "path": str(target.path.relative_to(root)), "status": status, "info": info, "attempts": attempts}
                report["results"].append(result)
                if status == "fail":
                    report["failures"].append(result)
    if report_path:
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dataset", default=os.environ.get("DATASET", "all"))
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--report", default=os.environ.get("REPORT_PATH"))
    args = parser.parse_args()
    datasets = {value.strip().lower() for value in args.dataset.split(",") if value.strip()}
    targets = build_download_plan(ROOT, datasets)
    report_path = Path(args.report).expanduser() if args.report else ROOT / "download-report.json"
    report = run_download(ROOT, targets, DEFAULT_WORKERS, DEFAULT_RETRIES, report_path, args.dry_run)
    print(json.dumps({key: report[key] for key in ("dry_run", "target_count", "ok", "skip", "fail", "bytes")}, ensure_ascii=False))
    if report["failures"]:
        print(f"failures -> {report_path}")
    return 1 if report["fail"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
