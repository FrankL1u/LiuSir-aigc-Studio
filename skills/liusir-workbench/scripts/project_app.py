"""Build a relocatable dashboard from the installed Skill, without project data."""
from pathlib import Path
import shutil
import tempfile


def sources(skill):
    yield Path("LICENSE"), skill / "LICENSE"
    yield Path("__main__.py"), skill / "assets/launcher.py"
    for name in ("dashboard_server", "creator_views", "creator_markdown_check",
                 "project_tool", "libtv_projects"):
        path = Path("scripts") / (name + ".py")
        yield path, skill / path
    for folder in ("dashboard", "project-template"):
        for source in (skill / "assets" / folder).rglob("*"):
            if source.is_file() and not source.name.startswith(".") and source.suffix != ".pyc":
                yield source.relative_to(skill), source
    tools = skill.parent / "liusir-libtv-production/scripts"
    if tools.is_dir():
        for name in ("canvas_cli.py", "ensure-cli.sh", "install-libtv-cli.sh"):
            yield Path("libtv") / name, tools / name


def prepare(skill, workspace):
    """Publish once. Never run a modified project copy via the installed Skill."""
    state = workspace / ".liusir-dashboard"
    state.mkdir(exist_ok=True)
    if state.is_symlink():
        raise ValueError(f"工作台目录不能是符号链接：{state}")
    app = state / "app"
    files = dict(sources(skill))
    if not app.exists() and not app.is_symlink():
        with tempfile.TemporaryDirectory(dir=state) as staging:
            build = Path(staging) / "app"
            for relative, source in files.items():
                destination = build / relative
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, destination)
            try:
                build.rename(app)
            except OSError:
                if not app.is_dir():  # Another opener may have finished first.
                    raise

    # Compare against trusted templates, never a manifest supplied by the project.
    if app.is_symlink() or not app.is_dir():
        return None
    for path in app.rglob("*"):
        if path.is_symlink() or (not path.is_dir() and path.name != ".DS_Store"
                                 and path.relative_to(app) not in files):
            return None
    for relative, source in files.items():
        path = app / relative
        if not path.is_file() or path.read_bytes() != source.read_bytes():
            return None
    return app / "scripts/dashboard_server.py"
