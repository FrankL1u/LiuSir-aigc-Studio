#!/usr/bin/env python3
"""A loopback-only HTTP dashboard for short-drama project text files."""

from __future__ import annotations

import argparse
import contextlib
import errno
import hmac
import hashlib
import importlib.util
import ipaddress
import json
import os
import re
import secrets
import signal
import stat
import subprocess
import sys
import threading
import time
import uuid
import webbrowser
from collections.abc import Iterator, Mapping
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path, PurePosixPath
from types import ModuleType
from typing import Any, BinaryIO, Union
from urllib.parse import parse_qs, quote, unquote, urlencode, urlsplit


# Creators run these scripts on whatever interpreter their machine provides, so
# an unsupported version must say so instead of failing inside an import.
MINIMUM_PYTHON = (3, 9)
if sys.version_info < MINIMUM_PYTHON:
    raise SystemExit(
        "liusir-workbench needs Python {}.{} or newer; this interpreter is {}.{}".format(
            *MINIMUM_PYTHON, sys.version_info.major, sys.version_info.minor
        )
    )

TEXT_EXTENSIONS = frozenset({".md", ".json", ".jsonl", ".txt", ".srt", ".ass"})
STUDIO_TEXT_EXTENSIONS = TEXT_EXTENSIONS | {".tsv", ".csv", ".vtt"}
STUDIO_FOLDERS = {"输入", "项目开发", "设定集", "影片", "创作者决策", "审查", "交付"}


def studio_content_path(parts: tuple[str, ...]) -> bool:
    """Only list creator-facing material under the project's content folders."""
    return bool(parts and parts[0] in STUDIO_FOLDERS and all(
        not part.startswith(".") and part.casefold() not in SKIPPED_DIRECTORIES
        for part in parts
    ))



MEDIA_EXTENSIONS = frozenset(
    {
        ".png",
        ".jpg",
        ".jpeg",
        ".webp",
        ".gif",
        ".mp4",
        ".m4v",
        ".webm",
        ".mov",
        ".wav",
        ".mp3",
        ".m4a",
        ".aac",
        ".flac",
        ".opus",
    }
)
MEDIA_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".flac": "audio/flac",
    ".opus": "audio/ogg",
}
DEFAULT_MAX_DEPTH = 8
DEFAULT_MAX_NODES = 2_000
SKIPPED_DIRECTORIES = frozenset(
    {".git", "node_modules", ".venv", "__pycache__", ".short-drama", ".film-drama", ".liusir-dashboard"}
)
DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024
DEFAULT_MAX_MEDIA_BYTES = 256 * 1024 * 1024
MAX_JSON_EXPANSION = 6
REQUEST_OVERHEAD_BYTES = 64 * 1024
SKILL_ROOT = Path(__file__).resolve().parents[1]
SESSION_SCHEMA = "1.0"
SESSION_RELATIVE = PurePosixPath(".liusir-dashboard/dashboard.json")
SESSION_LOCK_SUFFIX = ".lock"
DETACH_TIMEOUT_SECONDS = 20.0
STOP_TIMEOUT_SECONDS = 10.0
STATIC_ROOT = SKILL_ROOT / "assets/dashboard"

# Windows opens files in text mode unless told otherwise, which would rewrite
# every newline and break the SHA-256 versions the editor round-trips on.
BINARY = getattr(os, "O_BINARY", 0)
NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
# POSIX pins directories by descriptor, which makes traversal free of races by
# construction. Everywhere else the same guarantee is approximated by checking
# each component and re-checking identity; see ``_PathDirectory``.
SECURE_DIR_FD = (
    os.name != "nt"
    and bool(getattr(os, "O_DIRECTORY", 0))
    and bool(NOFOLLOW)
    and os.open in os.supports_dir_fd
)
# Windows refuses to replace a file another process still holds open, and an
# editor or a search indexer is enough to hold one for a moment.
REPLACE_ATTEMPTS = 6


class DashboardError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def _is_loopback(host: str) -> bool:
    if host.casefold() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def load_project_tool(root: Path) -> ModuleType:
    """Dynamically load the suite's canonical project status implementation."""
    root = root.resolve()
    installed_script = root / "scripts/project_tool.py"
    repository_script = root / "skills/liusir-workbench/scripts/project_tool.py"
    script = installed_script if installed_script.is_file() else repository_script
    spec = importlib.util.spec_from_file_location("dashboard_project_tool", script)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load project tool: {script}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_views(name: str = "creator_views") -> ModuleType:
    """Load the document readers that ship beside this server."""
    script = Path(__file__).resolve().with_name(name + ".py")
    spec = importlib.util.spec_from_file_location("dashboard_" + name, script)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load creator views: {script}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


views = load_views()
libtv = load_views("libtv_projects")
# Both spellings of each root a project may use; project_tool.py's
# CANONICAL_ROOTS and LEGACY_ROOTS.
EPISODE_ROOTS = ("剧集", "episodes")
REVIEW_ROOTS = ("审查", "reviews")
# A v0.5 episode never holds the five documents and is never migrated in place.
LEGACY_EPISODE_FILES = frozenset(
    {
        "screenplay.md",
        "image-prompts.md",
        "keyframe-prompts.md",
        "video-prompts.md",
        "shots.jsonl",
        "keyframes.jsonl",
    }
)
MAX_SEARCH_QUERY = 80
# Only what a creator set about the project's shape; everything else in the
# status is lifecycle bookkeeping the dashboard does not show.
CREATOR_STATUS_FIELDS = ("title", "format", "rhythm_profile", "lifecycle")


