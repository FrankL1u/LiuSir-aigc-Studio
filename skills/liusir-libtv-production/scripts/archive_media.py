"""Archive one verified CLI download without overwriting an earlier take."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile


def digest(path):
    checksum = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            checksum.update(chunk)
    return checksum.hexdigest()


def archive(source, directory, display_name):
    if not source.is_file() or not source.stat().st_size:
        raise ValueError("下载文件缺失或为空。")
    stem = re.sub(r'[\x00-\x1f\x7f/\\:*?"<>|]', "_", display_name).strip(" .")
    if not stem:
        raise ValueError("需要已核实的素材名。")
    while len(stem.encode("utf-8")) > 220:
        stem = stem[:-1]
    suffix = source.suffix.lower()
    if not re.fullmatch(r"\.[a-z0-9]{1,10}", suffix):
        raise ValueError("请先核实媒体文件的扩展名。")
    if stem.lower().endswith(suffix):
        stem = stem[:-len(suffix)]
    directory.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as temp:
        staging = Path(temp.name)
    try:
        shutil.copyfile(source, staging)
        checksum = digest(staging)
        version = 1
        while True:
            name = stem if version == 1 else f"{stem}_v{version:02d}"
            target = directory / (name + suffix)
            try:
                os.link(staging, target)
                reused = False
                break
            except FileExistsError:
                if target.is_file() and not target.is_symlink() and digest(target) == checksum:
                    reused = True
                    break
                version += 1
        return {"path": str(target.resolve()), "sha256": checksum, "reused": reused}
    finally:
        staging.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("download", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("display_name", help="HD video: direct upstream video node name")
    args = parser.parse_args()
    try:
        print(json.dumps(archive(args.download, args.directory, args.display_name), ensure_ascii=False))
    except (ValueError, OSError) as error:
        sys.exit(str(error))
