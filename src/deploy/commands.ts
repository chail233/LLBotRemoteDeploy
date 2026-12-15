import type { Asset } from './release.js'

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
  30: '无法确认插件部署记录、版本或服务目录，已取消更新。',
  31: '更新失败，已恢复旧目录。请检查原服务状态。',
  32: '更新中断，请检查安装目录、备份和服务状态。',
  33: '已有部署任务正在执行。',
  34: '独立 Node.js 24 安装失败，请检查 curl、tar、xz、系统兼容性和访问 nodejs.org 的网络。',
}

// Older glibc cannot load the native CLI launcher. Run the bundled supervisor directly.
const standaloneNode = `case "$arch" in
  x64) digest=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 ;;
  arm64) digest=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31 ;;
  *) exit 20 ;;
esac
echo RUNTIME
package="node-v24.24.0-linux-$arch"
curl -fsS --max-time 150 "https://nodejs.org/dist/v24.24.0/$package.tar.xz" -o "$tmp/node.tar.xz" || exit 34
printf '%s  %s\\n' "$digest" "$tmp/node.tar.xz" | sha256sum -c - >/dev/null || exit 34
tar -xJOf "$tmp/node.tar.xz" "$package/bin/node" > "$tmp/node" || exit 34
chmod 755 "$tmp/node"
"$tmp/node" --version >/dev/null || exit 34
mv -T "$tmp/node" "$app/bin/llbot/node"
`

