"""Read shot context and flag changes for editorial review. No media interpretation."""
import hashlib
import json
from pathlib import Path
import re

if __package__:
    from .formats import local_links, plan_context
    from .studio_rules import views
else:
    from formats import local_links, plan_context
    from studio_rules import views


def shot_label(value):
    key = views.shot_key(value)
    if not key or key.isdigit():
        return key.zfill(2) if key else ""
    return key[:-1].zfill(2) + key[-1]


def shot_context(sources, requested, local_path):
    bases = {m[1] for name in sources if (m := re.match(r"^(影片(?:/EP\d+)?)/", name))}
    if len(bases) != 1:
        raise ValueError("--shot 需要同一部影片下的查询起点，共用资产请同时传入本片分镜路径")
    base = bases.pop()
    text = local_path(f"{base}/分镜.md").read_text(encoding="utf-8")
    path = local_path(f"{base}/制作计划.json")
    if path.is_file():
        shots, links = plan_context(base, text, json.loads(path.read_text(encoding="utf-8")))
    else:
        shots, links = views.parse_studio_board(text, strict=True)["shots"], {}
    keys = {views.shot_key(value) for value in requested}
    result = {}
    for i, shot in enumerate(shots):
        key = views.shot_key(shot["n"])
        if key not in keys:
            continue
        result[shot_label(key)] = {
            "scene": shot["sceneKey"],
            "previous": shot_label(shots[i - 1]["n"]) if i else None,
            "next": shot_label(shots[i + 1]["n"]) if i + 1 < len(shots) else None,
            "production": links.get(key, {}),
        }
    if len(result) != len(keys):
        raise ValueError(f"请核对 {base}/分镜.md 中的镜号：{'、'.join(requested)}")
    return {"film": base, "shots": result}


def fingerprint(value):
    data = json.dumps(value, ensure_ascii=False, sort_keys=True).encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def record_previews(record, previous, context, reviewed):
    """Compare per-shot text and selected media across registrations, including in-place edits."""
    shots, links = context
    snapshots = {}
    pending = dict(previous.get("review", {}))
    for shot in shots:
        key = views.shot_key(shot["n"])
        link = links.get(key, {})
        panel = link.get("panel", {})
        images = [path for path in (panel.get("path"), link.get("reference")) if path]
        if images:
            text = [shot[field] for field in ("sceneKey", "sec", "framing", "move", "action", "sound")]
            media = [panel, [(path, record["refs"][path]) for path in images]]
            label = shot_label(key)
            snapshots[label] = {"text": fingerprint(text), "media": fingerprint(media)}
            if previous and "previews" not in previous and any(
                    previous["refs"].get(path) != record["refs"][path] for path in images):
                pending[label] = "旧项目预览已变，核对对应分镜"

    # Existing projects have no per-shot history until their first registration with this version.
    old = previous.get("previews", {})
    for key in old.keys() | snapshots.keys():
        if key not in snapshots:
            pending[key] = "已移除预览或镜头，核对原镜映射"
        elif key not in old:
            if "previews" in previous:
                pending[key] = "新增预览，核对对应分镜"
        elif old[key] != snapshots[key]:
            if old[key]["text"] == snapshots[key]["text"]:
                pending[key] = "画格或单镜图已变，分镜文字未变"
            elif old[key]["media"] == snapshots[key]["media"]:
                pending[key] = "分镜文字已变，预览未变"
            else:
                pending[key] = "图文均已变，核对连戏和下游引用"
    for value in reviewed:
        key = shot_label(value)
        if key not in pending and key not in snapshots:
            raise ValueError(f"未找到待复核镜头或预览：{value}")
        pending.pop(key, None)
    record["previews"] = snapshots
    record["review"] = dict(sorted(pending.items()))


def review_items(records):
    return {name: row["review"] for name, row in records.items() if row.get("review")}


def is_prompt(name):
    return bool(re.fullmatch(r"影片/(?:EP\d+/)?(?:视频提示词|配乐提示词|视频提示词/(?:模型投送稿/)?[^/]+)\.md", name))


def preview_ref_warnings(root, records, local_path):
    """Flag version drift only for an explicit link and an older/different registered slot."""
    warnings = {}
    for name, row in records.items():
        if not re.fullmatch(r"影片/(?:EP\d+/)?分镜\.md", name):
            continue
        try:
            path = local_path(name)
            body = path.read_text(encoding="utf-8")
            refs = row.get("refs", {})
            for _, target in local_links(body):
                linked = (path.parent / target).resolve().relative_to(root).as_posix()
                if linked in refs or not linked.startswith(f"{Path(name).parent}/制作成果/"):
                    continue
                match = re.fullmatch(r"(.+/(?:故事板|分镜参考图)/.+)_v\d+(\.\w+)", linked, re.I)
                if match:
                    slot = re.escape(match[1]) + r"_v\d+" + re.escape(match[2])
                    others = sorted(ref for ref in refs if re.fullmatch(slot, ref, re.I))
                    if others:
                        warnings.setdefault(name, {})[linked] = others
        except (ValueError, OSError, RuntimeError):
            # Missing files and invalid links are already reported by check_document.
            continue
    return warnings
