#!/bin/zsh
set -eu
cd -- "${0:A:h}"
printf '以下凭据仅用于本机测试，请勿分享。\n'
node scripts/enterprise.ts accounts
read -r '?按回车清除当前终端中的凭据并退出。'
printf '\033[2J\033[3J\033[H'
