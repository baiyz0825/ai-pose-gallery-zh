import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
CHECKER_PATH = ROOT / "scripts" / "check_comfyui_workflow.py"
IMPORTER_PATH = ROOT / "scripts" / "import_comfyui_workflow.py"


def load_module(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


checker = load_module(CHECKER_PATH, "check_comfyui_workflow")


def valid_workflow():
    return {
        "1": {
            "class_type": "LoadImage",
            "inputs": {"image": "portrait.png"},
            "_meta": {"title": "图1：人像参考 (Portrait)"},
        },
        "2": {
            "class_type": "LoadImage",
            "inputs": {"image": "wardrobe.png"},
            "_meta": {"title": "图2：服装参考 (Wardrobe)"},
        },
        "3": {
            "class_type": "LoadImage",
            "inputs": {"image": "pose.png"},
            "_meta": {"title": "图3：姿势参考 (Pose)"},
        },
        "4": {
            "class_type": "UNETLoader",
            "inputs": {"unet_name": "model.safetensors"},
        },
        "5": {
            "class_type": "CLIPLoader",
            "inputs": {"clip_name": "text.safetensors", "type": "qwen_image"},
        },
        "6": {
            "class_type": "TextEncodeQwenImageEditPlus",
            "inputs": {"clip": ["5", 0], "prompt": ""},
            "_meta": {"title": "正向提示词 (Positive Prompt)"},
        },
        "7": {
            "class_type": "KSampler",
            "inputs": {
                "model": ["4", 0],
                "positive": ["6", 0],
                "seed": 1,
                "steps": 4,
                "cfg": 1,
                "sampler_name": "euler",
                "scheduler": "simple",
                "latent_image": ["6", 0],
            },
        },
        "8": {
            "class_type": "SaveImage",
            "inputs": {"images": ["7", 0], "filename_prefix": "result"},
        },
    }


class WorkflowCheckerTests(unittest.TestCase):
    def test_valid_qwen_shape_passes_without_network_or_side_effects(self):
        report = checker.validate_workflow(valid_workflow())
        self.assertEqual(report.status, "PASS")
        self.assertEqual(report.load_image_roles, ["portrait", "wardrobe", "pose"])
        self.assertEqual(report.model_names, ["model.safetensors", "text.safetensors"])

    def test_load_image_role_order_is_required(self):
        workflow = valid_workflow()
        workflow["1"]["_meta"]["title"] = "图1：服装参考 (Wardrobe)"
        report = checker.validate_workflow(workflow)
        self.assertEqual(report.status, "BLOCKED")
        self.assertTrue(any("portrait" in message.lower() for message in report.messages))

    def test_missing_positive_sampler_and_save_nodes_are_failures(self):
        workflow = valid_workflow()
        del workflow["6"]
        del workflow["7"]
        del workflow["8"]
        report = checker.validate_workflow(workflow)
        self.assertEqual(report.status, "FAIL")
        self.assertTrue(any("positive" in message.lower() for message in report.messages))
        self.assertTrue(any("sampler" in message.lower() for message in report.messages))
        self.assertTrue(any("saveimage" in message.lower() for message in report.messages))

    def test_missing_loader_model_name_is_blocked(self):
        workflow = valid_workflow()
        workflow["4"]["inputs"].pop("unet_name")
        report = checker.validate_workflow(workflow)
        self.assertEqual(report.status, "BLOCKED")
        self.assertTrue(any("model" in message.lower() for message in report.messages))

    def test_cli_is_read_only_and_reports_malformed_json(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "broken.json"
            path.write_text("not json", encoding="utf-8")
            result = subprocess.run(
                [sys.executable, "-I", str(CHECKER_PATH), str(path)],
                cwd=ROOT,
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(result.returncode, 1)
            self.assertIn("FAIL", result.stderr)
            self.assertEqual(list(Path(directory).iterdir()), [path])

    def test_importer_validates_then_copies_formatted_json_to_explicit_destination(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source.json"
            destination = Path(directory) / "nested" / "imported.json"
            source.write_text(json.dumps(valid_workflow()), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, "-I", str(IMPORTER_PATH), str(source), str(destination)],
                cwd=ROOT,
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("PASS", result.stdout)
            self.assertTrue(destination.exists())
            self.assertIn("\n  \"1\":", destination.read_text(encoding="utf-8"))

    def test_importer_does_not_copy_blocked_workflow(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source.json"
            destination = Path(directory) / "imported.json"
            workflow = valid_workflow()
            workflow["2"]["_meta"].pop("title")
            source.write_text(json.dumps(workflow), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, "-I", str(IMPORTER_PATH), str(source), str(destination)],
                cwd=ROOT,
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(result.returncode, 2)
            self.assertIn("BLOCKED", result.stderr)
            self.assertFalse(destination.exists())


if __name__ == "__main__":
    unittest.main()
