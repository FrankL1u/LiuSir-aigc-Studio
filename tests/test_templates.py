"""Validate reusable examples without running shell commands from Markdown."""
import json
from pathlib import Path
import re
import shlex
import unittest

ROOT = Path(__file__).resolve().parents[1]


class TemplateTest(unittest.TestCase):
    def test_project_commands_use_parameters(self):
        doc = (ROOT / "references/项目文件规则.md").read_text(encoding="utf-8")
        commands = set()
        for line in doc.splitlines():
            if not line.startswith("python3 scripts/project.py "):
                continue
            with self.subTest(command=line):
                _, _, command, *args = shlex.split(line)
                commands.add(command)
                self.assertTrue(args)
                for arg in args:
                    if arg.startswith("--"):
                        continue
                    self.assertRegex(arg, r"^<[^<>]+>")
                    self.assertIn(f'"{arg}"', line)
                self.assertEqual(len(args), len(shlex.split(re.sub(r"<[^<>]+>", "值 含空格", line))) - 3)
        self.assertTrue({"init", "intake", "status", "configure", "save-text", "register", "impact", "check"} <= commands)

    def test_asset_and_plan_templates(self):
        doc = (ROOT / "references/资产与逐镜制作.md").read_text(encoding="utf-8")
        blocks = [json.loads(body) for body in re.findall(r"~~~json\n(.*?)\n~~~", doc, re.S)]
        self.assertTrue(blocks)
        for block in blocks:
            if "asset_id" in block:
                for field in ("asset_id", "name", "asset_type", "version"):
                    self.assertRegex(block[field], r"^<[^<>]+>$")
            if "boards" in block:
                shots = {shot["shot"] for shot in block["shots"]}
                for page in block["boards"]:
                    self.assertEqual(page["columns"] * page["rows"], len(page["cells"]))
                    self.assertTrue(set(page["cells"]) - {None} <= shots)
                    self.assertRegex(page["path"], r"^<[^<>]+>$")
