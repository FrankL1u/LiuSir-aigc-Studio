"""检查已形成的创作文件，不修改原文。"""
import json
from pathlib import Path
import re
import sys
from urllib.parse import unquote, urlsplit

if __package__:
    from .studio_rules import ASSETS, IMAGES, ORIGINAL_SOURCES, SOURCE_TYPES, asset_file_issue, routing_issue, views
else:
    from studio_rules import ASSETS, IMAGES, ORIGINAL_SOURCES, SOURCE_TYPES, asset_file_issue, routing_issue, views

HEADINGS = {
    "导演工作台.md": ("0. 覆盖账本", "1. 项目卡", "2. 导演室", "3. 编剧室", "4. 制片/约束室", "5. 资产圣经",
                 "6. 场景与分镜板", "7. Animatic 节奏检查", "8. 生成与后期交接包", "9. 未覆盖 / 待查证 / 下一步"),
    "导演访谈.md": ("适用范围", "已确认决定及理由", "待定方案", "下次接续点"),
    "导演方案.md": ("适用范围", "观众与叙事", "表演与视听", "分镜与资产要求", "待定事项"),
}
VIDEO = ("一、生成任务", "二、视觉风格", "三、主要主体", "四、场景状态", "五、情绪目标", "六、分段脚本", "【负面提示词】")
BOARD = ("时间", "景别/机位", "摄影机", "画面与动作", "台词/声音")


def ordered(actual, expected, label):
    for i in range(max(len(actual), len(expected))):
        want = expected[i] if i < len(expected) else "（结束）"
        got = actual[i] if i < len(actual) else "（缺失）"
        require(want == got, f"{label}第 {i+1} 项应为「{want}」，实际为「{got}」")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def fields(block, names):
    rows = re.findall(r"^-\s*([^：:\n]+)[：:]\s*([^\n]+)$", block, re.M)
    required = [(k, v.strip()) for k, v in rows if k in names]
    ordered([k for k, _ in required], names, "字段")
    require(all(v for _, v in required), "字段值为空")
    return dict(required)


def check_shot_fields(header, lines):
    label = f"分段脚本 {header}"
    rows = []
    for line in lines:
        field = re.fullmatch(r"(画面|台词|表达情绪|声音)[：:](.*)", line)
        if field:
            name, value = field.groups()
            require(value.strip(), f"{label}：「{name}」为空")
            rows.append((name, value.strip()))
        elif not rows or rows[-1][0] != "声音":
            raise ValueError(f"{label}：预期独立的画面、台词、表达情绪或声音字段，实际为「{line}」")
    dialogue = [value for name, value in rows if name == "台词"]
    require(dialogue, f"{label}：缺少「台词」，无对白时写「台词：无」")
    expected = ["画面"]
    for value in dialogue:
        expected.append("台词")
        if value != "无":
            expected.append("表达情绪")
        else:
            require(len(dialogue) == 1, f"{label}：「台词：无」不能与其他台词并列")
    expected.append("声音")
    ordered([name for name, _ in rows], expected, label)


def check_video_master(body, *, shot_fields=True):
    lines = [line.strip() for line in body.splitlines() if line.strip()]
    headings = [line.lstrip("#").strip() for line in lines]
    indices = [i for i, line in enumerate(headings) if line in VIDEO or re.match(r"^[一二三四五六七八九十]+、", line)]
    ordered([headings[i] for i in indices], VIDEO, "视频提示词模块")
    require(all(b-a > 1 for a, b in zip(indices, indices[1:] + [len(lines)])), "片段模块缺正文")
    if not shot_fields:
        return

    script = lines[indices[-2]+1:indices[-1]]
    starts = [i for i, line in enumerate(script) if line.strip("*").startswith("[")]
    require(starts and starts[0] == 0, "分段脚本须从 [起止秒点｜景别与机位｜摄影机运动与落点] 开始")
    time = r"(?:\d+:)?\d+(?:\.\d+)?\s*(?:秒|s)?"
    for start, stop in zip(starts, starts[1:] + [len(script)]):
        header = script[start].strip("*")
        parts = re.fullmatch(r"\[([^｜|]+)[｜|]([^｜|]+)[｜|]([^｜|]+)\]", header)
        require(parts and all(p.strip() for p in parts.groups()),
                f"镜头标题须保留起止秒点、景别与机位、摄影机运动与落点：{header}")
        require(re.fullmatch(rf"{time}\s*[-–—~～至]\s*{time}", parts[1].strip()),
                f"镜头标题缺少有效起止秒点：{header}")
        check_shot_fields(header, script[start+1:stop])