def _version(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _validate_structured_text(path: PurePosixPath, content: str) -> None:
    suffix = path.suffix.casefold()
    if suffix == ".json":
        try:
            json.loads(content)
        except json.JSONDecodeError as exc:
            raise DashboardError(
                HTTPStatus.BAD_REQUEST,
                f"JSON is invalid at line {exc.lineno}, column {exc.colno}",
            ) from exc
        return
    if suffix != ".jsonl":
        return
    for line_number, line in enumerate(content.splitlines(), start=1):
        if not line.strip():
            continue
        try:
            json.loads(line)
        except json.JSONDecodeError as exc:
            raise DashboardError(
                HTTPStatus.BAD_REQUEST,
                f"JSONL line {line_number} is invalid at column {exc.colno}",
            ) from exc


def _is_link_or_reparse(details: os.stat_result) -> bool:
    """Say whether a stat result describes something that must not be traversed.

    ``S_ISLNK`` alone is not enough on Windows: junctions and every other
    reparse point redirect just as well, and need no privilege to create.
    """

    attributes = getattr(details, "st_file_attributes", 0)
    reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
    return stat.S_ISLNK(details.st_mode) or bool(attributes & reparse_flag)


def _entry_is_link(entry: os.DirEntry[str]) -> bool:
    try:
        if entry.is_symlink():
            return True
        if os.name != "nt":
            return False
        return _is_link_or_reparse(entry.stat(follow_symlinks=False))
    except OSError:
        return True


def _identity(details: os.stat_result) -> tuple[int, int]:
    return details.st_dev, details.st_ino


def _same_object(before: tuple[int, int], after: tuple[int, int]) -> bool:
    # A volume that reports no inode gives nothing to compare, so treat the
    # check as inapplicable there instead of failing every read on it.
    if not before[1] or not after[1]:
        return True
    return before == after


class _DescriptorDirectory:
    """A directory pinned by descriptor, the POSIX backend.

    Every operation names a file relative to a descriptor the request already
    holds, so the pin is the directory itself rather than a name that resolves
    to one, and nothing in between can be swapped mid-request.
    """

    __slots__ = ("_fd",)

    contract = (
        "project_status_at",
        "is_protected_project_text",
        "coordinated_project_text_edit_at",
        "project_path_lifecycle_at",
    )

    def __init__(self, descriptor: int) -> None:
        self._fd = descriptor

    @classmethod
    def open_root(cls, path: Path) -> _DescriptorDirectory:
        return cls(os.open(path, os.O_RDONLY | os.O_DIRECTORY | NOFOLLOW))

    def reopen(self) -> _DescriptorDirectory:
        # A directory cursor belongs to the open file description, so dup()
        # would still let concurrent requests advance one another's scan.
        # Opening "." gives every caller an independent description.
        return _DescriptorDirectory(
            os.open(".", os.O_RDONLY | os.O_DIRECTORY | NOFOLLOW, dir_fd=self._fd)
        )

    def child(self, name: str) -> _DescriptorDirectory:
        return _DescriptorDirectory(
            os.open(
                name, os.O_RDONLY | os.O_DIRECTORY | NOFOLLOW, dir_fd=self._fd
            )
        )

    def mkdir(self, name: str) -> None:
        os.mkdir(name, 0o700, dir_fd=self._fd)

    @contextlib.contextmanager
    def scandir(self) -> Iterator[Iterator[os.DirEntry[str]]]:
        with os.scandir(self._fd) as entries:
            yield entries

    def open_regular(self, name: str, flags: int, mode: int = 0o666) -> int:
        return os.open(name, flags | NOFOLLOW | BINARY, mode, dir_fd=self._fd)

    def replace(self, source: str, target: str) -> None:
        os.replace(source, target, src_dir_fd=self._fd, dst_dir_fd=self._fd)

    def unlink(self, name: str) -> None:
        os.unlink(name, dir_fd=self._fd)

    def sync(self) -> None:
        os.fsync(self._fd)

    def close(self) -> None:
        if self._fd >= 0:
            os.close(self._fd)
            self._fd = -1

    def status(self, tool: ModuleType, project_root: str) -> dict[str, Any]:
        result: dict[str, Any] = tool.project_status_at(
            self._fd, project_root=project_root
        )
        return result

    def lifecycle(self, tool: ModuleType, relative: str) -> dict[str, str] | None:
        result: dict[str, str] | None = tool.project_path_lifecycle_at(
            self._fd, relative
        )
        return result

    def coordinated_edit(
        self, tool: ModuleType, relative: str, expected_version: str
    ) -> Any:
        return tool.coordinated_project_text_edit_at(
            self._fd, relative, expected_version
        )


class _PathDirectory:
    """A directory pinned by verified path, for platforms without ``openat``.

    Windows cannot name a file relative to an open directory, so the guarantee
    is rebuilt from two checks: every component is inspected with ``os.lstat``,
    which never follows, and refused if it is a link or any other reparse
    point; then the pinned directory's identity is re-checked before each
    operation and an opened file's identity against what was inspected.

    This is weaker than a descriptor -- a swap timed between the two checks is
    not caught. It is the boundary this suite already accepts for Windows
    ``verify``, and the adversary it admits, a local process running as the
    creator, can open these files directly anyway.
    """

    __slots__ = ("_path", "_identity")

    contract = (
        "project_status_from_root",
        "is_protected_project_text",
        "coordinated_project_text_edit",
        "project_path_lifecycle",
    )

    def __init__(self, path: Path, identity: tuple[int, int]) -> None:
        self._path = path
        self._identity = identity

    @classmethod
    def open_root(cls, path: Path) -> _PathDirectory:
        details = os.lstat(path)
        if _is_link_or_reparse(details) or not stat.S_ISDIR(details.st_mode):
            raise OSError(
                errno.ENOTDIR, "not a plain directory", str(path)
            )
        return cls(path, _identity(details))

    def _pinned(self) -> Path:
        details = os.lstat(self._path)
        if _is_link_or_reparse(details) or not stat.S_ISDIR(details.st_mode):
            raise OSError(
                errno.ENOTDIR, "pinned directory is no longer a directory",
                str(self._path),
            )
        if not _same_object(self._identity, _identity(details)):
            raise OSError(
                errno.ENOENT, "pinned directory was replaced", str(self._path)
            )
        return self._path

    def reopen(self) -> _PathDirectory:
        return _PathDirectory(self._pinned(), self._identity)

    def child(self, name: str) -> _PathDirectory:
        return _PathDirectory.open_root(self._pinned() / name)

    def mkdir(self, name: str) -> None:
        (self._pinned() / name).mkdir(mode=0o700)

    @contextlib.contextmanager
    def scandir(self) -> Iterator[Iterator[os.DirEntry[str]]]:
        with os.scandir(self._pinned()) as entries:
            yield entries

    def open_regular(self, name: str, flags: int, mode: int = 0o666) -> int:
        target = self._pinned() / name
        expected: tuple[int, int] | None = None
        if not flags & os.O_CREAT:
            # O_CREAT|O_EXCL already refuses an existing name, so only an open
            # of something that must already be there needs inspecting first.
            details = os.lstat(target)
            if _is_link_or_reparse(details) or not stat.S_ISREG(details.st_mode):
                raise OSError(errno.EPERM, "not a plain file", str(target))
            expected = _identity(details)
        descriptor = os.open(target, flags | BINARY, mode)
        if expected is None:
            return descriptor
        try:
            if not _same_object(expected, _identity(os.fstat(descriptor))):
                raise OSError(
                    errno.ENOENT, "file was replaced while opening", str(target)
                )
        except BaseException:
            os.close(descriptor)
            raise
        return descriptor

    def replace(self, source: str, target: str) -> None:
        root = self._pinned()
        delay = 0.01
        for remaining in range(REPLACE_ATTEMPTS - 1, -1, -1):
            try:
                os.replace(root / source, root / target)
                return
            except PermissionError:
                if not remaining:
                    raise
                time.sleep(delay)
                delay *= 2

    def unlink(self, name: str) -> None:
        os.unlink(self._pinned() / name)

    def sync(self) -> None:
        # Windows has no directory handle to flush; the file itself was already
        # fsynced before the replace, which is the same guarantee the CLI makes.
        return None

    def close(self) -> None:
        return None

    def status(self, tool: ModuleType, project_root: str) -> dict[str, Any]:
        result: dict[str, Any] = tool.project_status_from_root(
            self._pinned(), project_root=project_root
        )
        return result

    def lifecycle(self, tool: ModuleType, relative: str) -> dict[str, str] | None:
        result: dict[str, str] | None = tool.project_path_lifecycle(
            self._pinned(), relative
        )
        return result

    def coordinated_edit(
        self, tool: ModuleType, relative: str, expected_version: str
    ) -> Any:
        return tool.coordinated_project_text_edit(
            self._pinned(), relative, expected_version
        )


Directory = Union[_DescriptorDirectory, _PathDirectory]


def directory_backend() -> type[_DescriptorDirectory] | type[_PathDirectory]:
    return _DescriptorDirectory if SECURE_DIR_FD else _PathDirectory


@contextlib.contextmanager
def _open_parent_directory(
    root: Directory, relative: PurePosixPath
) -> Iterator[tuple[Directory, str]]:
    current = root.reopen()
    try:
        for part in relative.parts[:-1]:
            child = current.child(part)
            current.close()
            current = child
        yield current, relative.name
    finally:
        current.close()


class ProjectStore:
    def __init__(
        self,
        workspace: Path,
        project_tool: ModuleType,
        *,
        max_depth: int = DEFAULT_MAX_DEPTH,
        max_nodes: int = DEFAULT_MAX_NODES,
        max_file_bytes: int = DEFAULT_MAX_FILE_BYTES,
        max_media_bytes: int = DEFAULT_MAX_MEDIA_BYTES,
    ) -> None:
        workspace = workspace.expanduser().resolve(strict=True)
        if not workspace.is_dir():
            raise NotADirectoryError(workspace)
        self.workspace = workspace
        self.project_tool = project_tool
        self.max_depth = max_depth
        self.max_nodes = max_nodes
        self.max_file_bytes = max_file_bytes
        self.max_media_bytes = max_media_bytes
        # JSON can encode one content byte as a six-byte ``\u00xx`` escape.
        # Size the transport envelope from the configured file limit so a
        # valid text file is never rejected only because of JSON escaping.
        self.max_request_bytes = (
            max_file_bytes * MAX_JSON_EXPANSION + REQUEST_OVERHEAD_BYTES
        )
        # Which four entry points this server invokes depends on how the
        # platform can pin a directory: by descriptor, or by verified path.
        self.backend = directory_backend()
        missing = [
            name
            for name in self.backend.contract
            if not callable(getattr(project_tool, name, None))
        ]
        if missing:
            raise RuntimeError(
                "project tool does not support the Dashboard contract: "
                + ", ".join(missing)
            )
        self._workspace = self.backend.open_root(workspace)
        self._write_lock = threading.Lock()

    def close(self) -> None:
        self._workspace.close()

    @staticmethod
    def _project_id(relative: str) -> str:
        return hashlib.sha256(relative.encode("utf-8")).hexdigest()[:20]

    @contextlib.contextmanager
    def _project_directory(self, path: Path) -> Iterator[Directory]:
        """Open a discovered or explicitly catalogued root without following links."""
        if path.is_absolute():
            current = self.backend.open_root(Path(path.anchor))
            parts = path.parts[1:]
        else:
            current = self._workspace.reopen()
            parts = path.parts
        try:
            for part in parts:
                child = current.child(part)
                current.close()
                current = child
            yield current
        finally:
            current.close()

    def discover(self) -> tuple[list[dict[str, Any]], list[str]]:
        projects: list[dict[str, Any]] = []
        warnings: list[str] = []
        nodes = 0
        depth_truncated = False
        node_truncated = False

        def add_project(directory, parts, entries, expected_id=None, catalog_path=None, display_title=None):
            files = {entry.name for entry in entries
                     if entry.is_file(follow_symlinks=False) and not _entry_is_link(entry)}
            for marker, kind in (("film-drama.json", "studio"), ("short-drama.json", "native")):
                if marker not in files or (catalog_path and catalog_path.is_absolute() and kind != "studio"):
                    continue
                relative = catalog_path.as_posix() if catalog_path is not None else "/".join(parts) or "."
                try:
                    raw, _mode = self._read_regular(directory, marker)
                    manifest = json.loads(raw.decode("utf-8"))
                    if not isinstance(manifest, dict):
                        raise ValueError("项目清单应为对象")
                except (DashboardError, OSError, ValueError) as exc:
                    warnings.append(f"无法读取 {relative}/{marker}：{exc}")
                    return True
                if expected_id is not None and manifest.get("project_id") != expected_id:
                    warnings.append(f"项目身份与清单不符：{relative}")
                    return True
                title = manifest.get("title")
                projects.append({
                    "id": self._project_id(relative), "path": relative, "kind": kind,
                    **({"cover": self._studio_cover(directory, manifest)} if kind == "studio" else {}),
                    **({"project_id": expected_id} if expected_id else {}),
                    **({"display_title": display_title} if display_title else {}),
                    "title": display_title or (title if isinstance(title, str) and title.strip() else (parts[-1] if parts else self.workspace.name)),
                })
                return True
            return False

        def walk(directory: Directory, parts: tuple[str, ...], depth: int) -> None:
            nonlocal depth_truncated, node_truncated, nodes
            if nodes >= self.max_nodes:
                return
            try:
                with directory.scandir() as iterator:
                    entries = sorted(iterator, key=lambda item: item.name.casefold())
            except OSError as exc:
                warnings.append(f"无法读取 {'/'.join(parts) or '.'}: {exc}")
                return
            if any(entry.name == "SKILL.md" and entry.is_file(follow_symlinks=False)
                   for entry in entries):
                return
            if add_project(directory, parts, entries):
                return
            for entry in entries:
                if (_entry_is_link(entry) or not entry.is_dir(follow_symlinks=False)
                        or entry.name.startswith(".") or entry.name.casefold() in SKIPPED_DIRECTORIES
                        or entry.name.casefold() in {"skills", "project-template"}):
                    continue
                if nodes >= self.max_nodes:
                    node_truncated = True
                    return
                nodes += 1
                if depth >= self.max_depth:
                    depth_truncated = True
                    continue
                try:
                    child = directory.child(entry.name)
                except OSError:
                    continue
                try:
                    walk(child, (*parts, entry.name), depth + 1)
                finally:
                    child.close()

        # Reopen rather than share: on POSIX a directory cursor belongs to the
        # open file description, so two concurrent discoveries walking one
        # handle would advance each other's scan.
        discovery = self._workspace.reopen()
        try:
            catalog_path = PurePosixPath(".liusir-dashboard/项目清单.json")
            try:
                with _open_parent_directory(discovery, catalog_path) as (parent, name):
                    raw, _ = self._read_regular(parent, name)
            except FileNotFoundError:
                walk(discovery, (), 0)
            else:
                catalog = json.loads(raw.decode("utf-8"))
                if not isinstance(catalog, dict) or not isinstance(catalog.get("projects"), list):
                    raise ValueError("项目清单需要 projects 列表")
                seen = set()
                for entry in catalog["projects"]:
                    if not isinstance(entry, dict) or not all(isinstance(entry.get(key), str)
                            and entry[key] for key in ("path", "project_id")):
                        raise ValueError("每条项目记录都需要 path 和 project_id")
                    path = Path(entry["path"])
                    if (not path.parts or ".." in path.parts or path == Path(path.anchor)
                            or (not path.is_absolute() and (path.drive or ":" in entry["path"] or "\\" in entry["path"]))):
                        warnings.append(f"无效的项目路径：{path}")
                        continue
                    display_title = entry.get("display_title")
                    display_title = display_title.strip() if isinstance(display_title, str) else None
                    if path in seen:
                        continue
                    seen.add(path)
                    try:
                        with self._project_directory(path) as directory:
                            with directory.scandir() as entries:
                                found = add_project(directory, path.parts, list(entries), entry["project_id"], path, display_title)
                            if not found:
                                warnings.append(f"找不到项目清单：{path}")
                    except OSError:
                        warnings.append(f"无法打开清单中的作品：{path}")
        except (ValueError, OSError, DashboardError) as exc:
            warnings.append(f"无法读取作品列表：{exc}")
        finally:
            discovery.close()
        if node_truncated:
            warnings.append(f"项目发现达到节点上限 {self.max_nodes}，结果已截断")
        if depth_truncated:
            warnings.append(f"项目发现达到深度上限 {self.max_depth}，更深目录已截断")
        return projects, warnings

    @contextlib.contextmanager
    def _pinned_project(self, project_id: str) -> Iterator[tuple[Directory, Path]]:
        """Pin the project root and report its creator-facing path.

        Every parent is opened from the pinned workspace with the backend's
        no-follow guarantee, so a directory swapped for a symlink mid-request
        fails instead of redirecting the operation. The yielded path is for
        display only — no caller reads through it.
        """

        selected = next(
            (item for item in self.discover()[0] if item["id"] == project_id), None
        )
        if selected is None:
            raise DashboardError(HTTPStatus.NOT_FOUND, "project not found")
        path = Path(selected["path"])
        marker = "film-drama.json" if selected["kind"] == "studio" else "short-drama.json"
        with contextlib.ExitStack() as stack:
            try:
                directory = stack.enter_context(self._project_directory(path))
                raw, _ = self._read_regular(directory, marker)
                if "project_id" in selected and json.loads(raw)["project_id"] != selected["project_id"]:
                    raise ValueError("project identity changed")
            except (OSError, ValueError, TypeError, KeyError) as exc:
                raise DashboardError(HTTPStatus.FORBIDDEN, "project root cannot be opened safely") from exc
            yield directory, self.workspace / path

    def status(self, project_id: str) -> dict[str, Any]:
        with self._pinned_project(project_id) as (directory, root):
            if self._is_studio(directory):
                raw, _mode = self._read_regular(directory, "film-drama.json")
                return json.loads(raw.decode("utf-8"))
            return directory.status(self.project_tool, str(root))

    def libtv_info(self, project_id: str, *, initialize: bool = False, episode: str = "", create: bool = False) -> dict[str, Any]:
        with self._pinned_project(project_id) as (directory, root), contextlib.ExitStack() as stack:
            studio = self._is_studio(directory)
            folder = ".film-drama" if studio else ".short-drama"
            filename = "libtv-sync.json"
            location = root / folder / filename
            if initialize:
                with contextlib.suppress(FileExistsError):
                    directory.mkdir(folder)
            try:
                state = directory.child(folder)
            except FileNotFoundError:
                return libtv.read_info({}, location)
            stack.callback(state.close)
            if initialize:
                fd = state.open_regular("libtv-sync.lock", os.O_RDWR | os.O_CREAT, 0o600)
                lock = stack.enter_context(os.fdopen(fd, "r+b"))
                if not _try_exclusive_lock(lock):
                    raise DashboardError(409, "该作品的 LibTV 登记正在更新，请稍后查看。")
            try:
                raw, mode = self._read_regular(state, filename)
                ledger = json.loads(raw)
                version = _version(raw)
            except FileNotFoundError:
                ledger, mode, version = {"version": 1, "records": {}}, 0o600, None
            if not isinstance(ledger, dict) or ledger.get("version") != 1 or not isinstance(ledger.get("records"), dict):
                raise DashboardError(409, "作品的 LibTV 登记格式无法识别。")
            records = ledger["records"]
            info = libtv.read_info(records, location)
            if not initialize or info["ready"]:
                return info

            def save(key, value):
                nonlocal version
                records[key] = value
                data = (json.dumps(ledger, ensure_ascii=False, indent=2) + "\n").encode()
                self._replace_text(state, filename, data, mode, version)
                version = _version(data)

            paths = self._episode_paths(directory)
            if episode and episode not in paths:
                raise DashboardError(400, "当前作品没有该分集。")
            selected = episode or next(iter(paths), "")
            unit = selected if selected and paths[selected] != "影片" else "film"
            config, _ = self._read_regular(directory, "film-drama.json" if studio else "short-drama.json")
            title = str(json.loads(config).get("title") or root.name)
            old_paths = ([".libtv/project.json", "输入/旧工程快照/.libtv/project.json"] if unit == "film"
                         else [paths[selected] + "/.libtv/project.json"])
            binding = None
            for old_path in old_paths:
                raw, problem = self._read_document(directory, old_path)
                if problem:
                    raise DashboardError(409, "旧 LibTV 登记无法读取，请先核对已有画布。")
                if raw is None:
                    continue
                old = json.loads(raw)
                if not isinstance(old, dict):
                    raise DashboardError(409, "旧 LibTV 登记格式无法识别。")
                cid = old.get("projectUuid")
                if cid and binding and cid != binding["projectUuid"]:
                    raise DashboardError(409, "工程目录与旧工程快照指向不同画布，请先核对链接。")
                if cid and binding is None:
                    binding = {**old, "source": old_path}
                if not cid and old.get("workspaceId") and not records.get("workspace"):
                    save("workspace", {"workspaceId": old["workspaceId"], "name": title, "source": old_path})
            missing = libtv.initialize(records, save, title, unit, binding, create=create)
            info = libtv.read_info(records, location)
            if missing:
                info["needsCreate"] = missing
            return info

    @staticmethod
    def _safe_relative(relative: str) -> PurePosixPath:
        raw = unquote(relative).replace("\\", "/")
        pure = PurePosixPath(raw)
        if (
            not raw
            or pure.is_absolute()
            or any(part in ("", ".", "..") for part in pure.parts)
        ):
            raise DashboardError(HTTPStatus.BAD_REQUEST, "unsafe project-relative path")
        # Run state and the dashboard session live here; no document may point the page at them.
        if any(part.casefold() in {".short-drama", ".film-drama", ".liusir-dashboard"} for part in pure.parts):
            raise DashboardError(HTTPStatus.FORBIDDEN, "internal project state is not shown")
        return pure

    @staticmethod
    def _is_studio(directory: Directory) -> bool:
        try:
            descriptor = directory.open_regular("film-drama.json", os.O_RDONLY)
        except FileNotFoundError:
            return False
        os.close(descriptor)
        return True

    def _native_only(self, directory: Directory) -> None:
        if self._is_studio(directory):
            raise DashboardError(HTTPStatus.FORBIDDEN, "工作室项目文件在工作台中只读")

    def _is_protected(self, relative: PurePosixPath) -> bool:
        return bool(
            self.project_tool.is_protected_project_text(relative.as_posix())
        )

    def _preview_revision(self, root: Directory) -> str:
        """Track creative files and the registry without reading their contents or render caches."""
        digest = hashlib.sha256()

        def scan(parent, parts):
            try:
                with parent.scandir() as entries:
                    for entry in sorted(entries, key=lambda item: item.name):
                        name = entry.name
                        path = (*parts, name)
                        if not parts and name not in (*STUDIO_FOLDERS, "film-drama.json", ".film-drama"):
                            continue
                        if parts == (".film-drama",):
                            if name != "state.json":
                                continue
                        elif name != ".film-drama" and not studio_content_path(path) and path != ("film-drama.json",):
                            continue
                        if _entry_is_link(entry):
                            continue
                        try:
                            if entry.is_dir(follow_symlinks=False):
                                if name in {"制作工程", "渲染缓存", "渲染序列", "缓存", "检查", "工程", "底图"}:
                                    continue
                                if parts and parts[-1] == "制作成果" and name not in {"故事板", "分镜参考图", "视频片段", "视频素材"}:
                                    continue
                                child = parent.child(name)
                                try:
                                    scan(child, path)
                                finally:
                                    child.close()
                            elif entry.is_file(follow_symlinks=False):
                                info = entry.stat(follow_symlinks=False)
                                digest.update(repr((path, info.st_mtime_ns, info.st_size, info.st_ino)).encode())
                        except OSError:
                            continue
            except OSError:
                return
        scan(root, ())
        return digest.hexdigest()

    def preview_revision(self, project_id: str) -> str:
        with self._pinned_project(project_id) as (directory, _root):
            return self._preview_revision(directory) if self._is_studio(directory) else ""

    def tree(self, project_id: str) -> dict[str, Any]:
        with self._pinned_project(project_id) as (directory, _root):
            return self._tree_from_root(directory)

    def _tree_from_root(self, directory: Directory) -> dict[str, Any]:
        nodes = 0
        warnings: list[str] = []
        depth_truncated = False
        node_truncated = False
        oversized_text = 0
        oversized_media = 0

        studio = self._is_studio(directory)
        text_extensions = STUDIO_TEXT_EXTENSIONS if studio else TEXT_EXTENSIONS
        revision = self._preview_revision(directory) if studio else None
        registry = None
        if studio:
            raw, problem = self._read_document(directory, ".film-drama/state.json")
            if raw is not None:
                try:
                    state = json.loads(raw)
                    config = json.loads(self._read_regular(directory, "film-drama.json")[0])
                    if isinstance(state, dict) and state.get("project_id") == config.get("project_id") and isinstance(state.get("artifacts"), dict):
                        registry = state["artifacts"]
                    else:
                        problem = True
                except (ValueError, OSError, DashboardError):
                    problem = True
            if problem:
                warnings.append("产物登记暂时无法读取，文件仍按实际目录列出。")


        def scan(
            parent: Directory, parts: tuple[str, ...], depth: int
        ) -> list[dict[str, Any]]:
            nonlocal depth_truncated, node_truncated, nodes
            nonlocal oversized_media, oversized_text
            children: list[dict[str, Any]] = []
            try:
                with parent.scandir() as iterator:
                    entries = sorted(
                        iterator,
                        key=lambda item: (
                            not item.is_dir(follow_symlinks=False),
                            item.name.casefold(),
                        ),
                    )
            except OSError as exc:
                warnings.append(f"无法读取 {'/'.join(parts) or '.'}: {exc}")
                return children
            for entry in entries:
                if _entry_is_link(entry):
                    continue
                if (
                    entry.is_dir(follow_symlinks=False)
                    and entry.name.casefold() in SKIPPED_DIRECTORIES
                ):
                    continue
                if studio and not studio_content_path((*parts, entry.name)):
                    continue
                relative = "/".join((*parts, entry.name))
                if parts == () and entry.name.casefold() == ".short-drama":
                    continue
                if not studio and nodes >= self.max_nodes:
                    node_truncated = True
                    break
                nodes += 1
                if entry.is_dir(follow_symlinks=False):
                    node: dict[str, Any] = {
                        "name": entry.name,
                        "path": relative,
                        "type": "directory",
                        "children": [],
                    }
                    if studio or depth < self.max_depth:
                        try:
                            child = parent.child(entry.name)
                        except OSError:
                            continue
                        try:
                            node["children"] = scan(
                                child, (*parts, entry.name), depth + 1
                            )
                        finally:
                            child.close()
                    else:
                        depth_truncated = True
                        node["truncated"] = True
                    children.append(node)
                    continue
                suffix = PurePosixPath(entry.name).suffix.casefold()
                if not entry.is_file(follow_symlinks=False):
                    continue
                if not studio and suffix not in text_extensions and suffix not in MEDIA_EXTENSIONS:
                    continue
                try:
                    info = entry.stat(follow_symlinks=False)
                    size = info.st_size
                except OSError:
                    continue
                kind = "text" if suffix in text_extensions else "media" if suffix in MEDIA_EXTENSIONS else "attachment"
                limit = self.max_file_bytes if kind == "text" else self.max_media_bytes
                oversized = kind != "attachment" and size > limit
                if oversized:
                    if kind == "text":
                        oversized_text += 1
                    else:
                        oversized_media += 1
                children.append(
                    {
                        "name": entry.name,
                        "path": relative,
                        "type": kind,
                        "size": size,
                        "oversize": oversized,
                        **({"modified": info.st_mtime_ns // 1000} if studio else {}),
                        **({"registered": relative in registry} if registry is not None else {}),
                        "writable": not studio and suffix in TEXT_EXTENSIONS
                        and not self._is_protected(PurePosixPath(relative)),
                    }
                )
            return children

        tree = scan(directory, (), 0)
        if node_truncated:
            warnings.append(f"文件树达到节点上限 {self.max_nodes}，结果已截断")
        if depth_truncated:
            warnings.append(f"文件树达到深度上限 {self.max_depth}，更深目录已截断")
        if oversized_text:
            warnings.append(
                f"{oversized_text} 个文本文件超过大小上限 {self.max_file_bytes} bytes，内容预览已禁用"
            )
        if oversized_media:
            warnings.append(
                f"{oversized_media} 个媒体文件超过大小上限 {self.max_media_bytes} bytes，媒体预览已禁用"
            )
        return {
            "tree": tree,
            "revision": revision,
            "warnings": warnings,
            "limits": {
                "depth": None if studio else self.max_depth,
                "nodes": None if studio else self.max_nodes,
                "fileBytes": self.max_file_bytes,
                "mediaBytes": self.max_media_bytes,
            },
        }

    def read_text(self, project_id: str, relative: str) -> dict[str, Any]:
        pure = self._safe_relative(relative)
        try:
            with self._pinned_project(project_id) as (directory, _root):
                studio = self._is_studio(directory)
                extensions = STUDIO_TEXT_EXTENSIONS if studio else TEXT_EXTENSIONS
                if pure.suffix.casefold() not in extensions:
                    raise DashboardError(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "unsupported text preview")
                with _open_parent_directory(directory, pure) as (parent, name):
                    data, _ = self._read_regular(parent, name)
                writable = not studio and not self._is_protected(pure)
        except OSError as exc:
            raise DashboardError(
                HTTPStatus.FORBIDDEN, "text file cannot be opened safely"
            ) from exc
        try:
            content = data.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise DashboardError(
                HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "text file must be UTF-8"
            ) from exc
        return {
            "path": pure.as_posix(),
            "content": content,
            "version": _version(data),
            "writable": writable,
        }

    def _read_regular(self, parent: Directory, name: str) -> tuple[bytes, int]:
        descriptor = parent.open_regular(name, os.O_RDONLY)
        try:
            details = os.fstat(descriptor)
            if not stat.S_ISREG(details.st_mode):
                raise DashboardError(HTTPStatus.BAD_REQUEST, "path is not a file")
            if details.st_size > self.max_file_bytes:
                raise DashboardError(
                    HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                    "file exceeds preview limit",
                )
            with os.fdopen(descriptor, "rb") as handle:
                descriptor = -1
                data = handle.read(self.max_file_bytes + 1)
            if len(data) > self.max_file_bytes:
                raise DashboardError(
                    HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                    "file exceeds preview limit",
                )
            return data, stat.S_IMODE(details.st_mode)
        finally:
            if descriptor >= 0:
                os.close(descriptor)

    def _replace_text(
        self,
        parent: Directory,
        name: str,
        encoded: bytes,
        mode: int,
        expected_version: str | None,
    ) -> None:
        temporary_name = f".{name}.{uuid.uuid4().hex}.tmp"
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
        descriptor = parent.open_regular(temporary_name, flags, mode)
        replaced = False
        try:
            with os.fdopen(descriptor, "wb") as handle:
                descriptor = -1
                handle.write(encoded)
                handle.flush()
                os.fsync(handle.fileno())
                # Windows has no fchmod, and its chmod only moves the read-only
                # bit; the mode the file already carries is the right one there.
                if hasattr(os, "fchmod"):
                    os.fchmod(handle.fileno(), mode)
            try:
                latest, _ = self._read_regular(parent, name)
                current_version = _version(latest)
            except FileNotFoundError:
                current_version = None
            if current_version != expected_version:
                raise DashboardError(
                    HTTPStatus.CONFLICT, "file changed since it was opened"
                )
            try:
                parent.replace(temporary_name, name)
            except PermissionError as exc:
                # Windows refuses the rename while anything else holds the
                # target open; elsewhere the same errno means the file is
                # write-protected. Neither is an unsafe path, so neither may
                # report as one.
                raise DashboardError(
                    HTTPStatus.CONFLICT, "file is locked or not writable"
                ) from exc
            replaced = True
            parent.sync()
        finally:
            if descriptor >= 0:
                os.close(descriptor)
            if not replaced:
                # Best effort: the save already failed, and a cleanup that
                # cannot run must not replace that error with its own.
                with contextlib.suppress(OSError):
                    parent.unlink(temporary_name)

    @contextlib.contextmanager
    def _coordinated_edit(
        self, directory: Directory, relative: PurePosixPath, expected_version: str
    ) -> Iterator[None]:
        self._native_only(directory)
        try:
            with directory.coordinated_edit(
                self.project_tool, relative.as_posix(), expected_version
            ):
                yield
        except Exception as exc:
            if exc.__class__.__name__ == "ProjectConflictError":
                raise DashboardError(HTTPStatus.CONFLICT, str(exc)) from exc
            if isinstance(exc, ValueError):
                raise DashboardError(
                    HTTPStatus.FORBIDDEN, "project path changed during the save"
                ) from exc
            if isinstance(exc, OSError):
                # Both backends refuse to take the project lock through a
                # redirected `.short-drama`. That is a refused path, not the
                # internal error it used to surface as.
                raise DashboardError(
                    HTTPStatus.FORBIDDEN, "text file cannot be replaced safely"
                ) from exc
            raise

    def write_text(
        self, project_id: str, relative: str, content: Any, expected_version: Any
    ) -> dict[str, Any]:
        pure = self._safe_relative(relative)
        if pure.suffix.casefold() not in TEXT_EXTENSIONS:
            raise DashboardError(
                HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "file type is not editable text"
            )
        if self._is_protected(pure):
            raise DashboardError(
                HTTPStatus.FORBIDDEN, "file is protected and read-only"
            )
        if not isinstance(content, str) or not isinstance(expected_version, str):
            raise DashboardError(
                HTTPStatus.BAD_REQUEST,
                "content and expectedVersion are required strings",
            )
        if re.fullmatch(r"[0-9a-f]{64}", expected_version) is None:
            raise DashboardError(
                HTTPStatus.BAD_REQUEST, "expectedVersion must be a SHA-256 digest"
            )
        encoded = content.encode("utf-8")
        if len(encoded) > self.max_file_bytes:
            raise DashboardError(
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "content exceeds file limit"
            )
        _validate_structured_text(pure, content)
        with (
            self._write_lock,
            self._pinned_project(project_id) as (directory, _root),
            self._coordinated_edit(directory, pure, expected_version),
        ):
            # The in-process lock and the project's file lock keep the version
            # check and atomic replace together. Pinned parents stop a
            # concurrent symlink swap from redirecting the write.
            try:
                with _open_parent_directory(directory, pure) as (parent, name):
                    current, mode = self._read_regular(parent, name)
                    if _version(current) != expected_version:
                        raise DashboardError(
                            HTTPStatus.CONFLICT,
                            "file changed since it was opened",
                        )
                    self._replace_text(
                        parent, name, encoded, mode, expected_version
                    )
            except OSError as exc:
                raise DashboardError(
                    HTTPStatus.FORBIDDEN, "text file cannot be replaced safely"
                ) from exc
        return {"path": pure.as_posix(), "version": _version(encoded), "saved": True}

    # -------------------------------------------------------------- views
    #
    # The endpoints below are read-only. They read through the same pinned,
    # no-follow directories as /api/file and /api/media, and hand the text to
    # creator_views.py, which parses with the checker's own patterns.

    def _read_document(
        self, directory: Directory, relative: str
    ) -> tuple[str | None, str | None]:
        """A document's text, or why it cannot be shown. Absent is (None, None)."""

        pure = PurePosixPath(relative)
        try:
            with _open_parent_directory(directory, pure) as (parent, name):
                data, _ = self._read_regular(parent, name)
        except (FileNotFoundError, NotADirectoryError):
            return None, None
        except DashboardError:
            return None, f"{pure.name} 太大，这里只能显示文件名。"
        except OSError:
            return None, f"{pure.name} 暂时无法安全打开。"
        try:
            return data.decode("utf-8"), None
        except UnicodeDecodeError:
            return None, f"{pure.name} 不是 UTF-8 文本。"

    def _studio_cover(self, directory: Directory, manifest: dict[str, Any]) -> str | None:
        path = manifest.get("cover")
        if not isinstance(path, str) or not path:
            return None
        pure = PurePosixPath(path)
        if (not studio_content_path(pure.parts) or pure.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp"}
                or not self._media_available(directory, path)):
            return None
        return path

    def _media_available(self, directory: Directory, relative: str) -> bool:
        try:
            pure = self._safe_relative(relative)
            handle, _, _ = self._open_media(directory, pure)
        except DashboardError:
            return False
        handle.close()
        return True

    @staticmethod
    def _names(directory: Directory) -> dict[str, str]:
        """Plain entries of one directory: name -> "dir" | "file". Links are skipped."""

        found: dict[str, str] = {}
        try:
            with directory.scandir() as iterator:
                for entry in iterator:
                    if _entry_is_link(entry):
                        continue
                    if entry.is_dir(follow_symlinks=False):
                        found[entry.name] = "dir"
                    elif entry.is_file(follow_symlinks=False):
                        found[entry.name] = "file"
        except OSError:
            return {}
        return found

    def _root_named(self, directory: Directory, candidates: tuple[str, ...]) -> str | None:
        names = self._names(directory)
        return next((name for name in candidates if names.get(name) == "dir"), None)

    def _folder_entries(self, directory: Directory, relative: str) -> dict[str, str]:
        try:
            with _open_parent_directory(directory, PurePosixPath(relative) / "_") as (folder, _):
                return self._names(folder)
        except (FileNotFoundError, NotADirectoryError):
            return {}

    def _episode_paths(self, directory: Directory) -> dict[str, str]:
        studio = self._is_studio(directory)
        root = self._root_named(directory, ("影片",) if studio else EPISODE_ROOTS)
        if root is None:
            return {}
        ids = [key for key, kind in self._folder_entries(directory, root).items()
               if kind == "dir" and views.EPISODE_ID_RE.fullmatch(key)]
        if studio and not ids:
            return {"EP001": root}
        return {key: f"{root}/{key}" for key in sorted(ids, key=lambda name: int(name[2:]))}

    def _legacy_episode(self, directory: Directory, base: str) -> bool:
        for name, kind in self._folder_entries(directory, base).items():
            if kind == "file" and name in LEGACY_EPISODE_FILES:
                return True
            if kind == "dir" and LEGACY_EPISODE_FILES.intersection(self._folder_entries(directory, f"{base}/{name}")):
                return True
        return False

    def _preview_docs(self, directory: Directory, base: str) -> dict:
        """Resolve versioned siblings for display only. Never move the production pointers."""
        previews = {}
        for folder, names in (
            ("设定集", ("视觉风格.md",)),
            (base, views.STUDIO_EPISODE_DOCS),
        ):
            try:
                with _open_parent_directory(directory, PurePosixPath(folder) / "_") as (parent, _):
                    with parent.scandir() as iterator:
                        entries = {}
                        for entry in iterator:
                            if entry.name.lower().endswith(".md") and entry.is_file(follow_symlinks=False) and not _entry_is_link(entry):
                                with contextlib.suppress(OSError):
                                    entries[entry.name] = entry.stat(follow_symlinks=False).st_mtime_ns
            except OSError:
                continue
            for name in names:
                pattern = views.studio_version_pattern(name)
                candidates = []
                for filename, modified in entries.items():
                    m = pattern.fullmatch(filename)
                    if not m or views.ARCHIVED.search(filename):
                        continue
                    candidates.append((tuple(map(int, m[1].split("."))), modified, filename, m[1]))
                if not candidates:
                    continue
                current = f"{folder}/{name}" if name in entries else None
                original = None
                if current:
                    text, _ = self._read_document(directory, current)
                    heading = (text or "").lstrip().partition("\n")[0]
                    match = re.search(r"(?<![A-Za-z])v(\d{1,8}(?:\.\d{1,8})*)", heading, re.I)
                    original = match[1] if match else None
                for version, modified, filename, label in sorted(candidates, reverse=True):
                    if current:
                        if original and version <= tuple(map(int, original.split("."))):
                            break
                        if not original and modified <= entries[name]:
                            continue
                    candidate = f"{folder}/{filename}"
                    text, problem = self._read_document(directory, candidate)
                    if problem or not text or not text.strip():
                        continue
                    key = views.SETTINGS if folder == "设定集" else name
                    previews[key] = {"path": candidate, "version": "v" + label, "base": current,
                                     "baseVersion": "v" + original if original else ""}
                    break
        return previews

    def _read_episode(
        self, directory: Directory, base: str, episode: str
    ) -> tuple[dict[str, Any], dict[str, str | None], list[str]]:
        studio = self._is_studio(directory)
        texts: dict[str, str | None] = {}
        paths: dict[str, str | None] = {}
        unreadable: list[str] = []
        previews = self._preview_docs(directory, base) if studio else {}
        for name in (*views.CREATOR_DOCUMENTS, views.CUT_LIST):
            relative = "设定集/视觉风格.md" if studio and name == views.SETTINGS else f"{base}/{name}"
            relative = previews.get(name, {}).get("path", relative)
            text, problem = self._read_document(directory, relative)
            texts[name] = text
            paths[name] = relative if text is not None or problem else None
            if problem:
                unreadable.append(problem)
        review_text: str | None = None
        paths["review"] = None
        review_root = self._root_named(directory, REVIEW_ROOTS)
        if review_root is not None:
            relative = f"{review_root}/{episode}-审查.md"
            review_text, problem = self._read_document(directory, relative)
            if review_text is not None or problem:
                paths["review"] = relative
            if problem:
                unreadable.append(problem)
        prompts = []
        if studio:
            files = self._folder_entries(directory, base)
            for name in ("剧本构思.md", "导演方案.md", "生成分组表.md", "配乐提示词.md", "制作计划.json"):
                if name in previews:
                    paths[name] = previews[name]["path"]
                elif files.get(name) == "file":
                    paths[name] = f"{base}/{name}"
            for subdir in ("视频提示词", "视频提示词/模型投送稿"):
                for name, kind in sorted(self._folder_entries(directory, f"{base}/{subdir}").items()):
                    if kind == "file" and name.endswith(".md"):
                        prompts.append(f"{base}/{subdir}/{name}")
        parsed = views.read_episode(episode, texts, review_text, studio=studio, prompt_files=bool(prompts))
        if studio:
            parsed["previews"] = previews
            items = []
            image_prompts = []
            adopted = {}
            catalog, problem = self._read_document(directory, "设定集/资产登记.json")
            if problem:
                unreadable.append(problem)
            if catalog is not None:
                try:
                    for entry in json.loads(catalog)["assets"]:
                        adopted[entry["contract"]] = entry
                except (ValueError, KeyError, TypeError):
                    adopted.clear()
                    unreadable.append("无法读取设定集/资产登记.json，请检查采用记录。")
            for category, category_kind in sorted(self._folder_entries(directory, "设定集").items()):
                if (category_kind != "dir" or category in ("风格样张", "视觉风格样张")
                        or not studio_content_path(("设定集", category))):
                    continue
                label = {"角色": "人物", "场景": "地点"}.get(category, category)
                for folder, kind in sorted(self._folder_entries(directory, f"设定集/{category}").items()):
                    if kind != "dir" or not studio_content_path(("设定集", category, folder)):
                        continue
                    asset_dir = f"设定集/{category}/{folder}"
                    entries = self._folder_entries(directory, asset_dir)
                    contract = next((f for f in ("资产设定.json", "资产合同.json") if entries.get(f) == "file"), None)
                    for filename, filekind in sorted(entries.items()):
                        if filekind == "file" and filename.lower().endswith((".txt", ".md")) and re.search(r"提示词|原词|prompt", filename, re.I):
                            image_prompts.append(f"{asset_dir}/{filename}")
                    if not contract:
                        continue
                    asset_path = f"{asset_dir}/{contract}"
                    raw, problem = self._read_document(directory, asset_path)
                    if problem:
                        unreadable.append(problem)
                    if raw is None:
                        continue
                    try:
                        asset = json.loads(raw)
                        if not isinstance(asset, dict) or not isinstance(asset.get("reference_images", []), list):
                            raise ValueError
                    except ValueError:
                        unreadable.append(f"无法读取 {asset_path}")
                        continue
                    features = asset.get("locked_features")
                    fields = {k: v for k, v in features.items() if isinstance(v, str)} if isinstance(features, dict) else {}
                    name = asset.get("name")
                    if not isinstance(name, str) or not name.strip():
                        name = folder.partition("_")[2] or folder
                    entry = adopted.get(asset_path)
                    selected = bool(entry and entry.get("asset_id") == asset.get("asset_id")
                                    and entry.get("version") == asset.get("version")
                                    and (entry.get("files") or entry.get("reference_images"))
                                    and all(isinstance(entry.get(k, []), list) and isinstance(asset.get(k, []), list)
                                            and all(ref in asset[k] for ref in entry.get(k, []))
                                            for k in ("files", "reference_images")))
                    refs = []
                    for ref in asset.get("reference_images", []):
                        if not isinstance(ref, str):
                            continue
                        if contract == "资产合同.json" and "/" not in ref:
                            ref = f"{asset_dir}/{ref}"
                        if studio_content_path(PurePosixPath(ref).parts) and self._media_available(directory, ref):
                            refs.append(ref)
                        else:
                            unreadable.append(f"{name} 未找到参考图 {ref}")
                    if entry and not selected:
                        unreadable.append(f"{name} 的采用记录与当前合同版本不符。")
                    items.append({"name": name, "cat": label, "fields": fields, "desc": [],
                                  "adopted": selected, "assetId": asset.get("asset_id"),
                                  "designators": [], "locks": [], "source": asset_path,
                                  "references": refs, "selection": entry if selected else None})
            if "制作计划.json" in paths and parsed.get("board"):
                raw, problem = self._read_document(directory, paths["制作计划.json"])
                try:
                    if not raw:
                        raise ValueError(problem or "文件为空")
                    links = views.production_links(json.loads(raw), parsed["board"], base)
                    contracts = {item["source"] for item in items}
                    for shot in parsed["board"]["shots"]:
                        link = links.get(views.shot_key(str(shot["n"])))
                        if not link:
                            continue
                        for path in link["assets"]:
                            if path not in contracts:
                                unreadable.append(f"镜{shot['n']} 未找到资产合同 {path}")
                        for path in (link.get("reference"), link.get("panel", {}).get("path")):
                            if path and not self._media_available(directory, path):
                                unreadable.append(f"镜{shot['n']} 未找到指定图片 {path}")
                        shot["production"] = link
                except (TypeError, ValueError) as exc:
                    unreadable.append(f"制作计划无法关联分镜：{exc}")
            parsed["imagePromptFiles"] = image_prompts
            if items:
                parsed["settings"] = {"items": items, "era": {"period": "", "facets": []}, "form": ""}
            parsed["promptFiles"] = prompts
        parsed["problems"] = unreadable + parsed["problems"]
        parsed["hasReviewText"] = review_text is not None
        return parsed, paths, unreadable

    def _episode_media(
        self, directory: Directory, base: str, parsed: dict[str, Any]
    ) -> dict[str, Any]:
        """Media the documents bind, and only those that are really there.

        A thumbnail is the shot's own 起始帧 REF; a clip is a cut list 来源 line;
        the film is what the edit stage renders. Nothing is matched by filename.
        """

        frames: dict[str, str] = {}
        for shot in (parsed.get("board") or {}).get("shots", []):
            path = views.start_frame(shot)
            if path and self._media_available(directory, path):
                frames[shot["id"]] = path
        clips: dict[str, str] = {}
        for cut in (parsed.get("cutlist") or {}).get("cuts", []):
            # The edit tool resolves a 来源 against the episode first, then the
            # project root; the dashboard finds the same file it would cut.
            for candidate in (f"{base}/{cut['media']}", cut["media"]):
                if self._media_available(directory, candidate):
                    clips[cut["id"]] = candidate
                    break
        film = f"{base}/{views.FILM}"
        return {
            "frames": frames,
            "clips": clips,
            "film": film if self._media_available(directory, film) else None,
        }

    def episode(self, project_id: str, episode: str) -> dict[str, Any]:
        if views.EPISODE_ID_RE.fullmatch(episode) is None:
            raise DashboardError(HTTPStatus.BAD_REQUEST, "unknown episode")
        with self._pinned_project(project_id) as (directory, _root):
            episodes = self._episode_paths(directory)
            if episode not in episodes:
                raise DashboardError(HTTPStatus.NOT_FOUND, "episode not found")
            parsed, paths, _ = self._read_episode(directory, episodes[episode], episode)
            parsed["docs"] = paths
            parsed["media"] = self._episode_media(directory, episodes[episode], parsed)
        return parsed

    def _creator_status(self, directory: Directory, root: Path) -> dict[str, Any]:
        status = directory.status(self.project_tool, str(root))
        return {field: status.get(field) for field in CREATOR_STATUS_FIELDS}

    def series(self, project_id: str) -> dict[str, Any]:
        with self._pinned_project(project_id) as (directory, root):
            studio = self._is_studio(directory)
            if studio:
                config = json.loads(self._read_regular(directory, "film-drama.json")[0])
                cover = self._studio_cover(directory, config)
                status = {"title": config.get("title"), "format": {
                    "episode_count": config.get("count"), "aspect_ratio": config.get("aspect"),
                    "duration": config.get("duration"), "medium": config.get("medium"),
                    "type": config.get("type"), "platform": config.get("platform")}}
                duration = str(config.get("duration") or "")
                value = re.fullmatch(r"\s*(?:约\s*)?(\d+(?:\.\d+)?)\s*(秒|分钟)(?:[（(][^()（）]*[)）])?\s*", duration)
                if value:
                    status["format"]["target_seconds_per_episode"] = float(value[1]) * (60 if value[2] == "分钟" else 1)
            else:
                status = self._creator_status(directory, root)
            episodes = self._episode_paths(directory)
            rows: list[dict[str, Any]] = []
            cast: dict[str, dict[str, Any]] = {}
            for episode, base in episodes.items():
                parsed, paths, _ = self._read_episode(directory, base, episode)
                has = {
                    "script": paths[views.SCREENPLAY] is not None,
                    "settings": bool(parsed["settings"]) if studio else bool(paths[views.SETTINGS] or parsed["settings"]),
                    **({"style": bool(paths[views.SETTINGS])} if studio else {}),
                    "board": paths[views.STORYBOARD] is not None,
                    "imgp": bool(paths[views.IMAGE_PROMPTS] or parsed.get("imagePromptFiles")),
                    "vidp": bool(paths[views.VIDEO_PROMPTS] or parsed.get("promptFiles")),
                    "cut": paths[views.CUT_LIST] is not None,
                    "film": self._media_available(
                        directory, f"{base}/{views.FILM}"
                    ),
                    "review": paths["review"] is not None,
                }
                legacy = not studio and not any(paths[name] for name in views.CREATOR_DOCUMENTS) and self._legacy_episode(directory, base)
                review_doc = parsed.get("review")
                findings = (review_doc or {}).get("findings", [])
                musts = [item for item in findings if item["sev"] == "must"]
                review_tone: str | None = None
                review_label = ""
                if has["review"]:
                    review_label = str((review_doc or {}).get("verdict") or "")
                    raw_tone = str((review_doc or {}).get("verdictTone") or "warn")
                    review_tone = "bad" if musts else raw_tone
                rows.append(
                    {
                        "id": episode,
                        "title": parsed["title"] or (status.get("title") if base == "影片" else ""),
                        **({"studioDocs": paths, "base": base, "promptFiles": parsed["promptFiles"]} if studio else {}),
                        "has": has,
                        "legacy": legacy,
                        "shots": parsed["metrics"]["shots"],
                        "seconds": parsed["metrics"]["seconds"],
                        "cutSeconds": (parsed.get("cutlist") or {}).get("seconds"),
                        "review": views.review_counts(review_doc),
                        "reviewTone": review_tone,
                        "reviewLabel": review_label,
                        "must": [
                            {"id": item["id"], "title": item["title"]} for item in musts
                        ],
                        "problems": len(parsed["problems"]),
                    }
                )
                for item in (parsed.get("settings") or {}).get("items", []):
                    if item["cat"] != "人物" or item["name"] in cast:
                        continue
                    shots = [
                        shot["id"]
                        for shot in (parsed.get("board") or {}).get("shots", [])
                        if any(
                            entry["cat"] == "人物" and entry["name"] == item["name"]
                            for entry in shot["basis"]
                        )
                    ]
                    item_fields = item.get("fields") or {}
                    item_desc = (
                        item["desc"][0]
                        if item["desc"]
                        else (item_fields.get("身份") or item_fields.get("外观特征") or "")
                    )
                    cast[item["name"]] = {
                        "name": item["name"],
                        "ep": episode,
                        "desc": item_desc,
                        "shots": None if item.get("source") and not shots else len(shots),
                    }
        rhythm = status.get("rhythm_profile") or None
        return {
            "title": status.get("title"),
            **({"cover": cover} if studio else {}),
            "format": status.get("format") or {},
            "rhythm": rhythm,
            "lifecycle": status.get("lifecycle"),
            "episodes": rows,
            "cast": list(cast.values()),
        }

    def search(
        self, project_id: str, query: str, scope: str, episode: str | None
    ) -> dict[str, Any]:
        query = query.strip()
        if len(query) > MAX_SEARCH_QUERY:
            raise DashboardError(HTTPStatus.BAD_REQUEST, "search query is too long")
        if scope not in ("ep", "series"):
            raise DashboardError(HTTPStatus.BAD_REQUEST, "unknown search scope")
        if scope == "ep" and (episode is None or views.EPISODE_ID_RE.fullmatch(episode) is None):
            raise DashboardError(HTTPStatus.BAD_REQUEST, "unknown episode")
        rows: list[dict[str, Any]] = []
        with self._pinned_project(project_id) as (directory, _root):
            episodes = self._episode_paths(directory)
            wanted = [episode] if scope == "ep" else episodes
            for name in wanted:
                if name not in episodes:
                    continue
                parsed, _, _ = self._read_episode(directory, episodes[name], str(name))
                rows.extend(views.search_entries(parsed))
        return {"query": query, "scope": scope, "hits": views.search(rows, query)}

    def media_info(self, project_id: str, relative: str) -> dict[str, Any]:
        pure = self._safe_relative(relative)
        with self._pinned_project(project_id) as (directory, _root):
            handle, content_type, size = self._open_media(directory, pure)
            handle.close()
            lifecycle = None if self._is_studio(directory) else directory.lifecycle(self.project_tool, pure.as_posix())
        kind = "image"
        if content_type.startswith("video/"):
            kind = "video"
        elif content_type.startswith("audio/"):
            kind = "audio"
        result = {
            "path": pure.as_posix(),
            "kind": kind,
            "contentType": content_type,
            "size": size,
            "readOnly": True,
            "contentUrl": f"/api/media/content?{urlencode({'project': project_id, 'path': pure.as_posix()})}",
            "status": "ready",
        }
        if lifecycle is not None:
            result["lifecycle"] = lifecycle
        return result

    def open_attachment(self, project_id: str, relative: str) -> tuple[BinaryIO, PurePosixPath, str, int]:
        pure = self._safe_relative(relative)
        with self._pinned_project(project_id) as (directory, _root):
            if not self._is_studio(directory) or not studio_content_path(pure.parts):
                raise DashboardError(HTTPStatus.FORBIDDEN, "仅支持工作室项目资料")
            with _open_parent_directory(directory, pure) as (parent, name):
                fd = parent.open_regular(name, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0))
            try:
                details = os.fstat(fd)
                if not stat.S_ISREG(details.st_mode):
                    raise DashboardError(HTTPStatus.BAD_REQUEST, "请选择文件")
                return os.fdopen(fd, "rb"), pure, "application/octet-stream", details.st_size
            except Exception:
                os.close(fd)
                raise

    def open_media(
        self, project_id: str, relative: str
    ) -> tuple[BinaryIO, PurePosixPath, str, int]:
        pure = self._safe_relative(relative)
        with self._pinned_project(project_id) as (directory, _root):
            handle, content_type, size = self._open_media(directory, pure)
        return handle, pure, content_type, size

    def _open_media(
        self, directory: Directory, pure: PurePosixPath
    ) -> tuple[BinaryIO, str, int]:
        content_type = MEDIA_TYPES.get(pure.suffix.casefold())
        if content_type is None:
            raise DashboardError(
                HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "unsupported preview media"
            )
        try:
            with _open_parent_directory(directory, pure) as (parent, name):
                descriptor = parent.open_regular(name, os.O_RDONLY)
        except OSError as exc:
            raise DashboardError(
                HTTPStatus.FORBIDDEN, "media file cannot be opened safely"
            ) from exc
        try:
            details = os.fstat(descriptor)
            if not stat.S_ISREG(details.st_mode):
                raise DashboardError(HTTPStatus.BAD_REQUEST, "media path is not a file")
            if details.st_size > self.max_media_bytes:
                raise DashboardError(
                    HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "media exceeds preview limit"
                )
            return os.fdopen(descriptor, "rb"), content_type, details.st_size
        except Exception:
            os.close(descriptor)
            raise


class DashboardHTTPServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, server_address: tuple[str, int], store: ProjectStore) -> None:
        self.store = store
        self.workspace_fingerprint = workspace_fingerprint(store.workspace)
        self.access_token = secrets.token_urlsafe(32)
        self.api_prefix = f"/_short_drama/{secrets.token_urlsafe(18)}"
        cookie_suffix = hashlib.sha256(self.api_prefix.encode("utf-8")).hexdigest()[:16]
        self.session_cookie = f"short_drama_{cookie_suffix}"
        super().__init__(server_address, DashboardHandler)

    def allowed_authority(self, authority: str) -> bool:
        parsed = urlsplit(f"//{authority}")
        if (
            not parsed.hostname
            or not _is_loopback(parsed.hostname)
            or parsed.username is not None
            or parsed.password is not None
            or bool(parsed.path or parsed.query or parsed.fragment)
        ):
            return False
        try:
            port = parsed.port
        except ValueError:
            return False
        return port == self.server_address[1]

    def server_close(self) -> None:
        try:
            super().server_close()
        finally:
            self.store.close()


class DashboardHandler(SimpleHTTPRequestHandler):
    server: DashboardHTTPServer

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=str(STATIC_ROOT), **kwargs)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; media-src 'self'",
        )
        super().end_headers()

    def _request_token(self) -> str:
        header = self.headers.get("X-Short-Drama-Token")
        if header:
            return header
        cookies = SimpleCookie()
        try:
            cookies.load(self.headers.get("Cookie", ""))
        except Exception:
            return ""
        morsel = cookies.get(self.server.session_cookie)
        return morsel.value if morsel is not None else ""

    def _security_ok(self, *, require_token: bool = False) -> bool:
        host = self.headers.get("Host", "")
        if not host or not self.server.allowed_authority(host):
            self._json(HTTPStatus.FORBIDDEN, {"error": "invalid Host header"})
            return False
        origin = self.headers.get("Origin")
        if origin:
            parsed = urlsplit(origin)
            if (
                parsed.scheme != "http"
                or not parsed.netloc
                or bool(parsed.path not in {"", "/"} or parsed.query or parsed.fragment)
                or not self.server.allowed_authority(parsed.netloc)
            ):
                self._json(HTTPStatus.FORBIDDEN, {"error": "invalid Origin header"})
                return False
        # Compare bytes, not str: `hmac.compare_digest` raises TypeError on a
        # str operand holding any codepoint above U+007F, and http.client
        # decodes header bytes as iso-8859-1, so a single 0x80+ byte in the
        # header would escape this pre-auth check and drop the connection with
        # no response at all.
        if require_token and not hmac.compare_digest(
            self._request_token().encode("utf-8", "surrogateescape"),
            self.server.access_token.encode("utf-8"),
        ):
            self._json(HTTPStatus.UNAUTHORIZED, {"error": "dashboard session required"})
            return False
        return True

    def _json(
        self, status: int, value: Any, *, headers: dict[str, str] | None = None
    ) -> None:
        body = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode(
            "utf-8"
        )
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        for name, content in (headers or {}).items():
            self.send_header(name, content)
        self.end_headers()
        self.wfile.write(body)

    def _query(self) -> tuple[str, dict[str, list[str]]]:
        parsed = urlsplit(self.path)
        path = parsed.path
        if path.startswith(f"{self.server.api_prefix}/api/"):
            path = path[len(self.server.api_prefix) :]
        return path, parse_qs(parsed.query, keep_blank_values=True)

    @staticmethod
    def _one(query: dict[str, list[str]], name: str) -> str:
        values = query.get(name)
        if not values or not values[0]:
            raise DashboardError(
                HTTPStatus.BAD_REQUEST, f"missing query parameter: {name}"
            )
        return values[0]

    @staticmethod
    def _byte_range(value: str | None, size: int) -> tuple[int, int] | None:
        if value is None:
            return None
        if not value.startswith("bytes=") or "," in value or size <= 0:
            raise DashboardError(
                HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE, "invalid byte range"
            )
        bounds = value[6:].strip()
        if "-" not in bounds:
            raise DashboardError(
                HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE, "invalid byte range"
            )
        first, last = bounds.split("-", 1)
        try:
            if first:
                start = int(first)
                end = int(last) if last else size - 1
                if start < 0 or start >= size or end < start:
                    raise ValueError
                end = min(end, size - 1)
            else:
                suffix = int(last)
                if suffix <= 0:
                    raise ValueError
                start = max(0, size - suffix)
                end = size - 1
        except ValueError as exc:
            raise DashboardError(
                HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE, "invalid byte range"
            ) from exc
        return start, end

    def _serve_media(self, query: dict[str, list[str]], *, send_body: bool, attachment: bool = False) -> None:
        opener = self.server.store.open_attachment if attachment else self.server.store.open_media
        handle, pure, content_type, size = opener(
            self._one(query, "project"), self._one(query, "path")
        )
        try:
            try:
                selected = self._byte_range(self.headers.get("Range"), size)
            except DashboardError:
                self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.send_header("Accept-Ranges", "bytes")
                self.end_headers()
                return
            start, end = selected if selected is not None else (0, size - 1)
            length = 0 if size == 0 else end - start + 1
            self.send_response(
                HTTPStatus.PARTIAL_CONTENT if selected is not None else HTTPStatus.OK
            )
            self.send_header("Content-Type", content_type)
            if attachment:
                self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + quote(pure.name, safe=""))
            self.send_header("Content-Length", str(length))
            self.send_header("Accept-Ranges", "bytes")
            if selected is not None:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers()
            if not send_body or length == 0:
                return
            handle.seek(start)
            remaining = length
            while remaining:
                chunk = handle.read(min(64 * 1024, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            handle.close()

    def do_GET(self) -> None:
        path, query = self._query()
        if not self._security_ok(require_token=path.startswith("/api/")):
            return
        try:
            if path == "/studio.html":
                target = "/" + ("?" + urlencode(query, doseq=True) if query else "")
                self.send_response(HTTPStatus.FOUND)
                self.send_header("Location", target)
                self.end_headers()
                return
            if path == "/api/projects":
                projects, warnings = self.server.store.discover()
                self._json(HTTPStatus.OK, {"projects": projects, "warnings": warnings})
                return
            if path == "/api/libtv":
                self._json(200, self.server.store.libtv_info(self._one(query, "project")))
                return
            if path == "/api/status":
                self._json(
                    HTTPStatus.OK, self.server.store.status(self._one(query, "project"))
                )
                return
            if path == "/api/preview-revision":
                self._json(HTTPStatus.OK, {"revision": self.server.store.preview_revision(self._one(query, "project"))})
                return
            if path == "/api/tree":
                self._json(
                    HTTPStatus.OK, self.server.store.tree(self._one(query, "project"))
                )
                return
            if path == "/api/series":
                self._json(
                    HTTPStatus.OK, self.server.store.series(self._one(query, "project"))
                )
                return
            if path == "/api/episode":
                self._json(
                    HTTPStatus.OK,
                    self.server.store.episode(
                        self._one(query, "project"), self._one(query, "ep")
                    ),
                )
                return
            if path == "/api/search":
                scope = (query.get("scope") or ["ep"])[0]
                episode = query["ep"][0] if query.get("ep") else None
                self._json(
                    HTTPStatus.OK,
                    self.server.store.search(
                        self._one(query, "project"),
                        (query.get("q") or [""])[0],
                        scope,
                        episode,
                    ),
                )
                return
            if path == "/api/file":
                self._json(
                    HTTPStatus.OK,
                    self.server.store.read_text(
                        self._one(query, "project"), self._one(query, "path")
                    ),
                )
                return
            if path == "/api/media":
                info = self.server.store.media_info(
                    self._one(query, "project"), self._one(query, "path")
                )
                info["contentUrl"] = (
                    f"{self.server.api_prefix}{info['contentUrl']}"
                )
                self._json(
                    HTTPStatus.OK,
                    info,
                )
                return
            if path in ("/api/media/content", "/api/attachment"):
                self._serve_media(query, send_body=True, attachment=path == "/api/attachment")
                return
            if path.startswith("/api/"):
                self._json(HTTPStatus.NOT_FOUND, {"error": "API endpoint not found"})
                return
            if path == "/":
                self.path = "/index.html"
            super().do_GET()
        except DashboardError as exc:
            self._json(exc.status, {"error": exc.message})
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            self._json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
        except Exception:
            # A handler that lets anything escape closes the socket without a
            # status line, so the browser reports a network failure it cannot
            # act on. Every unexpected type still becomes an answered request.
            self._json(
                HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "internal dashboard error"}
            )

    def do_HEAD(self) -> None:
        path, query = self._query()
        if not self._security_ok(require_token=path.startswith("/api/")):
            return
        if path in ("/api/media/content", "/api/attachment"):
            try:
                self._serve_media(query, send_body=False, attachment=path == "/api/attachment")
            except DashboardError as exc:
                self._json(exc.status, {"error": exc.message})
            except OSError as exc:
                self._json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
            except Exception:
                self._json(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"error": "internal dashboard error"},
                )
            return
        if path.startswith("/api/"):
            self._json(
                HTTPStatus.METHOD_NOT_ALLOWED,
                {"error": "HEAD is not supported for API endpoints"},
            )
            return
        if path == "/":
            self.path = "/index.html"
        super().do_HEAD()

    def do_PUT(self) -> None:
        path, query = self._query()
        if not self._security_ok(require_token=path.startswith("/api/")):
            return
        if path != "/api/file":
            self._json(HTTPStatus.NOT_FOUND, {"error": "API endpoint not found"})
            return
        try:
            raw_length = self.headers.get("Content-Length")
            if raw_length is None:
                raise DashboardError(
                    HTTPStatus.LENGTH_REQUIRED, "Content-Length is required"
                )
            length = int(raw_length)
            if length < 0 or length > self.server.store.max_request_bytes:
                raise DashboardError(
                    HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "request body is too large"
                )
            if self.headers.get_content_type() != "application/json":
                raise DashboardError(
                    HTTPStatus.UNSUPPORTED_MEDIA_TYPE,
                    "Content-Type must be application/json",
                )
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(payload, dict):
                raise DashboardError(
                    HTTPStatus.BAD_REQUEST, "request body must be an object"
                )
            result = self.server.store.write_text(
                self._one(query, "project"),
                self._one(query, "path"),
                payload.get("content"),
                payload.get("expectedVersion"),
            )
            self._json(HTTPStatus.OK, result)
        except DashboardError as exc:
            self._json(exc.status, {"error": exc.message})
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
            self._json(HTTPStatus.BAD_REQUEST, {"error": "invalid JSON request"})
        except OSError as exc:
            self._json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
        except Exception:
            self._json(
                HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "internal dashboard error"}
            )

    def do_POST(self) -> None:
        path, query = self._query()
        if not self._security_ok(require_token=path.startswith("/api/")):
            return
        if path in ("/api/libtv", "/api/libtv/login"):
            try:
                if path == "/api/libtv/login":
                    libtv.browser_login()
                    self._json(200, {"loggedIn": True})
                    return
                result = self.server.store.libtv_info(self._one(query, "project"), initialize=True,
                                                      episode=query.get("episode", [""])[0],
                                                      create=query.get("create") == ["1"])
                self._json(200, result)
            except DashboardError as exc:
                self._json(exc.status, {"error": exc.message})
            except libtv.LoginRequired as exc:
                self._json(401, {"error": str(exc), "code": "libtv_login_required"})
            except subprocess.TimeoutExpired:
                message = "本次登录已超时，可再次点击「登录 LibTV」。" if path.endswith("/login") else "LibTV 响应超时，再次关联时会先查找已有项目。"
                self._json(504, {"error": message})
            except (ValueError, OSError) as exc:
                self._json(502, {"error": str(exc)})
            except Exception:
                self._json(500, {"error": "无法完成 LibTV 项目登记，请检查本地记录。"})
            return
        if path != "/api/session":
            self._json(HTTPStatus.NOT_FOUND, {"error": "API endpoint not found"})
            return
        self._json(
            HTTPStatus.OK,
            {"status": "ready", "apiBase": self.server.api_prefix},
            headers={
                "Set-Cookie": (
                    f"{self.server.session_cookie}={self.server.access_token}; "
                    f"HttpOnly; SameSite=Strict; Path={self.server.api_prefix}/"
                )
            },
        )


