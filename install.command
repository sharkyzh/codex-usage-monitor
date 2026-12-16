#!/bin/sh
node "$(dirname "$0")/install.mjs"
result=$?
if [ "$1" != "--no-pause" ] && [ -t 0 ]; then
  printf '按回车键关闭窗口…'
  read -r _
fi
exit "$result"
