"""工作室项目清单、文件登记与接手。仅使用 Python 标准库。"""
import argparse
from collections import defaultdict, deque
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import uuid

sys.dont_write_bytecode = True
if __package__:
    from .changes import is_prompt, preview_ref_warnings, record_previews, review_items, shot_context
    from .formats import HEADINGS, check_document
    from .studio_rules import asset_contract_for, required_record, routing_issue
else:
    from changes import is_prompt, preview_ref_warnings, record_previews, review_items, shot_context
    from formats import HEADINGS, check_document
    from studio_rules import asset_contract_for, required_record, routing_issue

CONFIG = "film-drama.json"
STATE = ".film-drama/state.json"
TYPES = ("微电影", "短剧", "漫剧", "广告", "MV", "UGC vlog", "动画", "纪实", "混合制作")
FOLDERS = ("输入", "项目开发", "设定集", "影片", "创作者决策", "审查", "交付")
INTAKE_FIELDS = {
    "type": ("这部作品是什么片型？", TYPES),
    "count": ("计划制作几部独立作品？", ("单集", "多部（可填写数量）")),
    "content": ("这部作品的内容类型是什么？", ("剧情", "历史", "纪实", "科普", "品牌传播", "栏目包装")),
    "duration": ("目标时长是多少？", ("15 秒", "30 秒", "1 分钟", "3 分钟", "5 分钟")),
    "medium": ("你希望成片看起来是哪种画面风格？",
               ("真人／实景", "动漫", "手绘插画", "玩偶／黏土", "平面图形／文字")),
    "aspect": ("成片采用什么画幅？", ("16:9 横屏", "9:16 竖屏", "1:1 宽高相等", "21:9 影院")),
}


def local(root, value):
    part = Path(value)
    if part.is_absolute() or ".." in part.parts or not part.parts:
        raise ValueError(f"需要项目内相对路径：{value}")
    path = root
    for segment in part.parts:
        path = path / segment
        if path.is_symlink():
            raise ValueError(f"项目文件不能经过符号链接：{value}")
    return path


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def read(path):
    obj = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(obj, dict):
        raise ValueError(f"清单必须为对象：{path}")
    return obj


def save(path, obj):
    data = json.dumps(obj, ensure_ascii=False, indent=2) + "\n"
    atomic_text(path, data)


def atomic_text(path, data):
    if path.exists() and path.read_text(encoding="utf-8") == data:
        return
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf-8", delete=False) as out:
        tmp = Path(out.name)
        try:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


@contextmanager
def lock(root, exclusive):
    # Lock the directory inode. Read-only commands create no files.
    fd = os.open(root, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH)
        yield
    finally:
        os.close(fd)


def films(count):
    if count is None:
        return []
    if count == 1:
        return ["影片"]
    return [f"影片/EP{i:03d}" for i in range(1, count + 1)]


def settings(args):
    fields = ("title", "type", "count", "aspect", "duration", "platform", "versions",
              "audience", "medium", "materials", "language", "prompt_language", "content", "source")
    options = {k: getattr(args, k) for k in fields if getattr(args, k) is not None}
    if "count" in options and options["count"] < 1:
        raise ValueError("作品数量必须为正整数")
    if "aspect" in options and not re.fullmatch(r"[1-9]\d*:[1-9]\d*", options["aspect"]):
        raise ValueError("画幅示例：16:9")
    return options


def layout(root, count, old_count=None):
    base = local(root, "影片")
    if count == 1 and base.is_dir() and any(re.fullmatch(r"EP\d{3,}", p.name) and p.is_dir() for p in base.iterdir()):
        raise ValueError("已有分集目录，请先核实作品数量")
    if base.exists() and base.is_dir() and (count or 0) > 1 and (old_count or 0) <= 1:
        allowed = set(films(count))
        if any(p.name != ".DS_Store" and str(p.relative_to(root)) not in allowed for p in base.iterdir()):
            raise ValueError("影片根已有单片内容，请先规划迁移与引用更新")
    if old_count and old_count > 1 and (count is None or count < old_count):
        raise ValueError("减少系列集数需要先处理原有集目录与引用")
    folders = [local(root, item) for item in (*FOLDERS, ".film-drama", *films(count))]
    for folder in folders:
        if folder.exists() and not folder.is_dir():
            raise ValueError(f"目录位置已有文件：{folder}")
    for folder in folders:
        folder.mkdir(exist_ok=True)


