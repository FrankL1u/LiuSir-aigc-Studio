"""Shared publishing and inventory rules for single films and series."""
import importlib.util
from pathlib import Path
import re

# Use the actual workbench reader even when this script runs outside the repository.
_spec = importlib.util.spec_from_file_location("studio_views", Path(__file__).resolve().parents[1] /
                                              "skills/liusir-workbench/scripts/creator_views.py")
views = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(views)

ASSETS = {"character": "人物", "scene": "场景", "prop": "道具", "graphic": "图形", "typography": "文字",
          "animation": "动画", "effect": "特效", "audio": "声音"}
STYLE = {"风格样张", "视觉风格样张"}
WORK = {"工程", "检查", "调试", "缓存", "渲染缓存", "渲染序列", "模型", "字组", "底图", "原尺寸", "画面素材"}
IMAGES = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
ORIGINAL_SOURCES = {"user", "client", "external"}
SOURCE_TYPES = ORIGINAL_SOURCES | {"ai_generated", "manual", "extracted"}


def asset_file_issue(name, source_type, originals):
    """An asset's own deliverables differ from the upstream material it was made from."""
    parts = Path(name).parts
    if parts[0] == "输入":
        if source_type is None or (source_type in ORIGINAL_SOURCES and name in originals):
            return ""
        return "只有直接使用的原件可从输入目录引用，请核对 source，提取或加工后的文件放设定集"
    if len(parts) < 4 or parts[0] != "设定集" or parts[1] in STYLE:
        return "独立资产须存入设定集/<类别>/<编号>_<名称>/，原始依据写入 source"
    return ""


def routing_issue(name):
    p = Path(name)
    parts = p.parts
    if parts[0] == "设定集" and len(parts) == 3 and parts[1] in {*ASSETS.values(), "角色"} and p.suffix.lower() not in {".md", ".txt"}:
        return "资产文件须放在设定集/<类别>/<编号>_<名称>/下"
    if len(parts) > 2 and parts[0] == "设定集" and parts[1] in STYLE:
        if (set(parts[2:-1]) & WORK or p.suffix.lower() not in IMAGES | {".md", ".html", ".mp4", ".mov", ".webm"}
                or re.fullmatch(r"(?:f|frame[_-]?)\d{3,}", p.stem, re.I)):
            return "风格样张只存风格提案和预览，复用素材放设定集对应资产，工程与测试放本片制作工程"
    if re.fullmatch(r"影片/(?:EP\d+/)?制作成果/(?:故事板|分镜参考图)/.+", str(p)):
        if set(parts[parts.index("制作成果")+2:-1]) & WORK or p.suffix.lower() not in IMAGES | {".md", ".html", ".json", ".zip"}:
            return "分镜预览目录保留成页、单镜图与记录，过程文件放制作工程"
    return ""


def required_record(name, asset_dirs=()):
    """Require active deliverables, including candidates. Status still lists scratch files."""
    p = Path(name)
    parts = p.parts
    if "制作工程" in parts or parts[0] == "输入":
        return False
    if p.name in ("资产设定.json", "资产登记.json", "制作计划.json") and parts[0] in ("设定集", "影片"):
        return True
    if views.ARCHIVED.search(name):
        return False
    if parts[0] == "设定集" and len(parts) > 2:
        if parts[1] in STYLE:
            return not routing_issue(name)
        if asset_contract_for(name) or parts[:3] in asset_dirs:
            return (not set(parts[3:-1]).intersection({"缓存", "渲染缓存", "渲染序列", "调试", "日志"})
                    and p.suffix.lower() not in {".tmp", ".log", ".bak"})
    if p.suffix.lower() == ".md":
        docs = {"设定集": ("视觉风格.md",), "项目开发": ("导演工作台.md", "导演访谈.md", "剧本构思.md"),
                "创作者决策": ("业务变更.md",)}.get(p.parent.as_posix(), ())
        if re.fullmatch(r"影片/(?:EP\d+/)?[^/]+", name):
            docs = views.STUDIO_EPISODE_DOCS
        if any(p.name == doc or views.studio_version_pattern(doc).fullmatch(p.name) for doc in docs):
            return True
    return bool(re.fullmatch(
        r"影片/(?:EP\d+/)?(?:视频提示词/(?:模型投送稿/)?[^/]+\.md|"
        r"制作成果/(?:故事板|分镜参考图)/.+\.(?:png|jpg|jpeg|webp|avif|gif|md)|"
        r"制作成果/[^/]+/.+\.(?:mp4|mov|webm|m4v|wav|mp3|m4a|flac))", name, re.I))


def asset_contract_for(name):
    """Return the expected contract for an asset folder, ignoring top-level project docs."""
    p = Path(name)
    if (len(p.parts) >= 4 and p.parts[0] == "设定集" and p.parts[1] not in STYLE
            and (p.parts[1] in {*ASSETS.values(), "角色"} or p.name == "资产设定.json"
                 or re.match(r"[a-zA-Z0-9-]*\d_.+", p.parts[2]))):
        return Path(*p.parts[:3]) / "资产设定.json"
    return None
