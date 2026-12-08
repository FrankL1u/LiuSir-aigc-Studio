"""Run one LibTV CLI command. The default path allows canvas preparation only."""
import os
from pathlib import Path
import subprocess
import sys


def preparation_command(args):
    if not args:
        return False
    if args in (["--help"], ["--version"]):
        return True
    # Only bare command topics may precede --help. A prompt value can equal "--help".
    if args[-1] == "--help" and all(word.isalpha() for word in args[:-1]):
        return True
    if args in (["video", "hd", "list"], ["image", "shortcut", "list"]):
        return True
    command = args[0]
    if command in {"node", "group"}:
        # Reject --run, its alias and combined short flags. Use canonical flags
        # so a newly added execution option cannot silently become a prep step.
        allowed_flags = {
            "-p", "--project", "-g", "--group", "-t", "--type", "--prompt",
            "-s", "--set", "-u", "--update", "--name", "--left", "--left-add",
            "--left-rm", "--x", "--y", "--attachment", "--link", "--node",
            "--node-rm",
        }
        return all(not word.startswith("-") or word.partition("=")[0] in allowed_flags
                   for word in args[1:])
    return command in {"status", "login", "account", "workspace", "project",
                       "upload", "download", "model"}


def main(args):
    submit = args[:1] == ["--submit"]
    if submit:
        args = args[1:]
    if not args or (not submit and not preparation_command(args)):
        sys.exit("已拦截：默认只准备画布。提交生成需要用户明确指定动作和范围。")
    ensure = Path(__file__).with_name("ensure-cli.sh")
    probe = subprocess.run(["bash", str(ensure), "--check"], text=True, stdout=subprocess.PIPE)
    if probe.returncode:
        sys.exit(probe.returncode)
    cli = probe.stdout.strip()
    os.execv(cli, [cli, *args])


if __name__ == "__main__":
    main(sys.argv[1:])