def load_project(root):
    cfg = read(local(root, CONFIG))
    state = read(local(root, STATE))
    if cfg.get("schema_version") != 1 or state.get("schema_version") != 1:
        raise ValueError("项目清单版本不受支持")
    if not cfg.get("project_id") or cfg["project_id"] != state.get("project_id"):
        raise ValueError("项目清单与登记簿身份不符")
    if not isinstance(state.get("artifacts"), dict):
        raise ValueError("项目登记簿缺少 artifacts 对象")
    cfg.setdefault("cover", None)
    return cfg, state


def initialize(root, options):
    config = local(root, CONFIG)
    state_file = local(root, STATE)
    if config.exists():
        cfg, _ = load_project(root)
        if any(cfg.get(k) != v for k, v in options.items()):
            raise ValueError("工程已存在，更新参数请使用 configure")
        layout(root, cfg["count"], cfg["count"])
        return cfg
    # A matching empty journal may remain after an interrupted first write.
    if state_file.exists():
        state = read(state_file)
        if state.get("schema_version") != 1 or state.get("artifacts") != {} or not state.get("project_id"):
            raise ValueError("发现已有登记簿，请先恢复相应项目清单")
    else:
        state = {"schema_version": 1, "project_id": str(uuid.uuid4()), "artifacts": {}}
    cfg = dict(schema_version=1, project_id=state["project_id"], title=root.name, type=None, count=None, cover=None)
    cfg.update(options)
    layout(root, cfg["count"])
    save(state_file, state)
    save(config, cfg)
    return cfg


def intake_form(root, cfg):
    questions = [{"title": title, "options": [*choices, "待定"]}
                 for key, (title, choices) in INTAKE_FIELDS.items()
                 if cfg.get(key) is None and key not in cfg.get("deferred", [])]
    return {"project_root": str(root), "project_id": cfg["project_id"],
            "form": {"questions": questions}}


def artifact(root, name):
    path = local(root, name)
    if path.parts == root.parts or path.relative_to(root).parts[0] not in FOLDERS:
        raise ValueError(f"请登记作品目录下的内容文件：{name}")
    if not path.is_file():
        raise ValueError(f"文件不存在：{name}")
    return path


def cover_path(root, name):
    if not isinstance(name, str):
        raise ValueError("作品封面须为项目内图片路径")
    path = artifact(root, name)
    relative = path.relative_to(root)
    if any(part.startswith(".") for part in relative.parts) or path.suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
        raise ValueError("请选择作品目录里的 PNG、JPEG 或 WebP 封面")
    return relative.as_posix()


def inspect(root, name):
    path = artifact(root, name)
    check_document(root, path, lambda ref: artifact(root, ref))
    return path


def save_text(root, args):
    path = local(root, args.file)
    relative = path.relative_to(root)
    if relative.parts[0] not in FOLDERS or relative.parts[0] == "输入" or path.suffix not in (".md", ".json"):
        raise ValueError("请选择创作目录中的 Markdown 或 JSON 产物")
    if path.exists() and args.base != digest(path):
        raise ValueError("旧稿摘要不符，请重新读取现稿并保留人工修改")
    if not path.exists() and args.base:
        raise ValueError("原文件已移动或删除，请重新定位")
    body = args.source.read_text(encoding="utf-8")
    if path.suffix == ".json":
        json.loads(body)
    check_document(root, path, lambda ref: artifact(root, ref), body)
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_text(path, body)
    return {"saved": str(relative), "sha256": digest(path)}