// Parameter values are validated numbers and pinned constants. ZIP bytes use stdin only.
function checks(port: number, current?: string) {
  if (current !== undefined && !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(current)) throw Error('版本无效')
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
for cmd in bash unzip sha256sum mktemp awk df mv chmod cat grep sleep; do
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
started() {
  # Type=simple can report active before the launcher exits. Check again before RestartSec.
  ctl is-active --quiet llbot.service && sleep 3 && ctl is-active --quiet llbot.service
}
if [ "$scope" = system ]; then
  ${current ? `if [ "$(ctl show llbot.service -p WorkingDirectory --value)" = /opt/LuckyLillia ]; then dest=/opt/LuckyLillia; fi` :
    `if [ -d "$dest/.git" ] && [ ! -L "$dest" ] && [ -d "$dest/src" ] &&
     [ ! -e "$dest/LuckyLillia.sh" ] && [ ! -e "$dest/bin/llbot" ] &&
     grep -Eq '"name"[[:space:]]*:[[:space:]]*"lucky-lillia-bot"' "$dest/package.json"; then
    dest=/opt/LuckyLillia
  fi`}
fi
launch="$dest/LuckyLillia.sh --headless"
direct="$dest/bin/llbot/node $dest/bin/llbot/llbot.js --ntqq-mode=direct"
if [ -f "$unit" ] && grep -Fxq "ExecStart=$direct --webui-port=$port" "$unit"; then
  launch=$direct
elif [ ! -e "$unit" ] && getconf GNU_LIBC_VERSION 2>/dev/null | awk -F '[ .]' 'END {exit !($1=="glibc" && $2==2 && $3<34)}'; then
  launch=$direct
fi
if [ "$launch" = "$direct" ]; then
  for cmd in curl tar xz; do command -v "$cmd" >/dev/null || exit 34; done
fi
[ -w "$base" ] && df -Pk "$base" | awk 'END {exit !($4 >= 524288)}' || exit 26
${current ? updateChecks(current) : `[ ! -e "$dest" ] && [ ! -L "$dest" ] && [ ! -e "$unit" ] && [ ! -L "$unit" ] || exit 22
state=$(ctl show llbot.service --property=LoadState --value 2>/dev/null || true)
case "$state" in not-found) ;; '') exit 23 ;; *) exit 22 ;; esac
if [ "$scope" = system ]; then
  command -v useradd >/dev/null && command -v getent >/dev/null || exit 25
  if getent passwd llbot >/dev/null; then exit 25; fi
fi
[ -r /proc/net/tcp ] || exit 24
set -- /proc/net/tcp
if [ -r /proc/net/tcp6 ]; then set -- "$@" /proc/net/tcp6; fi
awk -v p="$(printf '%04X' "$port")" '$4=="0A" && $2 ~ (":" p "$") {exit 1}' "$@" || exit 24
`}
`
}

export function preflight(port: number, current?: string) {
  return checks(port, current) + 'echo "DEST:$dest"\n' + 'echo "READY:$arch:$scope:$extra"'
}

export function install(port: number, asset: Asset, current?: string, alternate = false) {
  const { arch, version, sha256 } = asset
  return checks(port, current) + `
[ "$arch" = "${arch}" ] || exit 20
[ "$dest" = "$base/${alternate ? 'LuckyLillia' : 'llbot'}" ] || exit 22
tmp=$(mktemp -d "$base/.llbot-setup.XXXXXXXX") || exit 26
trap 'rm -rf -- "$tmp"' EXIT
cat > "$tmp/cli.zip" || exit 26
printf '%s  %s\\n' '${sha256}' "$tmp/cli.zip" | sha256sum -c - >/dev/null || exit 27
echo EXTRACT
app="$tmp/app"
unzip -q "$tmp/cli.zip" -d "$app" || exit 28
for file in LuckyLillia.sh bin/llbot/llbot.js bin/llbot/llbot-core.js bin/llbot/llbot-manager.js; do
  [ -f "$app/$file" ] || exit 28
done
grep -Eq '"version"[[:space:]]*:[[:space:]]*"${version.replaceAll('.', '[.]')}"' "$app/bin/llbot/package.json" || exit 28
if [ "$launch" = "$direct" ]; then
${standaloneNode}
fi
chmod 700 "$app" "$app/LuckyLillia.sh"
mkdir -p "$app/bin/llbot/data" "$unitdir"
cat > "$app/.remote-deploy.json" <<'RECORD'
{"schemaVersion":1,"managedBy":"luckylillia-plugin-remote-deploy","installType":"cli","installedVersion":"${version}","webuiPort":${port},"serviceName":"llbot.service"}
RECORD
${current ? upgrade : `cat > "$tmp/llbot.service" <<UNIT
[Unit]
Description=LuckyLillia CLI
After=network-online.target

[Service]
Type=simple
$service_user
WorkingDirectory=$dest
Environment=LLBOT_WEBUI_HOST=127.0.0.1
Environment=LLBOT_DATA_DIR=$dest/bin/llbot/data
ExecStart=$launch --webui-port=$port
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
ctl daemon-reload && ctl enable --now llbot.service && started || exit 29
`}
echo STARTED`
}

function updateChecks(current: string) {
  return `command -v flock >/dev/null && command -v cp >/dev/null || exit 21
exec 9< "$base"
flock -n 9 || exit 33
[ -f "$unit" ] && [ ! -L "$unit" ] && [ ! -L "$dest" ] || exit 30
[ "$(ctl show llbot.service -p WorkingDirectory --value)" = "$dest" ] || exit 30
[ "$(ctl show llbot.service -p FragmentPath --value)" = "$unit" ] || exit 30
for dir in "$dest/bin" "$dest/bin/llbot" "$dest/bin/llbot/data"; do
  [ -d "$dir" ] && [ ! -L "$dir" ] || exit 30
done
grep -Fq '"managedBy":"luckylillia-plugin-remote-deploy"' "$dest/.remote-deploy.json" || exit 30
grep -Eq '"version"[[:space:]]*:[[:space:]]*"${current.replaceAll('.', '[.]')}"' "$dest/bin/llbot/package.json" || exit 30
grep -Fqx "ExecStart=$launch --webui-port=$port" "$unit" || exit 30
grep -Fqx "Environment=LLBOT_DATA_DIR=$dest/bin/llbot/data" "$unit" || exit 30
grep -Fqx "Environment=LLBOT_WEBUI_HOST=127.0.0.1" "$unit" || exit 30
if [ "$scope" = system ]; then grep -Fxq 'User=llbot' "$unit" || exit 30; fi`
}

// Keep the old tree intact outside the temporary directory, even on interrupted updates.
const upgrade = `echo REGISTER
if [ "$scope" = system ]; then chown -R llbot "$app"; fi
backup=$(mktemp -d "$base/llbot-backup.XXXXXXXX") || exit 26
echo "BACKUP:$backup"
was_active=no
if ctl is-active --quiet llbot.service; then was_active=yes; fi
rollback() {
  trap '' HUP INT TERM
  if [ -d "$backup/llbot" ]; then
    if [ -d "$dest" ]; then
      ctl stop llbot.service || exit 32
      mv -T "$dest" "$backup/failed" || exit 32
    fi
    mv -T "$backup/llbot" "$dest" || exit 32
  fi
  if [ "$was_active" = yes ]; then ctl start llbot.service && started || exit 32; fi
  exit 31
}
trap rollback HUP INT TERM
ctl stop llbot.service || exit 32
cp -a "$dest/bin/llbot/data/." "$app/bin/llbot/data/" || rollback
mv -T "$dest" "$backup/llbot" || rollback
mv -T "$app" "$dest" || rollback
ctl start llbot.service && started || rollback
trap - HUP INT TERM
`
