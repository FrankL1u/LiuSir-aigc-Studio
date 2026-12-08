#!/usr/bin/env bash
# stdout is the usable executable path; diagnostics belong on stderr.
set -eu
mode="${1:---ensure}"
case "$mode" in
  --ensure|--check|--upgrade) ;;
  *) echo 'Usage: ensure-cli.sh [--check|--ensure|--upgrade]' >&2; exit 2 ;;
esac
script_dir="$(cd "$(dirname "$0")" && pwd)"
install_dir="$(bash "$script_dir/install-libtv-cli.sh" --print-install-dir)"
if [[ "$mode" != --upgrade ]]; then
  for candidate in "$install_dir/libtv" "$(command -v libtv || true)"; do
    if [[ -x "$candidate" ]] && "$candidate" --version >/dev/null 2>&1; then
      printf '%s\n' "$candidate"
      exit 0
    fi
  done
fi
if [[ "$mode" == --check ]]; then
  echo 'LibTV CLI unavailable.' >&2
  exit 1
fi
LIBTV_CLI_SKIP_PROFILE=1 LIBTV_CLI_INSTALL_DIR="$install_dir" \
  bash "$script_dir/install-libtv-cli.sh" >&2
"$install_dir/libtv" --version >&2
printf '%s\n' "$install_dir/libtv"
