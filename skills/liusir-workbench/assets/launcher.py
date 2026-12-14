"""Run this project's dashboard even after moving the project or removing the Skill."""
import os
from pathlib import Path
import sys

app = Path(__file__).resolve().parent
options = sys.argv[1:] or ["--detach", "--open"]
os.execv(sys.executable, [sys.executable, "-I", "-B", str(app / "scripts/dashboard_server.py"),
                          "--workspace", str(app.parent.parent), *options])
