#!/bin/sh
set -eu

: "${YAB_WEBUI_TOKEN:?请设置 YAB_WEBUI_TOKEN 环境变量作为网页访问密码}"

exec "$@"