def check_cut(body, lookup):
    blocks = re.split(r"^##\s+", body, flags=re.M)
    fields(blocks[0], ("成片目标时长", "画幅与帧率", "交付响度", "字幕"))
    require(len(blocks) > 1, "剪辑单缺少 CUT 段落")
    ids = set()
    for block in blocks[1:]:
        title = re.match(r"(CUT-(?:EP\d+-)?\d+)\s*·\s*\S", block)
        require(title and title[1] not in ids, "剪辑段标题错误或编号重复")
        ids.add(title[1])
        # A multi-line subtitle cue occupies the same slot as the single subtitle field.
        canonical = re.sub(r"(?m)^- 字幕\s+1([：:])", r"- 字幕\1", block)
        values = fields(canonical, ("来源", "入点", "出点", "时长", "取舍", "声音", "字幕"))
        source = values["来源"].partition(" · ")[2]
        require(source, "来源须为镜头号 · 项目相对路径")
        lookup(source)


def check_asset_path(ref, rel):
    require(isinstance(ref, str) and ref.strip() and ref != str(rel) and ref == Path(ref).as_posix()
            and not Path(ref).is_absolute() and Path(ref).parts
            and not any(part.startswith(".") for part in Path(ref).parts), "资产文件或来源路径错误")


def check_source(data, rel, lookup, require_source):
    if "source" not in data:
        # Old contracts can still be read, and text-only designs have no material yet.
        require(not require_source or not (data.get("files") or data.get("reference_images")),
                "有实际素材的新建或修订资产须填写 source，提取素材请注明原始文件")
        return None, set()
    source = data["source"]
    require(isinstance(source, dict), "source 须为对象")
    kind = source.get("type")
    require(isinstance(kind, str) and kind in SOURCE_TYPES, "资产 source.type 无效")
    require("file" not in source or "files" not in source, "source.file 和 source.files 只能选一项")
    refs = [source["file"]] if "file" in source else source.get("files", [])
    require(isinstance(refs, list), "source.files 须为数组")
    if kind in ORIGINAL_SOURCES or kind == "extracted":
        require(refs, "直接引用或提取加工的资产须填写 source.file 或 source.files")
    if "description" in source:
        require(isinstance(source["description"], str) and source["description"].strip(), "来源说明不能为空")
    for ref in refs:
        check_asset_path(ref, rel)
        if kind in ORIGINAL_SOURCES:
            require(ref.startswith("输入/"), "用户、客户和外部原件应存入输入目录")
        else:
            require(ref not in data.get("files", []), "加工前的来源和输出文件不能相同")
        lookup(ref)
    return kind, set(refs)


def check_asset(path, lookup, body, rel, *, require_source=False):
    data = json.loads(body)
    require(isinstance(data, dict), "资产 JSON 须为对象")
    if path.name == "资产登记.json":
        require(str(rel) == "设定集/资产登记.json", "资产登记须位于设定集根目录")
        rows = data.get("assets")
        require(isinstance(rows, list), "资产登记缺少 assets 数组")
        ids = set()
        for row in rows:
            require(isinstance(row, dict) and row.get("asset_id") and row["asset_id"] not in ids, "无效或重复资产编号")
            ids.add(row["asset_id"])
            contract = lookup(row.get("contract", ""))
            require(contract.name == "资产设定.json", "采用版本须指向资产合同")
            raw = contract.read_text(encoding="utf-8")
            check_asset(contract, lookup, raw, Path(row["contract"]))
            checked = json.loads(raw)
            require(row["asset_id"] == checked["asset_id"] and row.get("version") == checked["version"], "采用版本与合同不符")
            require(row.get("reference_images") or row.get("files"), "采用版本须指定实际图片或文件")
            for field in ("reference_images", "files"):
                refs = row.get(field, [])
                require(isinstance(refs, list) and set(refs).issubset(checked.get(field, [])), "采用文件与合同不符")
                for ref in refs:
                    lookup(ref)
        return
    common = ("asset_id", "asset_type", "version", "status", "reference_images", "locked_features",
              "design_basis", "material_keywords", "state_contract", "source_skill", "quality_check")
    extra = {"character": ("required_views", "view_coverage"), "scene": ("spatial_contract",), "prop": ()}
    kind = data.get("asset_type")
    require(isinstance(kind, str) and (kind in ASSETS or re.fullmatch(r"x-[a-z][a-z0-9-]*", kind)), "资产类型错误")
    category = ASSETS.get(kind, data.get("category"))
    require(len(rel.parts) == 4 and not any(x.startswith(".") for x in rel.parts) and rel.parts[0] == "设定集" and
            (rel.parts[1] == category or (kind == "character" and rel.parts[1] == "角色")), "资产类型与目录不符")
    if kind not in ASSETS:
        require(category not in {*ASSETS.values(), "角色", "风格样张", "视觉风格样张"} and "·" not in category
                and not category.startswith("."), "请为扩展资产指定独立分类目录")
    if kind not in extra:
        common = ("asset_id", "name", "version", "status", "reference_images", "files", "quality_check")
    missing = [k for k in common + extra.get(kind, ()) if k not in data]
    require(not missing, "资产合同缺字段：" + "、".join(missing))
    for field in ("asset_id", "version", "status", "name"):
        if field in data:
            require(isinstance(data[field], str) and data[field].strip(), f"资产 {field} 不能为空")
    source_type, originals = check_source(data, rel, lookup, require_source)
    for field in ("reference_images", "files"):
        refs = data.get(field, [])
        require(isinstance(refs, list), f"{field} 须为数组")
        for ref in refs:
            check_asset_path(ref, rel)
            if field == "files":
                issue = asset_file_issue(ref, source_type, originals)
                require(not issue, f"{ref}：{issue}")
            target = lookup(ref)
            if field == "reference_images":
                require(target.suffix.lower() in IMAGES, "非图片素材请写入 files")


