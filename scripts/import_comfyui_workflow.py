#!/usr/bin/env python3
"""Validate and atomically copy a ComfyUI API workflow.

The source and destination are always explicit. This wrapper only reads local
JSON and writes the validated, formatted JSON destination; it never contacts
ComfyUI or installs, downloads, starts, uploads, or submits anything.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys
import tempfile
from pathlib import Path
from types import ModuleType
from typing import Any


CHECKER_PATH = Path(__file__).with_name("check_comfyui_workflow.py")


def _load_checker() -> ModuleType:
    spec = importlib.util.spec_from_file_location("check_comfyui_workflow", CHECKER_PATH)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load checker: {CHECKER_PATH}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _read_json(source: Path) -> Any:
    with source.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def _same_path(source: Path, destination: Path) -> bool:
    if source.absolute() == destination.absolute():
        return True
    if destination.exists():
        try:
            return os.path.samefile(source, destination)
        except FileNotFoundError:
            return False
    return False


def _write_formatted(workflow: Any, destination: Path) -> None:
    temporary_name: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            "w",
            encoding="utf-8",
            dir=destination.parent,
            prefix=f".{destination.name}.",
            suffix=".tmp",
            delete=False,
        ) as handle:
            temporary_name = handle.name
            json.dump(workflow, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary_name, destination)
        temporary_name = None
    finally:
        if temporary_name is not None:
            try:
                os.unlink(temporary_name)
            except FileNotFoundError:
                pass


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="local source API JSON")
    parser.add_argument("destination", type=Path, help="explicit destination API JSON")
    parser.add_argument("--required-model", action="append", default=[])
    parser.add_argument("--required-unet-name", default="")
    parser.add_argument("--required-clip-name", default="")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    source = args.source
    destination = args.destination
    if not source.is_file():
        print(f"FAIL: source is not a readable file: {source}", file=sys.stderr)
        return 1
    try:
        destination.parent.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        print(f"FAIL: cannot prepare destination parent {destination.parent}: {error}", file=sys.stderr)
        return 1
    if _same_path(source, destination):
        print("FAIL: source and destination must be different paths", file=sys.stderr)
        return 1

    try:
        workflow = _read_json(source)
    except (OSError, json.JSONDecodeError) as error:
        print(f"FAIL: cannot read source JSON {source}: {error}", file=sys.stderr)
        return 1

    checker = _load_checker()
    report = checker.validate_workflow(
        workflow,
        required_models=args.required_model,
        required_unet_name=args.required_unet_name,
        required_clip_name=args.required_clip_name,
    )
    if report.status != "PASS":
        print(f"{report.status}: {source}", file=sys.stderr)
        for message in report.messages:
            print(f"- {message}", file=sys.stderr)
        return {"FAIL": 1, "BLOCKED": 2}[report.status]

    try:
        _write_formatted(workflow, destination)
    except OSError as error:
        print(f"FAIL: cannot write destination {destination}: {error}", file=sys.stderr)
        return 1
    print(f"PASS: copied validated workflow to {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
