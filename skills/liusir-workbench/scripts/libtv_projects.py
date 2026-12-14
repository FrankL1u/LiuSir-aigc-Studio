"""LibTV project metadata only. Opening a dashboard never contacts LibTV."""
from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
import threading
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT.parent / "liusir-libtv-production/scripts" if (ROOT / "SKILL.md").is_file() else ROOT / "libtv"
_login_lock = threading.Lock()


class LoginRequired(ValueError):
    pass


def browser_login():
    if not _login_lock.acquire(blocking=False):
        raise ValueError("已有 LibTV 登录页正在等待授权，请先完成该页的登录。")
    try:
        run("bash", str(TOOLS / "ensure-cli.sh"), "--ensure")
        run(sys.executable, "-B", str(TOOLS / "canvas_cli.py"), "login", "web", "--open", timeout=300)
    finally:
        _login_lock.release()


def run(*args, timeout=90):
    if not TOOLS.is_dir():
        raise ValueError("当前工作台未包含 LibTV 工具，请通过完整工作室使用画布功能。")
    result = subprocess.run(args, cwd=TOOLS, stdin=subprocess.DEVNULL, capture_output=True,
                            text=True, timeout=timeout)
    if result.returncode:
        message = result.stderr.lower()
        if any(word in message for word in ("10001", "未授权", "未登录", "登录过期", "unauthorized")):
            raise LoginRequired("请点击「登录 LibTV」，在官方页面完成授权。")
        raise ValueError("LibTV 操作失败，请检查网络和 CLI 连接后重试。")
    return result.stdout


def call(*args):
    return json.loads(run(sys.executable, "-B", str(TOOLS / "canvas_cli.py"), *args))


def read_info(records, filename):
    workspace = records.get("workspace", {})
    wid = workspace.get("workspaceId")
    canvases = []
    for key, value in records.items():
        if not key.startswith("canvas/") or not isinstance(value, dict):
            continue
        cid = value.get("projectUuid") or value.get("uuid")
        if cid:
            params = {"spaceId": wid, "projectId": cid} if wid else {"projectId": cid}
            canvases.append({"name": value.get("name") or key[7:], "uuid": cid,
                             "url": "https://www.liblib.tv/canvas?" + urlencode(params)})
    return {"ready": bool(canvases), "workspaceId": wid, "name": workspace.get("name", ""),
            "canvases": canvases, "recordPath": str(filename)}


def remote_name(row):
    return row.get("name") or row.get("projectName") or row.get("title") or ""


def list_remote(command, args, name=None):
    field = "folders" if command == "workspace" else "projectMetaList"
    filters = ["--name", name] if name else []
    rows = []
    page = 1
    while True:
        data = call(command, "list", *args, *filters, "--page", str(page), "--page-size", "50")
        if field not in data or not isinstance(data[field], (list, type(None))):
            raise ValueError("无法识别 LibTV 项目列表，请检查 CLI 版本。")
        batch = data[field] or []
        rows.extend(batch)
        if len(batch) < 50 or (data.get("total") is not None and page * 50 >= int(data["total"])):
            return rows
        page += 1


def choose(rows, name, *, single_film=False):
    matches = [r for r in rows if remote_name(r) == name]
    if len(matches) == 1:
        return matches[0]
    if single_film and len(rows) == 1:
        return rows[0]
    if matches or (single_film and rows):
        names = "、".join(remote_name(r) for r in (matches or rows)[:5])
        raise ValueError(f"已找到多个可能的 LibTV 记录（{names}）。请用画布制作 Skill 关联指定的画布链接。")
    return None


def save_canvas(save, episode, title, wid, cid, **metadata):
    if not isinstance(cid, str) or not cid.strip():
        raise ValueError("LibTV 未返回可用的画布 ID，请先核对已有画布。")
    params = {"spaceId": wid, "projectId": cid} if wid else {"projectId": cid}
    url = "https://www.liblib.tv/canvas?" + urlencode(params)
    save("canvas/" + episode, {"name": title, "projectUuid": cid, "workspaceId": wid,
                               "url": url, **metadata})


def initialize(records, save, title, episode, binding=None, create=False):
    workspace = records.get("workspace", {})
    wid = workspace.get("workspaceId")
    if binding:
        previous = binding.get("workspaceId")
        if wid and previous and str(wid) != str(previous):
            raise ValueError("旧画布和当前登记属于不同项目，请核对 LibTV 链接后再关联。")
        wid = previous or wid
        if wid and not workspace:
            save("workspace", {"name": title, "workspaceId": wid, "source": binding["source"]})
        save_canvas(save, episode, binding.get("name") or "原制作画布", wid, binding["projectUuid"],
                    source=binding["source"])
        return
    run("bash", str(TOOLS / "ensure-cli.sh"), "--ensure")
    auth = call("status").get("auth", {})
    if not auth.get("loggedIn"):
        raise LoginRequired("请点击「登录 LibTV」，在官方页面完成授权。")
    team = str(workspace.get("teamId") if workspace.get("teamId") is not None else auth.get("activeTeamId") or 0)
    scope = ["--team-id", team]
    canvas_name = title if episode == "film" else f"{title} · {episode}"
    if not wid:
        match = choose(list_remote("workspace", scope, title), title)
        if match is None:
            # A canvas may have its own title or live outside a named workspace.
            existing = choose(list_remote("project", scope, canvas_name), canvas_name)
            if existing:
                parent = existing.get("workspaceId") or existing.get("folderId")
                if parent:
                    save("workspace", {"name": title, "workspaceId": parent, "teamId": team})
                save_canvas(save, episode, remote_name(existing), parent,
                            existing.get("uuid") or existing.get("projectUuid"))
                return
            if not create:
                return "项目和画布"
        result = match if match is not None else call("workspace", "create", *scope, "--", title)
        wid = result.get("workspaceId") or result.get("id")
        if not str(wid).isdigit() or int(wid) <= 0:
            raise ValueError("LibTV 未返回可用的项目 ID，请重试以核对已有项目。")
        save("workspace", {"name": title, "workspaceId": wid, "teamId": team})
    target = [*scope, "-w", str(wid)]
    rows = list_remote("project", target)
    match = choose(rows, canvas_name, single_film=episode == "film")
    if not match and not create:
        return "画布"
    result = match if match is not None else call("project", "create", *target, "--", canvas_name)
    save_canvas(save, episode, remote_name(result) or canvas_name, wid,
                result.get("uuid") or result.get("projectUuid"))
