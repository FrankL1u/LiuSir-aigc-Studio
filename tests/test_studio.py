"""Offline end-to-end checks using temporary single-film and series projects."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "skills/liusir-workbench/scripts"))
import dashboard_server as dashboard

BOARD = """## 第一段 起点
| 时间 | 景别/机位 | 摄影机 | 画面与动作 | 台词/声音 |
|---|---|---|---|---|
| 镜01<br />0–1.5秒 | 近景 | 固定 | 开门 | 环境声 |
| 第02镜 · 1.5–3秒 | 远景 | 拉 | 走远 | 音乐 |
"""
CONTRACT = "设定集/声音/S01_动机/资产设定.json"
SOURCE = "设定集/声音/S01_动机/动机.wav"
RAW = "输入/音效/录音.wav"


class StudioTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve() / "作品"

    def run_cli(self, command, *args, ok=True):
        proc = subprocess.run([sys.executable, "-B", str(ROOT / "scripts/project.py"), command,
                               str(self.root), *args], capture_output=True, text=True)
        self.assertEqual(proc.returncode, 0 if ok else 1, proc.stderr or proc.stdout[:300])
        self.assertNotIn("Traceback", proc.stderr)
        return json.loads(proc.stdout) if proc.stdout else proc.stderr

    def save(self, path, body, ok=True, base=None):
        candidate = self.root.parent / "candidate"
        candidate.write_text(body if isinstance(body, str) else json.dumps(body), encoding="utf-8")
        options = ["--base", base] if base else []
        return self.run_cli("save-text", path, "--from", candidate, *options, ok=ok)

    def create(self, path):
        f = self.root / path
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"test")

    def episode(self, ep="EP001"):
        store = dashboard.ProjectStore(self.root, dashboard.load_project_tool(dashboard.SKILL_ROOT))
        try:
            return store.episode(store.discover()[0][0]["id"], ep)
        finally:
            store.close()

    def test_portable_dashboard(self):
        self.run_cli("init", "--count", "2")
        entry = [sys.executable, "-B", dashboard.__file__, "--workspace", self.root / "影片/EP002"]
        app = self.root / ".liusir-dashboard/app"

        def run(command, option, code=0):
            proc = subprocess.run([*command, option], cwd=self.tmp.name, capture_output=True,
                                  text=True, timeout=30)
            self.assertEqual(proc.returncode, code, proc.stderr)
            return proc.stdout

        self.assertFalse(json.loads(run(entry, "--status", 1))["running"])
        self.assertFalse(app.exists())
        try:
            run(entry, "--detach")
            server = app / "scripts/dashboard_server.py"
            modified = server.stat().st_mtime_ns
            self.assertTrue((app / "libtv/canvas_cli.py").is_file())
            self.assertTrue((app / "LICENSE").is_file())
            session = json.loads(run(entry, "--status"))
            self.assertEqual(Path(session["workspace"]), self.root)
            self.assertIn(session["url"], run(entry, "--detach"))
            self.assertEqual(server.stat().st_mtime_ns, modified)
        finally:
            run(entry, "--stop")

        moved = self.root.rename(self.root.parent / "搬迁后的作品")
        standalone = [sys.executable, "-B", moved / ".liusir-dashboard/app"]
        try:
            run(standalone, "--detach")
            session = json.loads(run(standalone, "--status"))
            self.assertEqual(Path(session["workspace"]), moved)
            base, token = session["url"].split("#")
            with urlopen(base + "app.js", timeout=5) as response:
                self.assertEqual(response.status, 200)
            request = Request(base + "api/projects", headers={"X-Short-Drama-Token": token})
            with urlopen(request, timeout=5) as response:
                self.assertEqual(len(json.load(response)["projects"]), 1)
        finally:
            run(standalone, "--stop")

    def test_preserve_project_dashboard_changes(self):
        self.run_cli("init", "--count", "1")
        installer = dashboard.load_views("project_app")
        server = installer.prepare(dashboard.SKILL_ROOT, self.root)
        server.write_text("# 本地自定义版本")
        self.assertIsNone(installer.prepare(dashboard.SKILL_ROOT, self.root))
        self.assertEqual(server.read_text(), "# 本地自定义版本")

    def test_board(self):
        self.run_cli("init", "--count", "1", "--type", "科普动画")
        for bad in [BOARD.replace("第一段", "开头"), BOARD.replace("第02镜", "镜1"),
                    BOARD.replace("1.5–3", "1.5–1.5"), BOARD.replace("镜01", "标题")]:
            self.save("影片/分镜.md", bad, ok=False)
            self.assertFalse((self.root / "影片/分镜.md").exists())
        self.save("影片/分镜.md", BOARD)
        self.assertIn("影片/分镜.md", self.run_cli("check", ok=False)["problems"])
        self.run_cli("register", "影片/分镜.md")
        shots = self.episode()["board"]["shots"]
        self.assertEqual([(s["sceneKey"],s["n"],s["sec"]) for s in shots],
                         [("SC01","01",1.5),("SC01","02",1.5)])
        self.run_cli("check")

    def test_plan_and_audio(self):
        self.run_cli("init", "--count", "2")
        board = "影片/EP002/分镜.md"
        plan = "影片/EP002/制作计划.json"
        page = "影片/EP002/制作成果/故事板/SC01/第01页_v01.png"
        self.save(board, BOARD.replace("第一段", "SC01"))
        self.create(SOURCE)
        self.create(page)
        asset = dict(name="动机", asset_id="S01", status="confirmed", version="v01", asset_type="audio",
                     files=[SOURCE], reference_images=[], quality_check="passed", source={"type": "manual"})
        self.save(CONTRACT, asset)
        row = dict(asset_id="S01", version="v01", contract=CONTRACT, files=[SOURCE])
        self.save("设定集/资产登记.json", {"assets":[dict(row,version="v02")]}, ok=False)
        self.save("设定集/资产登记.json", {"assets":[row]})
        item = dict(shot="镜02", methods=["实拍","合成"], assets=[CONTRACT])
        grid = dict(path=page, columns=2, rows=1, cells=["01","02"])
        self.save(plan, {"shots":[dict(item,shot="03")]}, ok=False)
        self.save(plan, {"boards":[dict(grid,cells=["01"])]}, ok=False)
        self.save(plan, {"boards":[dict(grid,path=page.replace("EP002","EP001"))]}, ok=False)
        self.save(plan, {"shots":[item],"boards":[grid]})
        self.run_cli("register", board, page, CONTRACT, plan, "设定集/资产登记.json")
        self.assertIn(SOURCE, self.run_cli("check", ok=False)["problems"])
        self.run_cli("register", SOURCE)
        self.run_cli("check")
        episode = self.episode("EP002")
        self.assertTrue(episode["settings"]["items"][0]["adopted"])
        link = episode["board"]["shots"][1]["production"]
        self.assertEqual(link["panel"]["index"], 1)
        self.assertEqual(link["assets"], [CONTRACT])
        self.assertIsNone(self.episode()["board"])
        (self.root / SOURCE).write_bytes(b"modified")
        self.assertIn(CONTRACT, self.run_cli("check", ok=False)["problems"])

    def test_style_and_work(self):
        self.run_cli("init", "--count", "1")
        self.create("影片/制作工程/调试/帧.png")
        self.run_cli("check")
        for name in ["设定集/风格样张/v01/工程/主片.cpp", "设定集/视觉风格样张/检查/f1234.png"]:
            self.create(name)
            self.run_cli("register", name, ok=False)
            self.assertIn(name, self.run_cli("check", ok=False)["problems"])

    def test_orphan_and_duplicate(self):
        self.run_cli("init", "--count", "1")
        self.create(SOURCE)
        self.run_cli("register", SOURCE)
        self.assertIn("缺少", self.run_cli("check", ok=False)["problems"][CONTRACT])
        data = dict(name="声音", asset_id="S01", status="pending_review", version="v01",
                    asset_type="audio", files=[SOURCE], reference_images=[], quality_check="pending",
                    source={"type": "manual"})
        other = "设定集/声音/S01_变奏/资产设定.json"
        for path in [CONTRACT, other]:
            self.save(path, data)
        self.run_cli("register", CONTRACT, other)
        self.assertIn("重复", str(self.run_cli("check", ok=False)["problems"]))

    def test_preview_before_production(self):
        self.run_cli("init", "--count", "1")
        self.save("影片/分镜.md", BOARD)
        ref = "影片/制作成果/分镜参考图/镜01/构图_v01.png"
        self.create(ref)
        self.save("影片/制作计划.json", {"shots":[dict(shot="02",reference=ref)]}, ok=False)
        self.save("影片/制作计划.json", {"shots":[dict(shot="01",reference=ref)]})
        shot = self.episode()["board"]["shots"][0]
        self.assertEqual(shot["production"]["reference"],ref)
        self.assertEqual(shot["production"]["methods"],[])

    def test_legacy_and_suffix(self):
        self.run_cli("init", "--count", "1")
        self.save("影片/分镜.md", BOARD.replace("第一段", "第十二场").replace("第02镜", "镜16B"))
        legacy = self.root / "设定集/角色/C03_店员/资产合同.json"
        legacy.parent.mkdir(parents=True)
        legacy.write_text('{"asset_id":"C03","reference_images":[]}', encoding="utf-8")
        episode = self.episode()
        self.assertEqual(episode["settings"]["items"][0]["name"], "店员")
        self.assertFalse(episode["settings"]["items"][0]["adopted"])
        shot = episode["board"]["shots"][1]
        self.assertEqual((shot["sceneKey"], shot["n"]), ("SC12","16B"))

    def test_extension(self):
        self.run_cli("init", "--count", "1")
        path = "设定集/材质/M01_陶瓷/资产设定.json"
        data = dict(name="陶瓷", asset_id="M01", status="pending_review", version="v01", asset_type="x-material",
                    category="材质", files=[], reference_images=[], quality_check="pending")
        self.save(path, dict(data,category="声音"), ok=False)
        self.save(path, data)
        self.assertEqual(self.episode()["settings"]["items"][0]["cat"], "材质")

    def test_latest_preview_keeps_formal_and_registry(self):
        self.run_cli("init", "--count", "2")
        formal = "影片/EP001/分镜.md"
        self.save(formal, "# 分镜 v02\n" + BOARD)
        self.run_cli("register", formal)
        registry = (self.root / ".film-drama/state.json").read_bytes()
        for version in ["v10_讨论稿", "v3", "v12_存档", "v11_废稿"]:
            self.save("影片/EP001/分镜_" + version + ".md", BOARD.replace("开门", version))
        self.save("影片/EP002/分镜_v18.md", BOARD)
        episode = self.episode()
        self.assertEqual(episode["docs"]["分镜.md"], "影片/EP001/分镜_v10_讨论稿.md")
        self.assertEqual(episode["board"]["shots"][0]["action"], "v10_讨论稿")
        self.assertEqual(episode["previews"]["分镜.md"]["base"], formal)
        self.assertEqual(registry, (self.root / ".film-drama/state.json").read_bytes())
        self.assertEqual((self.root / formal).read_text(), "# 分镜 v02\n" + BOARD)

    def test_preview_revision_tracks_overwrites(self):
        self.run_cli("init", "--count", "1")
        self.save("影片/导演方案_v02.md", "# 提案")
        self.save("影片/导演方案_v01.md", "# 旧稿")
        store = dashboard.ProjectStore(self.root, dashboard.load_project_tool(dashboard.SKILL_ROOT))
        self.addCleanup(store.close)
        key = store.discover()[0][0]["id"]
        first = store.tree(key)["revision"]
        self.assertEqual(first, store.preview_revision(key))
        self.create("设定集/人物/C01_店主/v03/正面.png")
        second = store.preview_revision(key)
        self.assertNotEqual(first, second)
        self.create("影片/制作工程/调试/缓存.png")
        self.assertEqual(second, store.preview_revision(key))
        (self.root / "影片/导演方案_v02.md").write_text("# 更新文本")
        self.assertNotEqual(second, store.preview_revision(key))
        self.assertEqual(store.episode(key, "EP001")["docs"]["导演方案.md"], "影片/导演方案_v02.md")

    def test_discussion_table_is_read_only(self):
        self.run_cli("init", "--count", "1")
        board = """## 第一段
