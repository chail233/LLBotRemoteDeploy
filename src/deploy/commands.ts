import { release, version, type Arch } from './release.js'

export const failures: Record<number, string> = {
  20: '仅支持 Linux x64 和 ARM64。',
  21: '远端缺少 bash、unzip、sha256sum 或其他必要的 Linux 基础工具。',
  22: '目标目录或 llbot.service 已存在，已停止以保护现有安装。',
  23: 'systemd 不可用，请检查系统或用户级 systemd 会话。',
  24: 'WebUI 端口已被占用或无法检查，请换用其他端口或检查 /proc 权限。',
  25: '无法创建独立的 llbot 系统账号，或已存在同名账号。',
  26: '安装位置不可写或可用空间不足 512 MiB。',
  27: '远端安装包校验失败，未启动服务。',
  28: 'CLI 解压失败或安装文件不完整。',
  29: '无法注册或启动 llbot.service，请检查远端服务状态和日志。已保留安装文件。',
}

// Parameter values are validated numbers and pinned constants. Passwords and ZIP bytes use stdin only.
function checks(port: number) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('端口无效')
  return `set -eu
umask 077
export LC_ALL=C
[ "$(uname -s)" = Linux ] || exit 20
case "$(uname -m)" in
  x86_64|amd64) arch=x64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) exit 20 ;;
esac
for cmd in bash unzip sha256sum mktemp awk df mv ln chmod cat; do
  command -v "$cmd" >/dev/null || exit 21
done
port=${port}
extra=
scope=system
target=multi-user.target
base=/opt
unitdir=/etc/systemd/system
service_user=User=llbot
if [ "$(id -u)" != 0 ]; then
  scope=user
  target=default.target
  base=$HOME
  unitdir="$HOME/.config/systemd/user"
  service_user=
  case "$base" in /*) ;; *) exit 26 ;; esac
  case "$base" in *[!a-zA-Z0-9_./-]*) exit 26 ;; esac
  if [ "$(loginctl show-user "$(id -u)" -p Linger --value 2>/dev/null || true)" != yes ]; then extra=login; fi
fi
dest="$base/llbot"
unit="$unitdir/llbot.service"
ctl() { systemctl "--$scope" "$@"; }
[ ! -e "$dest" ] && [ ! -L "$dest" ] && [ ! -e "$unit" ] && [ ! -L "$unit" ] || exit 22
state=$(ctl show llbot.service --property=LoadState --value 2>/dev/null || true)
case "$state" in not-found) ;; '') exit 23 ;; *) exit 22 ;; esac
if [ "$scope" = system ]; then
  command -v useradd >/dev/null && command -v getent >/dev/null || exit 25
  if getent passwd llbot >/dev/null; then exit 25; fi
fi
[ -w "$base" ] && df -Pk "$base" | awk 'END {exit !($4 >= 524288)}' || exit 26
[ -r /proc/net/tcp ] || exit 24
set -- /proc/net/tcp
if [ -r /proc/net/tcp6 ]; then set -- "$@" /proc/net/tcp6; fi
awk -v p="$(printf '%04X' "$port")" '$4=="0A" && $2 ~ (":" p "$") {exit 1}' "$@" || exit 24
`
}

export function preflight(port: number) {
  return checks(port) + 'echo "READY:$arch:$scope:$extra"'
}

export function install(port: number, arch: Arch) {
  return checks(port) + `
[ "$arch" = "${arch}" ] || exit 20
tmp=$(mktemp -d "$base/.llbot-setup.XXXXXXXX") || exit 26
trap 'rm -rf -- "$tmp"' EXIT
IFS= read -r secret || exit 27
cat > "$tmp/cli.zip" || exit 26
printf '%s  %s\\n' '${release(arch).sha256}' "$tmp/cli.zip" | sha256sum -c - >/dev/null || exit 27
echo EXTRACT
app="$tmp/app"
unzip -q "$tmp/cli.zip" -d "$app" || exit 28
for file in LuckyLillia.sh bin/llbot/llbot.js bin/llbot/llbot-core.js bin/llbot/llbot-manager.js; do
  [ -f "$app/$file" ] || exit 28
done
chmod 700 "$app" "$app/LuckyLillia.sh"
mkdir -p "$app/bin/llbot/data" "$unitdir"
printf '%s\\n' "$secret" > "$app/bin/llbot/data/webui_token.txt"
unset secret
cat > "$app/.remote-deploy.json" <<'RECORD'
{"schemaVersion":1,"managedBy":"luckylillia-plugin-remote-deploy","installType":"cli","installedVersion":"${version}","webuiPort":${port},"serviceName":"llbot.service"}
RECORD
cat > "$tmp/llbot.service" <<UNIT
[Unit]
Description=LuckyLillia CLI
After=network-online.target

[Service]
Type=simple
$service_user
WorkingDirectory=$dest
Environment=LLBOT_WEBUI_HOST=127.0.0.1
ExecStart=$dest/LuckyLillia.sh --headless --webui-port=$port
Restart=on-failure
RestartSec=10
TimeoutStopSec=45
UMask=0077
NoNewPrivileges=true

[Install]
WantedBy=$target
UNIT
echo REGISTER
if [ "$scope" = system ]; then
  useradd --system --no-create-home --home-dir "$dest" --shell /usr/sbin/nologin llbot || exit 25
  chown -R llbot "$app"
fi
mv -Tn "$app" "$dest" && [ ! -d "$app" ] || exit 22
(set -C; cat "$tmp/llbot.service" > "$unit") || exit 29
ctl daemon-reload && ctl enable --now llbot.service && ctl is-active --quiet llbot.service || exit 29
echo STARTED`
}