def register(root, records, args):
    if args.reviewed_shot and (len(args.files) != 1 or Path(args.files[0]).name != "制作计划.json"):
        raise ValueError("--reviewed-shot 只用于单独登记本片制作计划.json")
    if args.reviewed_prompt and (len(args.files) != 1 or not is_prompt(Path(args.files[0]).as_posix())):
        raise ValueError("--reviewed-prompt 只用于单独登记已复核的提示词文件")
    old = records.copy()
    for name in args.files:
        path = artifact(root, name)
        dependencies = {}

        def lookup(ref):
            target = artifact(root, ref)
            dependencies[target.relative_to(root).as_posix()] = digest(target)
            return target

        name = path.relative_to(root).as_posix()
        prev = old.get(name, {})
        checksum = digest(path)
        context = check_document(root, path, lookup, require_source=prev.get("sha256") != checksum)
        if args.ref is None and not args.clear_refs:
            refs = prev.get("refs", {})
        else:
            refs = {}
            for ref in args.ref or []:
                ref_path = artifact(root, ref)
                if ref_path == path:
                    raise ValueError(f"文件不能引用自身：{name}")
                refs[ref_path.relative_to(root).as_posix()] = digest(ref_path)
        previous_auto = set(prev.get("auto_refs", []))
        refs = {k: v for k, v in refs.items() if k not in previous_auto or args.ref is not None}
        if path.name in ("资产设定.json", "资产登记.json", "制作计划.json", "剪辑单.md"):
            refs.update(dependencies)
            records[name] = {"sha256": checksum, "refs": refs, "auto_refs": sorted(dependencies)}
            if path.name == "制作计划.json":
                record_previews(records[name], prev, context, args.reviewed_shot)
        else:
            records[name] = {"sha256": checksum, "refs": refs}
            if (is_prompt(name) and prev and not args.reviewed_prompt
                    and (prev.get("review") or prev["sha256"] != checksum)):
                records[name]["review"] = {"prompt": "提示词已改，核对原镜和上游决定，区分模型适配与设计变更"}
    return {"registered": [Path(p).as_posix() for p in args.files]}


def trace(sources, edges, reverse):
    reached = set(sources)
    queue = deque(sources)
    while queue:
        for name in edges[queue.popleft()] - reached:
            reached.add(name)
            queue.append(name)
    return {name: sorted(reached & reverse[name]) for name in sorted(reached - sources)}


def impact(root, records, names, shots=()):
    """Keep upstream and downstream traversals independent, including across cycles."""
    sources = {artifact(root, name).relative_to(root).as_posix() for name in names}
    users, inputs = defaultdict(set), defaultdict(set)
    for name, row in records.items():
        for ref in row.get("refs", {}):
            users[ref].add(name)
            inputs[name].add(ref)
    result = {"sources": sorted(sources), "unregistered": sorted(sources - records.keys()),
              "dependents": trace(sources, users, inputs),
              "upstream": trace(sources, inputs, users)}
    if shots:
        result["shot_context"] = shot_context(sources, shots, lambda name: local(root, name))
    return result


def states(root, records, full):
    result = {}
    for name, row in records.items():
        try:
            path = inspect(root, name) if full else artifact(root, name)
            errors = []
            if digest(path) != row["sha256"]:
                errors.append("登记后有改动")
            for ref, checksum in row["refs"].items():
                if digest(artifact(root, ref)) != checksum:
                    errors.append(f"引用版本已变动：{ref}")
            result[name] = "；".join(errors) or "一致"
        except (ValueError, OSError, TypeError, KeyError) as exc:
            result[name] = str(exc)
    return result


def unregistered_files(root, records):
    return sorted(p.relative_to(root).as_posix() for folder in FOLDERS
                  for p in local(root, folder).rglob("*")
                  if p.is_file() and not p.name.startswith(".") and
                  p.relative_to(root).as_posix() not in records and
                  not any(part.startswith(".") for part in p.relative_to(root).parts))


def audit_assets(root, records, pending, problems):
    active = (name for name in pending if name.startswith("设定集/") and required_record(name))
    contracts = {asset_contract_for(name) for name in (*records, *active) if name.startswith("设定集/")}
    ids = {}
    for relative in sorted(c for c in contracts if c):
        key = relative.as_posix()
        try:
            path = local(root, key)
            if not path.exists():
                if local(root, relative.with_name("资产合同.json")).is_file():
                    problems.setdefault(key, "旧版资产合同可供查阅，正式发布时请核对并补齐资产设定")
                else:
                    problems.setdefault(key, "资产目录缺少资产设定.json")
                continue
            identifier = read(path).get("asset_id")
            if isinstance(identifier, str) and identifier:
                if identifier in ids:
                    problems[key] = f"资产编号 {identifier} 与 {ids[identifier]} 重复"
                else:
                    ids[identifier] = key
        except (OSError, ValueError) as exc:
            problems.setdefault(key, str(exc))


