#!/usr/bin/env python3
"""Read-only static checks for a ComfyUI API-format workflow.

The checker only parses the supplied JSON file. It never contacts ComfyUI,
starts a process, installs a node, downloads a model, or uploads an image.
Exit status is 0 for PASS, 1 for FAIL, and 2 for BLOCKED metadata gaps.
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


EXPECTED_IMAGE_ROLES = ("portrait", "wardrobe", "pose")
TEXT_NODE_TYPES = {
    "CLIPTextEncode",
    "CLIPTextEncodeSDXL",
    "CLIPTextEncodeSDXLRefiner",
    "CLIPTextEncodeFlux",
    "TextEncodeQwenImageEdit",
    "TextEncodeQwenImageEditPlus",
}
SAMPLER_NODE_TYPES = {"KSampler", "KSamplerAdvanced"}
MODEL_INPUTS = {
    "UNETLoader": "unet_name",
    "UnetLoaderGGUF": "unet_name",
    "UnetLoaderGGUFAdvanced": "unet_name",
    "CheckpointLoaderSimple": "ckpt_name",
    "CheckpointLoader": "ckpt_name",
    "CLIPLoader": "clip_name",
    "CLIPLoaderGGUF": "clip_name",
    "VAELoader": "vae_name",
    "LoraLoader": "lora_name",
    "LoraLoaderModelOnly": "lora_name",
}


@dataclass
class WorkflowReport:
    status: str = "PASS"
    messages: list[str] = field(default_factory=list)
    load_image_roles: list[str] = field(default_factory=list)
    model_names: list[str] = field(default_factory=list)
    _failures: list[str] = field(default_factory=list, repr=False)
    _blocked: list[str] = field(default_factory=list, repr=False)

    def fail(self, message: str) -> None:
        self._failures.append(message)
        self.messages.append(message)

    def block(self, message: str) -> None:
        self._blocked.append(message)
        self.messages.append(message)

    def finish(self) -> "WorkflowReport":
        if self._failures:
            self.status = "FAIL"
        elif self._blocked:
            self.status = "BLOCKED"
        else:
            self.status = "PASS"
        return self


def _text(value: Any) -> str:
    return value if isinstance(value, str) else ""


def _metadata(node: dict[str, Any]) -> str:
    meta = node.get("_meta")
    if not isinstance(meta, dict):
        return ""
    studio = meta.get("studio")
    parts = [meta.get("title"), meta.get("role")]
    if isinstance(studio, dict):
        parts.extend([studio.get("title"), studio.get("role"), studio.get("imageRole")])
    return " ".join(part for part in parts if isinstance(part, str)).strip().lower()


def _image_role(node: dict[str, Any]) -> str | None:
    metadata = _metadata(node)
    if any(word in metadata for word in ("portrait", "人像")):
        return "portrait"
    if any(word in metadata for word in ("wardrobe", "costume", "clothing", "服装", "衣服")):
        return "wardrobe"
    if any(word in metadata for word in ("pose", "姿势", "动作")):
        return "pose"
    return None


def _text_role(node: dict[str, Any]) -> str | None:
    metadata = _metadata(node)
    if any(word in metadata for word in ("negative", "反向", "负向")):
        return "negative"
    if any(word in metadata for word in ("positive", "正向", "正面")):
        return "positive"
    return None


def _references(value: Any) -> list[str]:
    if isinstance(value, list) and value and isinstance(value[0], str):
        return [value[0]]
    return []


def _reachable_text_nodes(nodes: dict[str, dict[str, Any]], start: Any) -> set[str]:
    """Follow API links backwards so wrappers such as ReferenceLatent count."""
    pending = _references(start)
    seen: set[str] = set()
    text_nodes: set[str] = set()
    while pending:
        node_id = pending.pop()
        if node_id in seen:
            continue
        seen.add(node_id)
        node = nodes.get(node_id)
        if not isinstance(node, dict):
            continue
        class_type = _text(node.get("class_type"))
        if class_type in TEXT_NODE_TYPES or "TextEncode" in class_type:
            text_nodes.add(node_id)
        inputs = node.get("inputs")
        if isinstance(inputs, dict):
            for input_value in inputs.values():
                pending.extend(_references(input_value))
    return text_nodes


def validate_workflow(
    workflow: Any,
    *,
    required_models: list[str] | tuple[str, ...] = (),
    required_unet_name: str = "",
    required_clip_name: str = "",
) -> WorkflowReport:
    """Validate a parsed ComfyUI API workflow without performing I/O."""
    report = WorkflowReport()
    if not isinstance(workflow, dict) or not workflow:
        report.fail("workflow must be a non-empty API JSON object")
        return report.finish()

    nodes: dict[str, dict[str, Any]] = {}
    for node_id, node in workflow.items():
        if not isinstance(node_id, str) or not isinstance(node, dict):
            report.fail(f"node {node_id!r} must be an object")
            continue
        class_type = node.get("class_type")
        inputs = node.get("inputs")
        if not isinstance(class_type, str) or not class_type.strip():
            report.fail(f"node {node_id} is missing class_type")
        if not isinstance(inputs, dict):
            report.fail(f"node {node_id} ({class_type or 'unknown'}) is missing inputs")
        nodes[node_id] = node

    load_nodes = [node for node in nodes.values() if node.get("class_type") == "LoadImage"]
    if len(load_nodes) < 3:
        report.fail(f"workflow needs at least three LoadImage nodes; found {len(load_nodes)}")
    else:
        roles: list[str] = []
        for position, node in enumerate(load_nodes[:3]):
            inputs = node.get("inputs", {})
            if not isinstance(inputs.get("image"), str) or not inputs["image"].strip():
                report.fail(f"LoadImage {position + 1} is missing inputs.image")
            role = _image_role(node)
            if role is None:
                report.block(
                    f"LoadImage {position + 1} is missing required role metadata; "
                    "label it portrait, wardrobe, or pose"
                )
                roles.append("unknown")
            else:
                roles.append(role)
        report.load_image_roles = roles
        if roles != list(EXPECTED_IMAGE_ROLES):
            report.block(
                "first three LoadImage nodes must be ordered portrait, wardrobe, pose; "
                f"found {', '.join(roles)}"
            )

    text_nodes = [
        (node_id, node)
        for node_id, node in nodes.items()
        if _text(node.get("class_type")) in TEXT_NODE_TYPES
        or "TextEncode" in _text(node.get("class_type"))
    ]
    positive_text_ids: set[str] = set()
    for node_id, node in text_nodes:
        if _text_role(node) == "positive":
            positive_text_ids.add(node_id)
        inputs = node.get("inputs", {})
        if "prompt" not in inputs:
            report.fail(f"text node {node_id} is missing inputs.prompt")

    for node in nodes.values():
        if node.get("class_type") in SAMPLER_NODE_TYPES:
            sampler_inputs = node.get("inputs", {})
            if isinstance(sampler_inputs, dict):
                positive_text_ids.update(_reachable_text_nodes(nodes, sampler_inputs.get("positive")))

    if not positive_text_ids:
        if len(text_nodes) == 1 and _text_role(text_nodes[0][1]) != "negative":
            positive_text_ids.add(text_nodes[0][0])
        else:
            report.fail("workflow is missing a positive text node")
    elif not any(node_id in positive_text_ids for node_id, _ in text_nodes):
        report.fail("workflow positive conditioning does not reach a text node")

    sampler_nodes = [node for node in nodes.values() if node.get("class_type") in SAMPLER_NODE_TYPES]
    if not sampler_nodes:
        report.fail("workflow is missing a KSampler or KSamplerAdvanced node")
    else:
        for node in sampler_nodes:
            inputs = node.get("inputs", {})
            if not isinstance(inputs.get("sampler_name"), str) or not inputs["sampler_name"].strip():
                report.fail(f"{node.get('class_type')} is missing inputs.sampler_name")
            if not isinstance(inputs.get("positive"), list):
                report.fail(f"{node.get('class_type')} is missing positive conditioning")

    save_nodes = [node for node in nodes.values() if node.get("class_type") == "SaveImage"]
    if not save_nodes:
        report.fail("workflow is missing a SaveImage node")
    else:
        for node in save_nodes:
            if not isinstance(node.get("inputs", {}).get("images"), list):
                report.fail("SaveImage is missing inputs.images")

    loader_count = 0
    for node_id, node in nodes.items():
        class_type = node.get("class_type")
        if class_type not in MODEL_INPUTS:
            continue
        loader_count += 1
        input_name = MODEL_INPUTS[class_type]
        model_name = node.get("inputs", {}).get(input_name)
        if not isinstance(model_name, str) or not model_name.strip():
            report.block(f"model loader {node_id} ({class_type}) is missing {input_name}")
            continue
        report.model_names.append(model_name)
        if class_type in {"UNETLoader", "UnetLoaderGGUF", "UnetLoaderGGUFAdvanced"} and required_unet_name:
            if model_name != required_unet_name:
                report.block(
                    f"{class_type} model is {model_name!r}; expected {required_unet_name!r}"
                )
        if class_type in {"CLIPLoader", "CLIPLoaderGGUF"} and required_clip_name:
            if model_name != required_clip_name:
                report.block(
                    f"{class_type} model is {model_name!r}; expected {required_clip_name!r}"
                )

    if loader_count == 0:
        report.block("workflow has no recognized model loader with a model name")
    for required_model in required_models:
        if required_model not in report.model_names:
            report.block(f"required model name is absent from workflow: {required_model}")

    return report.finish()


def _load_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workflow", type=Path, help="ComfyUI API JSON file to inspect")
    parser.add_argument(
        "--required-model",
        action="append",
        default=[],
        help="model filename that must occur in the workflow; repeatable",
    )
    parser.add_argument("--required-unet-name", default="", help="exact UNET model filename")
    parser.add_argument("--required-clip-name", default="", help="exact CLIP model filename")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        workflow = _load_json(args.workflow)
    except (OSError, json.JSONDecodeError) as error:
        print(f"FAIL: cannot read workflow JSON {args.workflow}: {error}", file=sys.stderr)
        return 1
    report = validate_workflow(
        workflow,
        required_models=args.required_model,
        required_unet_name=args.required_unet_name,
        required_clip_name=args.required_clip_name,
    )
    stream = sys.stdout if report.status == "PASS" else sys.stderr
    print(f"{report.status}: {args.workflow}", file=stream)
    for message in report.messages:
        print(f"- {message}", file=stream)
    return {"PASS": 0, "FAIL": 1, "BLOCKED": 2}[report.status]


if __name__ == "__main__":
    raise SystemExit(main())
