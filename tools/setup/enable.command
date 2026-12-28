#!/bin/sh
set -eu
[ "$(/usr/bin/id -u)" != 0 ] || { echo '请使用当前用户运行。' >&2; exit 1; }
cd -P "$(/usr/bin/dirname "$0")"
case "$(/usr/bin/uname -m)" in
  arm64) arch=aarch64 ;;
  x86_64) arch=x86_64 ;;
  *) echo '此 Mac 架构暂不支持。' >&2; exit 1 ;;
esac
runtime="$PWD/Updater/$arch/bin/python3.13"
[ -x "$runtime" ] || { echo '请完整解压一体化 ZIP 后重试。' >&2; exit 1; }
exec "$runtime" -B -E -s "$PWD/Updater/tools/aeoms_local_update.py" enable