def cli():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for command in ("init", "intake", "configure", "save-text", "register", "status", "check", "impact"):
        sub = commands.add_parser(command)
        sub.add_argument("path", type=Path)
        if command in ("init", "intake", "configure"):
            for field in ("title", "aspect", "duration", "platform", "versions", "audience",
                          "medium", "materials", "language", "prompt-language", "content", "source"):
                sub.add_argument("--" + field)
            sub.add_argument("--type", help="片型，可填写选项之外的类型")
            sub.add_argument("--count", type=int)
        if command == "intake":
            sub.add_argument("--work-name", help="在当前工作区中建立或继续的作品子目录名")
        if command == "configure":
            cover = sub.add_mutually_exclusive_group()
            cover.add_argument("--cover", metavar="图片路径", help="指定当前作品封面，使用项目相对路径")
            cover.add_argument("--clear-cover", action="store_true", help="清除当前作品封面的引用")
            sub.add_argument("--defer", action="append", choices=(*INTAKE_FIELDS, "source", "materials", "platform"), default=[],
                             help="记录本次答为待定的字段，可重复")
        if command in ("register", "impact"):
            sub.add_argument("files", nargs="+", help="项目相对路径，impact 从变更前的文件查上下游引用")
        if command == "impact":
            sub.add_argument("--shot", action="append", help="按本片镜号查前后镜与预览映射，可重复")
        if command == "register":
            sub.add_argument("--reviewed-shot", action="append", default=[], help="登记制作计划时注明已复核的镜号，可重复")
            sub.add_argument("--reviewed-prompt", action="store_true", help="已复核本份提示词与创作依据")
            group = sub.add_mutually_exclusive_group()
            group.add_argument("--ref", action="append")
            group.add_argument("--clear-refs", action="store_true")
        if command == "save-text":
            sub.add_argument("file")
            sub.add_argument("--from", dest="source", type=Path, required=True)
            sub.add_argument("--base", help="编辑前读取的原文件 SHA-256")
        if command == "status":
            sub.add_argument("--episode")
    args = parser.parse_args()
    target = args.path.expanduser().resolve()
    if args.command in ("init", "intake"):
        options = settings(args)
        work_name = getattr(args, "work_name", None)
        if work_name is not None:
            if Path(work_name).parts != (work_name,) or work_name.startswith(".") or not work_name.strip():
                raise ValueError("工作名须为单个非隐藏目录名")
            target = local(target, work_name)
        if target.is_relative_to(Path(__file__).resolve().parents[1]):
            raise ValueError("请将作品保存在工作室技能包以外的目录")
        if any((p / CONFIG).exists() for p in target.parents):
            raise ValueError("已有作品内不能嵌套建项")
        target.mkdir(parents=True, exist_ok=True)
        with lock(target, True):
            if work_name and not local(target, CONFIG).exists() and not local(target, STATE).exists():
                if any(item.name != ".DS_Store" for item in target.iterdir()):
                    raise ValueError("工作名与已有非工程目录重名，请换一个工作名")
            if args.command == "intake":
                if local(target, CONFIG).exists():
                    cfg, _ = load_project(target)
                    if any(cfg.get(k) not in (None, v) for k, v in options.items()):
                        raise ValueError("已有制作条件与输入不同，请核实当前工程后使用 configure")
                    layout(target, options.get("count", cfg["count"]), cfg["count"])
                    if "deferred" in cfg:
                        cfg["deferred"] = sorted(set(cfg["deferred"]) - options.keys())
                    cfg.update(options)
                    save(local(target, CONFIG), cfg)
                else:
                    cfg = initialize(target, options)
                cfg, _ = load_project(target)
                return intake_form(target, cfg), 0
            return initialize(target, options), 0
    root = next((p for p in (target, *target.parents) if (p / CONFIG).is_file()), None)
    if root is None or not target.exists():
        raise ValueError(f"找不到作品工程：{target}")
    with lock(root, args.command in ("configure", "register", "save-text")):
        cfg, state = load_project(root)
        if args.command == "save-text":
            return save_text(root, args), 0
        if args.command == "configure":
            options = settings(args)
            if args.cover is not None:
                options["cover"] = cover_path(root, args.cover)
            elif args.clear_cover:
                options["cover"] = None
            deferred = (set(cfg.get("deferred", [])) - options.keys()) | set(args.defer)
            if options.keys() & set(args.defer):
                raise ValueError("同一字段不能同时设值并留待定")
            options.update({k: None for k in args.defer})
            if "deferred" in cfg or deferred:
                options["deferred"] = sorted(deferred)
            layout(root, options.get("count", cfg["count"]), cfg["count"])
            cfg.update(options)
            save(local(root, CONFIG), cfg)
            return cfg, 0
        if args.command == "register":
            result = register(root, state["artifacts"], args)
            save(local(root, STATE), state)
            return result, 0
        if args.command == "impact":
            return impact(root, state["artifacts"], args.files, args.shot), 0
        records = states(root, state["artifacts"], args.command == "check")
        pending = unregistered_files(root, records)
        if args.command == "check":
            problems = {k: v for k, v in records.items() if v != "一致"}
            if cfg["cover"] is not None:
                try:
                    cover = cover_path(root, cfg["cover"])
                    if cover.startswith("输入/") and cover not in records:
                        problems[cover] = "作品封面使用的输入原件尚未登记"
                except (ValueError, OSError) as exc:
                    problems["cover"] = str(exc)
            for name in (*FOLDERS, *films(cfg["count"])):
                if not local(root, name).is_dir():
                    problems[name] = "作品目录缺失"
            asset_dirs = {Path(name).parts[:3] for name in (*records, *pending)
                          if name.startswith("设定集/") and name.endswith("/资产设定.json")}
            for item in pending:
                path = Path(item)
                issue = routing_issue(item)
                if issue or required_record(item, asset_dirs):
                    problems[item] = issue or "产物尚未登记，请回读后 register（候选稿也须登记，无需确认采用）"
                if (path.name in HEADINGS or path.name in ("剪辑单.md", "分镜.md", "资产登记.json", "资产设定.json", "制作计划.json")
                        or path.parent.name == "视频提示词"):
                    try:
                        inspect(root, item)
                    except (OSError, ValueError, TypeError, KeyError) as exc:
                        problems[item] = str(exc)
            audit_assets(root, records, pending, problems)
            for name, item in state["artifacts"].items():
                for ref in item.get("refs", {}):
                    if ref in records:
                        continue
                    if ref.startswith("输入/"):
                        problems.setdefault(ref, f"被 {name} 使用的输入原件尚未登记，请回读后 register")
                    elif (Path(ref).parts[0] in ("设定集", "影片") and
                          (ref in item.get("auto_refs", []) or required_record(ref, asset_dirs))):
                        problems.setdefault(ref, f"被 {name} 使用，尚未独立登记")
            warnings = preview_ref_warnings(root, state["artifacts"], lambda n: local(root, n))
            return {"checked": len(records), "unregistered": pending, "problems": problems,
                    "review": review_items(state["artifacts"]), "preview_ref_warnings": warnings}, int(bool(problems))
        units = films(cfg["count"])
        current = next((u for u in units if (root / u) in (target, *target.parents)), None)
        if args.episode:
            current = "影片/" + args.episode
            if current not in units:
                raise ValueError("指定影片不存在")
        elif len(units) == 1:
            current = units[0]
        return {"project_root": str(root), "project": cfg, "films": units, "current": current,
                "artifacts": records, "unregistered": pending, "review": review_items(state["artifacts"])}, 0


if __name__ == "__main__":
    try:
        result, code = cli()
        print(json.dumps(result, ensure_ascii=False, indent=2))
        sys.exit(code)
    except (OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(str(error))
