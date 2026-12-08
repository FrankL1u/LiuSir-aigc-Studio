"""Read or atomically replace one LibTV record in a Studio work's sync ledger."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile


def load(path):
    try:
        ledger = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"version": 1, "records": {}}
    if not isinstance(ledger, dict) or ledger.get("version") != 1 or not isinstance(ledger.get("records"), dict):
        raise ValueError("同步记录格式无法识别，请检查原文件。")
    return ledger


def revision(value):
    if value is None:
        return "missing"
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def write_record(path, key, value, expected):
    path.parent.mkdir(exist_ok=True)
    with path.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        ledger = load(path)
        if revision(ledger["records"].get(key)) != expected:
            raise ValueError("记录已变动，请重新读取并合并。")
        ledger["records"][key] = value
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            temp_path = Path(tmp.name)
        try:
            temp_path.write_text(json.dumps(ledger, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            os.replace(temp_path, path)
        finally:
            temp_path.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project_root", type=Path)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("get").add_argument("key")
    put = actions.add_parser("put")
    put.add_argument("key")
    put.add_argument("--base", required=True, help="revision returned by get")
    args = parser.parse_args()
    if not (args.project_root / "film-drama.json").is_file():
        parser.error("请指定含 film-drama.json 的作品根目录。")
    path = args.project_root / ".film-drama" / "libtv-sync.json"
    if args.action == "get":
        value = load(path)["records"].get(args.key)
    else:
        value = json.load(sys.stdin)
        if not isinstance(value, dict) or not value:
            raise ValueError("记录应为非空 JSON 对象。")
        write_record(path, args.key, value, args.base)
    print(json.dumps({"revision": revision(value), "value": value}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError) as error:
        sys.exit(str(error))