def workspace_fingerprint(workspace: Path) -> str:
    """Identify one workspace without exposing its path in a response header."""
    return hashlib.sha256(
        str(workspace).encode("utf-8", "surrogateescape")
    ).hexdigest()[:16]


def session_file_for(workspace: Path, override: Path | None = None) -> Path:
    if override is not None:
        return override.expanduser().resolve()
    return workspace / Path(str(SESSION_RELATIVE))


def read_session(path: Path) -> dict[str, Any] | None:
    """Return the recorded session, or ``None`` when there is nothing usable."""
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(document, dict) or document.get("schema_version") != SESSION_SCHEMA:
        return None
    required = ("host", "port", "token", "fingerprint", "url", "pid")
    if any(key not in document for key in required):
        return None
    return document


def write_session(path: Path, document: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    descriptor = os.open(
        str(temporary), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600
    )
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(document, handle, ensure_ascii=False, indent=2, sort_keys=True)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        with contextlib.suppress(OSError):
            temporary.unlink()


def session_lock_path(session_path: Path) -> Path:
    return session_path.with_name(session_path.name + SESSION_LOCK_SUFFIX)


def _try_exclusive_lock(handle: Any) -> bool:
    """Take the serving lock without waiting. False means someone else holds it."""
    if os.name == "nt":
        import msvcrt

        handle.seek(0, os.SEEK_END)
        if handle.tell() == 0:
            handle.write(b"0")
            handle.flush()
        handle.seek(0)
        # Reached through getattr for the same reason project_tool.py does: the
        # POSIX stubs mypy checks against do not declare these Windows names.
        locking = getattr(msvcrt, "locking")  # noqa: B009
        non_blocking = getattr(msvcrt, "LK_NBLCK")  # noqa: B009
        try:
            locking(handle.fileno(), non_blocking, 1)
        except OSError:
            return False
        return True
    import fcntl

    try:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return False
    return True


class SessionUnavailable(RuntimeError):
    """This location cannot hold a session record (read-only workspace, ...).

    Serving does not depend on the record: it exists so --detach can report a
    URL and --status/--stop can find the server later. A workspace the creator
    can read but not write must still open, the way it did before sessions
    existed.
    """


@contextlib.contextmanager
def hold_session_lock(session_path: Path) -> Iterator[bool]:
    """Hold the serving lock, yielding whether WE hold it (vs. another process).

    Liveness is answered by this lock rather than by probing the recorded port.
    A PID can be reused and a port can be inherited by something unrelated; a
    lock is released by the kernel exactly when the serving process ends. It
    also keeps the dashboard free of any outbound network client.
    """
    lock_path = session_lock_path(session_path)
    try:
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        handle = lock_path.open("a+b")
    except OSError as exc:
        raise SessionUnavailable(
            f"cannot use a dashboard session file at {lock_path}: {exc}"
        ) from exc
    if not _try_exclusive_lock(handle):
        handle.close()
        yield False
        return
    try:
        yield True
    finally:
        handle.close()


def session_is_live(session_path: Path) -> bool:
    """Answer whether a dashboard is still serving this workspace."""
    try:
        with hold_session_lock(session_path) as held:
            return not held
    except SessionUnavailable:
        return False


def session_matches(session: Mapping[str, Any], workspace: Path) -> bool:
    """Is this record about the workspace the caller asked for?

    A --session-file shared between two workspaces would otherwise hand the
    second creator a link that serves the first one's project.
    """
    return session.get("fingerprint") == workspace_fingerprint(workspace)


def watch_workspace(server: Any, workspace: Path, interval: float = 5.0) -> None:
    """Shut the server down if its workspace stops existing.

    A detached dashboard used to die with its shell. Now that it does not, a
    creator who deletes or moves the project would otherwise leave a server
    holding a port and answering on the old token URL for a tree that is gone --
    and its session record went with the directory, so nothing could stop it.
    """
    try:
        expected = os.stat(workspace)
    except OSError:
        return
    identity = (expected.st_dev, expected.st_ino)
    misses = 0

    def loop() -> None:
        nonlocal misses
        while True:
            time.sleep(interval)
            try:
                current = os.stat(workspace)
                gone = (current.st_dev, current.st_ino) != identity
            except OSError:
                gone = True
            misses = misses + 1 if gone else 0
            if misses >= 2:  # tolerate one transient stat failure
                threading.Thread(target=server.shutdown, daemon=True).start()
                return

    threading.Thread(target=loop, daemon=True).start()


def stop_session(path: Path) -> bool:
    """Stop the recorded dashboard and forget it. Returns whether one was live."""
    session = read_session(path)
    live = session is not None and session_is_live(path)
    if live:
        pid = session.get("pid") if session else None
        if isinstance(pid, int) and pid > 0:
            with contextlib.suppress(OSError):
                os.kill(pid, signal.SIGTERM)
            deadline = time.monotonic() + STOP_TIMEOUT_SECONDS
            while time.monotonic() < deadline and session_is_live(path):
                time.sleep(0.1)
    with contextlib.suppress(OSError):
        path.unlink()
    return live


def _detached_child(
    workspace: Path, *, host: str, port: int, session_path: Path
) -> subprocess.Popen[bytes]:
    command = [
        sys.executable,
        "-I",
        "-B",
        str(Path(__file__).resolve()),
        "--workspace",
        str(workspace),
        "--host",
        host,
        "--port",
        str(port),
        "--session-file",
        str(session_path),
    ]
    log_path = session_path.with_name(f"{session_path.stem}.log")
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log = open(log_path, "ab")
    options: dict[str, Any] = {}
    if os.name == "nt":
        # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP: no console to inherit and
        # no Ctrl-C from the launching shell.
        options["creationflags"] = 0x00000008 | 0x00000200
    else:
        options["start_new_session"] = True
    try:
        return subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=log,
            close_fds=True,
            cwd=str(workspace),
            **options,
        )
    finally:
        log.close()


