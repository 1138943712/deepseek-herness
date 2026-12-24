#!/bin/zsh
set -eu
cd -- "${0:A:h}"
printf '以下凭据仅用于本机测试，请勿分享。\n'
node scripts/enterprise.ts accounts
trap "printf '\\033[2J\\033[3J\\033[H'" EXIT
while true; do
  read -r 'slot?输入 A 或 B 后回车，仅复制对应密码。直接回车清屏退出。'
  case "$slot" in
    [aA]) node scripts/enterprise.ts copy-a ;;
    [bB]) node scripts/enterprise.ts copy-b ;;
    '') break ;;
    *) printf '请选择 A 或 B。\n' ;;
  esac
done