def plan_context(base, text, plan):
    board = views.parse_studio_board(text, strict=True)
    links = views.production_links(plan, board, base)
    # The dashboard card displays only the first panel. Review every occurrence.
    for page in plan.get("boards", []):
        for i, value in enumerate(page["cells"], 1):
            if value is not None:
                links[views.shot_key(str(value))]["panel"].setdefault("cells", []).append(i)
    return board["shots"], links


def check_plan(rel, lookup, body):
    require(re.fullmatch(r"影片/(?:EP[0-9]{3,}/)?制作计划.json", str(rel)), "制作计划须放本片目录")
    board = lookup(str(rel.parent / "分镜.md"))
    shots, links = plan_context(rel.parent.as_posix(), board.read_text(encoding="utf-8"), json.loads(body))
    for link in links.values():
        for contract in link["assets"]:
            path = lookup(contract)
            check_asset(path, lookup, path.read_text(encoding="utf-8"), Path(contract))
        if "reference" in link:
            lookup(link["reference"])
        if "panel" in link:
            lookup(link["panel"]["path"])
    return shots, links


def local_links(body):
    for link in re.findall(r"\[[^\]\n]*\]\((<[^>\n]+>|[^)\n]+)\)", body):
        target = urlsplit(link.strip("<>"))
        if not target.scheme and not target.netloc and target.path:
            yield link, unquote(target.path)


def check_document(root, path, lookup, body=None, *, require_source=False):
    candidate = body is not None
    rel = path.relative_to(root)
    if rel.parts[0] == "输入":
        return
    issue = routing_issue(rel)
    require(not issue, issue)
    if path.name == "制作计划.json":
        return check_plan(rel, lookup, body if candidate else path.read_text(encoding="utf-8"))
    if path.name in ("资产登记.json", "资产设定.json"):
        check_asset(path, lookup, body if body is not None else path.read_text(encoding="utf-8"), rel,
                    require_source=candidate or require_source)
    if path.suffix.lower() != ".md":
        return
    if body is None:
        body = path.read_text(encoding="utf-8")
    require(body.strip(), "文档为空")
    if path.name in HEADINGS:
        heads = tuple(re.findall(r"^## (.+?)\s*$", body, re.M))
        ordered(heads, HEADINGS[path.name], "二级标题")
    if path.name == "导演访谈.md":
        require(re.search(r"^# 导演访谈\s*$", body, re.M), "需使用一级标题「导演访谈」")
    if path.name == "分镜.md":
        lines = body.splitlines()
        tables = []
        count = 0
        for i in range(1, len(lines)):
            if re.fullmatch(r"\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*", lines[i]):
                cells = tuple(x.strip().replace("／", "/") for x in lines[i-1].strip().strip("|").split("|"))
                tables.append(cells)
                require(i+1 < len(lines) and "|" in lines[i+1], "分镜表缺少镜头")
                for row in lines[i+1:]:
                    if "|" not in row:
                        break
                    count += 1
                    columns = re.split(r"(?<!\\)\|", row.strip().strip("|"))
                    require(len(columns) == len(BOARD) and all(c.strip() for c in columns),
                            "每镜须填写时间、景别/机位、摄影机、画面与动作、台词/声音五格")
        require(tables, "分镜缺少五列表格")
        for header in tables:
            ordered(header, BOARD, "分镜表头")
        parsed = views.parse_studio_board(body, strict=True)
        require(len(parsed["shots"]) == count, "工作台识别的镜头数量与分镜行数不符")
    if path.parent.name == "视频提示词":
        check_video_master(body, shot_fields=candidate)
    if path.name == "剪辑单.md":
        check_cut(body, lookup)
    for link, target in local_links(body):
        destination = path.parent / target
        require(destination.resolve().is_relative_to(root), "链接超出项目：" + link)
        require(destination.is_file() or destination.is_dir(), "链接不存在：" + link)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("用法：formats.py <六模块母稿文件或 ->")
    try:
        draft = sys.stdin.read() if sys.argv[1] == "-" else Path(sys.argv[1]).read_text(encoding="utf-8")
        check_video_master(draft)
    except (ValueError, OSError) as error:
        sys.exit(str(error))