def start_detached(
    workspace: Path, *, host: str, port: int, session_path: Path
) -> dict[str, Any]:
    """Start a dashboard that outlives the shell that asked for it."""
    process = _detached_child(workspace, host=host, port=port, session_path=session_path)
    deadline = time.monotonic() + DETACH_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        session = read_session(session_path)
        if session is not None and session.get("pid") == process.pid:
            return session
        if process.poll() is not None:
            break
        time.sleep(0.1)
    if process.poll() is None:
        with contextlib.suppress(OSError):
            process.kill()
    log_path = session_path.with_name(f"{session_path.stem}.log")
    raise RuntimeError(f"dashboard did not start; see {log_path}")


def create_server(
    workspace: Path,
    *,
    host: str = "127.0.0.1",
    port: int = 8765,
    suite_root: Path | None = None,
    max_depth: int = DEFAULT_MAX_DEPTH,
    max_nodes: int = DEFAULT_MAX_NODES,
    max_file_bytes: int = DEFAULT_MAX_FILE_BYTES,
    max_media_bytes: int = DEFAULT_MAX_MEDIA_BYTES,
) -> DashboardHTTPServer:
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        address = None
    if not _is_loopback(host) or (address is not None and address.version != 4):
        raise ValueError("dashboard may only bind to an IPv4 loopback address")
    suite = (suite_root or SKILL_ROOT).resolve()
    store = ProjectStore(
        workspace,
        load_project_tool(suite),
        max_depth=max_depth,
        max_nodes=max_nodes,
        max_file_bytes=max_file_bytes,
        max_media_bytes=max_media_bytes,
    )
    return DashboardHTTPServer((host, port), store)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="在本机打开影片项目工作台"
    )
    parser.add_argument(
        "--workspace", required=True, type=Path, help="explicit workspace root to scan"
    )
    parser.add_argument(
        "--host", default="127.0.0.1", help="loopback address (default: 127.0.0.1)"
    )
    parser.add_argument("--port", default=0, type=int)
    parser.add_argument(
        "--open",
        action="store_true",
        help="open the dashboard in the default browser after binding",
    )
    parser.add_argument(
        "--detach",
        action="store_true",
        help="serve in a background process that outlives this shell",
    )
    parser.add_argument(
        "--restart",
        action="store_true",
        help="stop a dashboard already serving this workspace before starting",
    )
    parser.add_argument(
        "--status",
        action="store_true",
        help="print the recorded dashboard for this workspace and exit",
    )
    parser.add_argument(
        "--stop",
        action="store_true",
        help="stop the dashboard recorded for this workspace and exit",
    )
    parser.add_argument(
        "--session-file",
        type=Path,
        help=f"where to record the running dashboard (default: {SESSION_RELATIVE})",
    )
    args = parser.parse_args(argv)
    if args.status and args.stop:
        parser.error("--status and --stop cannot be combined")

    workspace = args.workspace.expanduser().resolve()
    if workspace.is_dir():
        for parent in (workspace, *workspace.parents):
            if any((parent / name).is_file() and not (parent / name).is_symlink()
                   for name in ("film-drama.json", "short-drama.json")):
                workspace = parent
                break
    session_path = session_file_for(workspace, args.session_file)
    if not args.session_file and session_path.parent.is_symlink():
        parser.error(f"工作台目录不能是符号链接：{session_path.parent}")
    if not (args.status or args.stop) and not workspace.is_dir():
        # Creating a mistyped --workspace and serving it as an empty dashboard
        # leaves a long-lived server for a directory that never existed.
        print(f"workspace is not an existing directory: {workspace}", file=sys.stderr)
        return 2

    if args.status:
        session = read_session(session_path)
        holding = session is not None and session_is_live(session_path)
        mine = holding and session is not None and session_matches(session, workspace)
        status: dict[str, Any] = {
            "running": bool(mine),
            "workspace": str(workspace),
            "session_file": str(session_path),
        }
        if holding and session is not None:
            status["url"] = session["url"]
            status["pid"] = session["pid"]
            recorded = session.get("workspace")
            if not mine:
                # The record is live but describes a different workspace.
                status["serves_workspace"] = recorded
        print(json.dumps(status, ensure_ascii=False, sort_keys=True), flush=True)
        return 0 if mine else 1

    if args.stop:
        stopped = stop_session(session_path)
        print("Dashboard stopped" if stopped else "No dashboard was running", flush=True)
        return 0

    # The project copy omits the installer, so it also runs without this Skill.
    if (SKILL_ROOT / "scripts/project_app.py").is_file():
        try:
            server = load_views("project_app").prepare(SKILL_ROOT, workspace)
        except (OSError, ValueError) as exc:
            print(f"无法生成工作台，使用技能内置版本：{exc}", file=sys.stderr)
        else:
            if server is not None:
                options = sys.argv[1:] if argv is None else argv
                os.execv(sys.executable, [sys.executable, "-I", "-B", str(server), *options])
            print("保留已有的不同版本，本次使用技能内置工作台。", file=sys.stderr)

    existing = read_session(session_path)
    if (
        existing is not None
        and session_matches(existing, workspace)
        and session_is_live(session_path)
    ):
        if args.restart:
            stop_session(session_path)
        else:
            url = str(existing["url"])
            print(f"Dashboard: {url}", flush=True)
            print("Reusing the dashboard already serving this workspace", flush=True)
            if args.open:
                webbrowser.open(url)
            return 0

    if args.detach:
        try:
            session = start_detached(
                workspace, host=args.host, port=args.port, session_path=session_path
            )
        except SessionUnavailable as exc:
            print(f"{exc}", file=sys.stderr)
            return 2
        except RuntimeError as exc:
            # Losing the race to another start lands here: the winner took the
            # serving lock and this child exited without recording anything.
            # A dashboard IS serving this workspace, so report its URL.
            winner = read_session(session_path)
            live = winner is not None and session_is_live(session_path)
            if live and winner is not None and session_matches(winner, workspace):
                url = str(winner["url"])
                print(f"Dashboard: {url}", flush=True)
                print("Reusing the dashboard already serving this workspace", flush=True)
                if args.open:
                    webbrowser.open(url)
                return 0
            if live and winner is not None:
                print(
                    f"{session_path} already records a dashboard serving "
                    f"{winner.get('workspace')}; give this workspace its own "
                    "--session-file",
                    file=sys.stderr,
                )
                return 1
            print(str(exc), file=sys.stderr)
            return 1
        url = str(session["url"])
        print(f"Dashboard: {url}", flush=True)
        print(f"Serving in the background as pid {session['pid']}", flush=True)
        if args.open:
            webbrowser.open(url)
        return 0

    with contextlib.ExitStack() as stack:
        try:
            held = stack.enter_context(hold_session_lock(session_path))
            recordable = True
        except SessionUnavailable as exc:
            # A read-only workspace still opens. The record is what --detach and
            # --status need; serving never depended on it.
            print(f"{exc}", file=sys.stderr)
            print(
                "serving without a session record; --status and --stop cannot find it",
                file=sys.stderr,
            )
            held, recordable = True, False
        if not held:
            reused = read_session(session_path)
            if reused is not None and session_matches(reused, workspace):
                print(f"Dashboard: {reused['url']}", flush=True)
                print("Reusing the dashboard already serving this workspace", flush=True)
                return 0
            print(
                "another dashboard is already starting for this workspace",
                file=sys.stderr,
            )
            return 1
        server = create_server(workspace, host=args.host, port=args.port)
        raw_host, port = server.server_address[:2]
        host = raw_host.decode("ascii") if isinstance(raw_host, bytes) else raw_host
        display_host = f"[{host}]" if ":" in host else host
        scheme = "http"
        url = f"{scheme}://{display_host}:{port}/#{server.access_token}"
        if recordable:
            try:
                write_session(
                    session_path,
                    {
                        "schema_version": SESSION_SCHEMA,
                        "workspace": str(workspace),
                        "fingerprint": server.workspace_fingerprint,
                        "host": host,
                        "port": port,
                        "pid": os.getpid(),
                        "token": server.access_token,
                        "url": url,
                        "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    },
                )
            except OSError as exc:
                print(f"cannot write the session record: {exc}", file=sys.stderr)
                recordable = False
        # A detached server is stopped with SIGTERM. Handle it so the recorded
        # session is removed instead of being left behind. `shutdown` blocks
        # until `serve_forever` returns, so it cannot run on the thread that is
        # inside `serve_forever`.
        with contextlib.suppress(ValueError, OSError, AttributeError):
            signal.signal(
                signal.SIGTERM,
                lambda *_: threading.Thread(target=server.shutdown, daemon=True).start(),
            )
        watch_workspace(server, workspace)
        print(f"Dashboard: {url}", flush=True)
        if args.open:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()
            if recordable:
                current = read_session(session_path)
                if current is not None and current.get("pid") == os.getpid():
                    with contextlib.suppress(OSError):
                        session_path.unlink()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