| 镜号与时间 | 客户旁白 | 景别与机位 | 表演与图文 | 接到下一镜 |
|---|---|---|---|---|
| **镜01 入场**<br>0–2秒 | 你好 | 正面 | 开门 | 淡出 |
"""
        self.save("影片/分镜.md", board, ok=False)
        self.save("影片/分镜_v03_讨论稿.md", board)
        shot = self.episode()["board"]["shots"][0]
        self.assertEqual((shot["n"], shot["action"], shot["sound"]), ("01", "开门", "你好"))

    def test_older_copy_does_not_hide_newer_formal(self):
        self.run_cli("init", "--count", "1")
        self.save("影片/分镜.md", "# 最新分镜 v12\n" + BOARD)
        self.save("影片/分镜_v9.md", BOARD.replace("开门", "旧画面"))
        self.assertEqual(self.episode()["docs"]["分镜.md"], "影片/分镜.md")

    def test_missing_candidates_fail_without_adopting(self):
        self.run_cli("init", "--count", "1")
        self.save("影片/分镜.md", "# 分镜 v01\n" + BOARD)
        contract = "设定集/动画/A01_动标/资产设定.json"
        self.save(contract, dict(name="动标", asset_id="A01", asset_type="animation", version="v01",
                                 status="pending_review", quality_check="pending", files=[], reference_images=[]))
        self.run_cli("register", "影片/分镜.md", contract)
        docs = ["影片/分镜_v02_讨论稿.md", "影片/导演方案-V3.1.md", "设定集/视觉风格_v02.md"]
        for name in docs:
            self.save(name, BOARD)
        images = ["设定集/动画/A01_动标/v02/动标.png", "设定集/动画/A01_动标/v02/动标_原词.md"]
        for name in images:
            self.create(name)
        self.assertEqual(self.episode()["docs"]["分镜.md"], docs[0])
        self.assertEqual(set(self.run_cli("check", ok=False)["problems"]), set(docs + images))
        self.run_cli("register", *docs, *images)
        self.run_cli("check")
        self.assertEqual((self.root / "影片/分镜.md").read_text(), "# 分镜 v01\n" + BOARD)
        self.assertFalse((self.root / "设定集/资产登记.json").exists())

    def test_custom_assets_and_episode_outputs_exclude_scratch(self):
        self.run_cli("init", "--count", "2")
        contract = "设定集/材质/M01_陶瓷/资产设定.json"
        self.save(contract, dict(name="陶瓷", asset_id="M01", asset_type="x-material", category="材质",
                                 version="v01", status="pending_review", files=[], reference_images=[],
                                 quality_check="pending"))
        self.run_cli("register", contract)
        outputs = ["设定集/材质/M01_陶瓷/v02/陶瓷.exr", "影片/EP002/剧本_v02.md",
                   "影片/EP002/制作成果/成片/v03/成片.mp4", "影片/EP002/制作成果/视频片段/v01/镜02.mov"]
        for path in outputs + ["影片/EP001/导演方案_v03_存档.md", "影片/EP002/剧本_v04_废稿.md",
                               "设定集/材质/M01_陶瓷/备份/v01/陶瓷.exr", "输入/样例.png",
                               "影片/EP001/制作工程/缓存/分镜_v01.md", "影片/EP001/制作工程/帧.png"]:
            self.create(path)
        self.assertEqual(set(self.run_cli("check", ok=False)["problems"]), set(outputs))
        self.run_cli("register", *outputs)
        self.run_cli("check")

    def test_change_impact_is_read_only_and_follows_references(self):
        self.run_cli("init", "--count", "2")
        board = "影片/EP002/分镜.md"
        plan = "影片/EP002/制作计划.json"
        master = "影片/EP002/生成分组表.md"
        self.save(board, BOARD)
        self.save("影片/EP001/分镜.md", BOARD)
        self.create(SOURCE)
        self.save(CONTRACT, dict(name="动机", asset_id="S01", asset_type="audio", version="v01",
                                 status="confirmed", quality_check="passed", files=[SOURCE], reference_images=[],
                                 source={"type": "ai_generated"}))
        self.save(plan, {"shots": [dict(shot="02", methods=["生成"], assets=[CONTRACT])]})
        self.save(master, "镜02")
        self.run_cli("register", SOURCE, CONTRACT, board, plan, "影片/EP001/分镜.md")
        self.run_cli("register", master, "--ref", plan)
        before = {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}
        report = self.run_cli("impact", SOURCE, board)
        self.assertEqual(report["dependents"], {CONTRACT: [SOURCE], plan: sorted([SOURCE, CONTRACT, board]),
                                                master: [plan]})
        self.assertEqual(report["unregistered"], [])
        self.assertEqual(before, {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()})
        self.save("影片/EP002/分镜_v02.md", BOARD)
        self.assertEqual(self.run_cli("impact", "影片/EP002/分镜_v02.md")["unregistered"],
                         ["影片/EP002/分镜_v02.md"])
        self.run_cli("impact", "../非法路径", ok=False)

    def test_prompt_upstream_and_shot_context(self):
        self.run_cli("init", "--count", "2")
        board = "影片/EP002/分镜.md"
        plan = "影片/EP002/制作计划.json"
        prompt = "影片/EP002/视频提示词.md"
        model = "影片/EP002/视频提示词/模型投送稿/GROUP-01_测试.md"
        page = "影片/EP002/制作成果/故事板/SC01/第01页_v01.png"
        script = "影片/EP002/剧本.md"
        other = "影片/EP001/剧本.md"
        for file in (script, other, prompt, model):
            self.save(file, "镜02A 走远")
        self.save(board, BOARD.replace("第02镜", "镜02A"))
        self.create(page)
        self.save(plan, {"boards": [dict(path=page, columns=2, rows=2, cells=["01", "02A", None, "2a"])]})
        self.run_cli("register", script, other, page, plan)
        self.run_cli("register", board, "--ref", script)
        self.run_cli("register", prompt, "--ref", board)
        self.run_cli("register", model, "--ref", prompt)
        before = (self.root / ".film-drama/state.json").read_bytes()
        report = self.run_cli("impact", model, "--shot", "镜2a", "--shot", "01")
        self.assertEqual(report["upstream"], {script: [board], board: [prompt], prompt: [model]})
        self.assertEqual(report["dependents"], {})
        shots = report["shot_context"]["shots"]
        self.assertEqual(shots["02A"]["production"]["panel"]["cells"], [2, 4])
        self.assertEqual(shots["01"]["next"], "02A")
        self.assertEqual(shots["02A"]["previous"], "01")
        self.run_cli("impact", model, "--shot", "02", ok=False)
        self.run_cli("impact", other, model, "--shot", "01", ok=False)
        self.assertEqual(before, (self.root / ".film-drama/state.json").read_bytes())

    def test_prompt_edit_before_plan(self):
        self.run_cli("init", "--count", "1")
        board = "影片/分镜.md"
        prompt = "影片/视频提示词.md"
        self.save(board, BOARD)
        base = self.save(prompt, "镜01 近景开门")["sha256"]
        self.run_cli("register", board)
        self.run_cli("register", prompt, "--ref", board)
        self.assertEqual(self.run_cli("check")["review"], {})
        self.save(prompt, "镜01 从远处看她开门", base=base)
        self.run_cli("register", prompt)
        self.run_cli("register", prompt)
        self.assertIn("prompt", self.run_cli("check")["review"][prompt])
        report = self.run_cli("impact", prompt, "--shot", "01")
        self.assertEqual(report["shot_context"]["shots"]["01"]["production"], {})
        self.assertEqual(report["upstream"], {board: [prompt]})
        self.run_cli("register", board, "--reviewed-prompt", ok=False)
        self.assertEqual((self.root / board).read_text(), BOARD)
        self.save(board, BOARD.replace("近景", "远景"), base=hashlib.sha256(BOARD.encode()).hexdigest())
        self.run_cli("register", board)
        self.run_cli("register", prompt, "--reviewed-prompt", "--ref", board)
        self.assertEqual(self.run_cli("check")["review"], {})

    def test_page_change_and_review(self):
        self.run_cli("init", "--count", "1")
        board = "影片/分镜.md"
        plan = "影片/制作计划.json"
        page = "影片/制作成果/故事板/SC01/第01页_v01.png"
        new = page.replace("v01", "v02")
        for path in (page, new):
            self.create(path)
        self.save(board, BOARD)
        def select(path, base=None):
            return self.save(plan, {"boards": [dict(path=path, columns=2, rows=1, cells=["01", "02"])]},
                             base=base)["sha256"]
        first = select(page)
        self.run_cli("register", board, page, new, plan)
        self.assertEqual(self.run_cli("check")["review"], {})
        select(new, first)
        self.run_cli("register", plan)
        flags = self.run_cli("check")["review"][plan]
        self.assertEqual(set(flags), {"01", "02"})
        self.assertIn("分镜文字未变", flags["01"])
        self.run_cli("register", plan)
        self.run_cli("register", plan, "--reviewed-shot", "03", ok=False)
        self.run_cli("register", board, "--reviewed-shot", "01", ok=False)
        self.assertEqual(self.run_cli("status")["review"][plan], flags)
        self.run_cli("register", plan, "--reviewed-shot", "镜1")
        self.assertEqual(self.run_cli("check")["review"][plan], {"02": flags["02"]})
        self.run_cli("register", plan, "--reviewed-shot", "02")
        self.assertEqual(self.run_cli("check")["review"], {})

    def test_single_image_and_text_changes(self):
        self.run_cli("init", "--count", "1")
        board = "影片/分镜.md"
        plan = "影片/制作计划.json"
        image = "影片/制作成果/分镜参考图/镜01/构图_v01.png"
        self.create(image)
        base = self.save(board, BOARD)["sha256"]
        self.save(plan, {"shots": [dict(shot="01", reference=image)]})
        self.run_cli("register", board, image, plan)
        (self.root / image).write_bytes(b"changed")
        self.run_cli("register", image, plan)
        self.assertIn("分镜文字未变", self.run_cli("check")["review"][plan]["01"])
        self.run_cli("register", plan, "--reviewed-shot", "01")
        self.save(board, BOARD.replace("近景", "远景"), base=base)
        self.run_cli("register", board, plan)
        self.assertIn("预览未变", self.run_cli("check")["review"][plan]["01"])

    def test_preview_version_drift(self):
        self.run_cli("init", "--count", "1")
        board = "影片/分镜.md"
        old = "影片/制作成果/故事板/SC01/第01页_v01.png"
        new = old.replace("v01", "v02")
        self.create(old)
        self.create(new)
        self.save(board, "[合版](<" + new.removeprefix("影片/") + ">)\n" + BOARD)
        self.run_cli("register", old, new)
        self.run_cli("register", board, "--ref", old)
        self.assertEqual(self.run_cli("check")["preview_ref_warnings"], {board: {new: [old]}})
        self.run_cli("register", board, "--ref", new)
        self.assertEqual(self.run_cli("check")["preview_ref_warnings"], {})

    def test_orphan_custom_candidate_and_change_note(self):
        self.run_cli("init", "--count", "1")
        note = "创作者决策/业务变更.md"
        asset = "设定集/材质/M02_金属/v01/表面.exr"
        self.create(asset)
        self.create("设定集/动画/A03_标志/备份/动标.png")
        self.save(note, "镜01 采用 MG，其余镜头沿用原计划。")
        missing = self.run_cli("check", ok=False)["problems"]
        self.assertEqual(set(missing), {asset, "设定集/材质/M02_金属/资产设定.json", note})

    def test_change_impact_across_episodes_and_cycles(self):
        self.run_cli("init", "--count", "2")
        style = "设定集/视觉风格.md"
        a, b = [f"影片/EP00{i}/剧本.md" for i in (1, 2)]
        for name in (style, a, b):
            self.save(name, "原稿")
        self.run_cli("register", a, b, "--ref", style)
        self.run_cli("register", style, "--ref", a)
        self.assertEqual(self.run_cli("impact", style)["dependents"], {a: [style], b: [style]})
        self.assertEqual(self.run_cli("impact", b)["dependents"], {})
        self.assertEqual(self.run_cli("impact", b)["upstream"], {style: sorted([a, b]), a: [style]})

    def audio_asset(self):
        return dict(asset_id="S01", asset_type="audio", name="动机", version="v01",
                    status="pending_review", quality_check="pending", files=[SOURCE], reference_images=[],
                    source={"type": "extracted", "file": RAW, "description": "截取开头的转场声"})

    def test_extraction_tracks_original_to_mix(self):
        self.run_cli("init", "--count", "1")
        mix = "影片/制作成果/试剪/v01/全片混音.wav"
        for name in (RAW, SOURCE, mix, "输入/音效/未用.wav", "影片/制作工程/缓存/临时.wav"):
            self.create(name)
        self.save(CONTRACT, self.audio_asset())
        self.run_cli("register", SOURCE, "--ref", RAW)
        self.run_cli("register", CONTRACT)
        self.run_cli("register", mix, "--ref", SOURCE)
        self.assertEqual(set(self.run_cli("check", ok=False)["problems"]), {RAW})
        self.run_cli("register", RAW)
        self.run_cli("check")
        report = self.run_cli("impact", RAW)
        self.assertEqual(report["dependents"][CONTRACT], sorted([RAW, SOURCE]))
        self.assertEqual(report["dependents"][mix], [SOURCE])
        self.assertFalse((self.root / "设定集/资产登记.json").exists())
        (self.root / RAW).write_bytes(b"changed")
        problems = self.run_cli("check", ok=False)["problems"]
        self.assertIn("引用版本已变动", problems[CONTRACT])
        self.assertIn(SOURCE, problems)
        (self.root / RAW).unlink()
        self.assertIn(RAW, self.run_cli("check", ok=False)["problems"][CONTRACT])

    def test_original_can_be_used_in_place(self):
        self.run_cli("init", "--count", "1")
        logo = "输入/品牌/透明标志.png"
        self.create(logo)
        path = "设定集/图形/G01_标志/资产设定.json"
        self.save(path, dict(self.audio_asset(), asset_id="G01", asset_type="graphic", name="标志",
                             source={"type": "client", "file": logo}, files=[logo], reference_images=[logo]))
        self.run_cli("register", path)
        self.assertIn(logo, self.run_cli("check", ok=False)["problems"])
        self.run_cli("register", logo)
        self.run_cli("check")
        self.assertEqual(self.run_cli("impact", logo)["dependents"], {path: [logo]})
        self.assertEqual(list(self.root.rglob("*.png")), [self.root / logo])

    def test_reject_missing_source_and_misplaced_assets(self):
        self.run_cli("init", "--count", "2")
        self.create(RAW)
        self.create(SOURCE)
        data = self.audio_asset()
        for src in ({}, None, {"type": "extracted"}, {"type": "unknown", "file": RAW},
                    {"type": "extracted", "file": "输入/无.wav"}, {"type": "extracted", "file": SOURCE},
                    {"type": "extracted", "file": "../外部.wav"}, {"type": "extracted", "file": CONTRACT}):
            with self.subTest(src=src):
                self.save(CONTRACT, dict(data, source=src), ok=False)
        for bad in ["影片/制作成果/音效/截取.wav", "影片/EP002/制作成果/音效/截取.wav",
                    "影片/EP001/制作工程/缓存/降噪.wav", "输入/音效/截取.wav"]:
            self.create(bad)
            self.save(CONTRACT, dict(data, files=[bad]), ok=False)
        del data["source"]
        self.save(CONTRACT, data, ok=False)
        (self.root / CONTRACT).write_text(json.dumps(data))
        self.run_cli("register", CONTRACT, ok=False)

    def test_manual_input_ref_and_unused_input(self):
        self.run_cli("init", "--count", "1")
        self.create(RAW)
        self.run_cli("check")
        mix = "影片/制作成果/成片/v01/混音.wav"
        self.create(mix)
        self.run_cli("register", mix, "--ref", RAW)
        self.assertIn(RAW, self.run_cli("check", ok=False)["problems"])
        self.run_cli("register", RAW)
        self.run_cli("check")

    def test_multiple_sources_update_and_clear(self):
        self.run_cli("init", "--count", "1")
        other = "输入/音效/底噪.wav"
        for name in (RAW, other, SOURCE):
            self.create(name)
        data = self.audio_asset()
        data["source"] = {"type": "extracted", "files": [RAW, other]}
        saved = self.save(CONTRACT, data)
        self.run_cli("register", RAW, SOURCE, CONTRACT)
        self.assertEqual(set(self.run_cli("check", ok=False)["problems"]), {other})
        self.run_cli("register", other)
        self.run_cli("check")
        self.assertIn(CONTRACT, self.run_cli("impact", other)["dependents"])
        self.save(CONTRACT, self.audio_asset(), base=saved["sha256"])
        self.run_cli("register", CONTRACT, "--clear-refs")
        self.assertNotIn(CONTRACT, self.run_cli("impact", other)["dependents"])
        self.assertIn(CONTRACT, self.run_cli("impact", RAW)["dependents"])
        self.run_cli("check")

    def test_read_legacy_until_revised(self):
        self.run_cli("init", "--count", "1")
        self.create(SOURCE)
        self.run_cli("register", SOURCE)
        old = self.audio_asset()
        del old["source"]
        path = self.root / CONTRACT
        path.write_text(json.dumps(old))
        checksum = hashlib.sha256(path.read_bytes()).hexdigest()
        state = self.root / ".film-drama/state.json"
        records = json.loads(state.read_text())
        records["artifacts"][CONTRACT] = {"sha256": checksum, "refs": {}}
        state.write_text(json.dumps(records))
        self.run_cli("check")
        self.run_cli("register", CONTRACT)
        self.assertEqual(self.episode()["settings"]["items"][0]["name"], "动机")
        self.save(CONTRACT, dict(old, version="v02"), ok=False, base=checksum)
        self.save(CONTRACT, dict(old, version="v02", source={"type": "manual"}), base=checksum)
        self.run_cli("register", CONTRACT)
        self.run_cli("check")

    def test_cut_list_and_cover_use_inputs(self):
        self.run_cli("init", "--count", "1")
        cover = "输入/封面.png"
        clip = "输入/原片.mov"
        cut = "影片/剪辑单.md"
        self.create(cover)
        self.create(clip)
        self.run_cli("configure", "--cover", cover)
        self.save(cut, f"""- 成片目标时长：1 秒
- 画幅与帧率：16:9 25fps
- 交付响度：-16 LUFS
- 字幕：无
## CUT-01 · 开场
- 来源：01 · {clip}
- 入点：0
- 出点：1
- 时长：1
- 取舍：开场
- 声音：原声
- 字幕：无
""")
        self.run_cli("register", cut)
        self.assertEqual(set(self.run_cli("check", ok=False)["problems"]), {cover, clip})
        self.run_cli("register", clip, cover)
        self.run_cli("check")
        self.assertEqual(self.run_cli("impact", clip)["dependents"], {cut: [clip]})
