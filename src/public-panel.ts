import { isIP } from 'node:net'
import type { Client } from 'ssh2'
import { detect } from './inspect.js'
import { panel } from './detection/webui.js'
import { DeployError, execute } from './deploy/index.js'
import { proxy } from './public-proxy.js'

export type PublicRequest = { action: 'enable', path: string, port: number } | { action: 'disable' | 'status' }
export type PublicResult = { state: 'off' } | { state: 'error', message: string }
  | { state: 'on' | 'failed', port: number, target: number, fingerprint: string, url: string }

const setup = `set -eu
umask 077
export LC_ALL=C
name=rd-webui-https.service
scope=system
base=/etc
target=multi-user.target
identity=DynamicUser=yes
credentials='LoadCredential=panel.pem:/etc/rd-webui-https/private/panel.pem'
if [ "$(id -u)" != 0 ]; then
  scope=user
  base="$HOME/.config"
  case "$base" in /*) ;; *) exit 40 ;; esac
  case "$base" in *[!a-zA-Z0-9_./-]*) exit 40 ;; esac
  target=default.target
  identity=
  credentials="Environment=CREDENTIALS_DIRECTORY=$base/rd-webui-https/private"
fi
ctl() { systemctl "--$scope" "$@"; }
dir="$base/rd-webui-https"
unit="$base/systemd/$scope/$name"
pem="$dir/private/panel.pem"
marker='# Managed by luckylillia-plugin-remote-deploy'
info=$(ctl show "$name" -p LoadState -p FragmentPath) || {
  echo "$info" | grep -Fxq 'LoadState=not-found' || exit 40
}
fragment=$(echo "$info" | sed -n 's/^FragmentPath=//p')
[ -z "$fragment" ] || [ "$fragment" = "$unit" ] || exit 41
if [ -e "$unit" ] || [ -L "$unit" ]; then
  [ ! -L "$unit" ] && [ -f "$unit" ] && grep -Fxq "$marker" "$unit" || exit 41
elif [ -n "$fragment" ]; then exit 41
fi
`

const status = `
if [ ! -f "$unit" ]; then echo OFF; exit 0; fi
state=FAILED
if ctl is-active --quiet "$name"; then state=ON
elif ! ctl is-enabled --quiet "$name"; then echo OFF; exit 0
fi
echo "$state"
grep '^# Ports ' "$unit"
openssl x509 -in "$pem" -noout -fingerprint -sha256 || true
`

const disable = `
if [ -d "$dir" ]; then
  command -v flock >/dev/null || exit 49
  exec 9< "$dir"
  flock -n 9 || exit 33
fi
if [ -f "$unit" ]; then
  ctl stop "$name" && ctl disable "$name" || exit 42
fi
echo OFF
`

export function enableCommand(host: string, port: number, targetPort: number, pid: number | null = null) {
  if (pid !== null && (!Number.isSafeInteger(pid) || pid <= 0)) throw Error()
  if (!/^[a-z0-9.:-]{1,253}$/i.test(host) || (host.includes(':') && isIP(host) !== 6)) throw Error()
  if (![port, targetPort].every(p => Number.isInteger(p) && p >= 1024 && p <= 65535) || port === targetPort)
    throw Error()
  const san = (isIP(host) ? 'IP:' : 'DNS:') + host
  return setup + `
command -v openssl >/dev/null || exit 43
command -v timeout >/dev/null || exit 48
command -v flock >/dev/null || exit 49
if [ "$scope" = system ]; then
  version=$(systemctl --version | awk 'NR==1 && $1=="systemd" && $2 ~ /^[0-9]/ {print int($2)}')
  [ -n "$version" ] || exit 40
  [ "$version" -ge 236 ] || exit 50
  # Before LoadCredential, let systemd open the private PEM before dropping privileges.
  if [ "$version" -lt 247 ]; then
    credentials="StandardInput=file:$pem
Environment=RD_PEM_STDIN=1"
  fi
fi
# Prefer a shared runtime. Never run a discovered LLBot executable as root.
node=
for candidate in /usr/bin/node /usr/local/bin/node; do
  if [ -x "$candidate" ] && "$candidate" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)'; then
    node=$candidate
    break
  fi
done
if [ -z "$node" ]; then
  node=$(readlink "/proc/${pid ?? 0}/exe") || exit 47
  case "$node" in /*/node|/*/nodejs) ;; *) exit 47 ;; esac
  if [ "$scope" = system ]; then
    [ "$(ctl show llbot.service -p User --value)" = llbot ] || exit 47
    root=$(ctl show llbot.service -p WorkingDirectory --value)
    case "$root" in /opt/llbot|/opt/LuckyLillia) ;; *) exit 47 ;; esac
    case "$node" in "$root"/*) ;; *) exit 47 ;; esac
    identity=User=llbot
  fi
fi
case "$node" in *[!a-zA-Z0-9_./-]*) exit 47 ;; esac
mkdir -p "$base/systemd/$scope"
if [ ! -d "$dir" ]; then
  mkdir -m 755 "$dir"
  echo "$marker" > "$dir/owner"
fi
[ ! -L "$dir" ] && grep -Fxq "$marker" "$dir/owner" || exit 41
exec 9< "$dir"
flock -n 9 || exit 33
if ctl is-active --quiet "$name" || ctl is-enabled --quiet "$name"; then exit 44; fi
mkdir -p "$dir/private"
tmp=$(mktemp -d "$dir/private/tmp.XXXXXXXX")
trap 'rm -f "$tmp/key" "$tmp/cert" "$tmp/openssl.cnf" "$tmp/panel.pem" "$tmp/proxy.cjs" "$tmp/unit"; rmdir "$tmp"' EXIT
# Some system configs add v3_ca extensions to req -x509, duplicating basicConstraints.
cat > "$tmp/openssl.cnf" <<'CERT_CONFIG'
[req]
prompt=no
distinguished_name=subject
x509_extensions=server
[subject]
CN=LLBot WebUI
[server]
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=${san}
subjectKeyIdentifier=hash
CERT_CONFIG
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 365 -config "$tmp/openssl.cnf" \\
  -keyout "$tmp/key" -out "$tmp/cert" || exit 45
cat "$tmp/cert" "$tmp/key" > "$tmp/panel.pem"
cat > "$tmp/proxy.cjs" <<'NODE'
${proxy}
NODE
chmod 644 "$tmp/proxy.cjs"
cat > "$tmp/unit" <<UNIT
$marker
# Ports ${port} ${targetPort}
[Unit]
Description=Remote WebUI HTTPS
After=network.target

[Service]
$identity
$credentials
ExecStart=$node $dir/proxy.cjs ${port} ${targetPort} ${isIP(host) === 6 ? '::' : '0.0.0.0'}
NoNewPrivileges=yes
UMask=0077

[Install]
WantedBy=$target
UNIT
mv -T "$tmp/panel.pem" "$pem"
mv -T "$tmp/proxy.cjs" "$dir/proxy.cjs"
mv -T "$tmp/unit" "$unit"
ctl daemon-reload || exit 40
rollback() { ctl stop "$name" || true; ctl disable "$name" || true; exit 46; }
trap rollback HUP INT TERM
ctl start "$name" || rollback
# Confirm that the listener presents this certificate before enabling it on boot.
expected=$(openssl x509 -in "$pem" -noout -fingerprint -sha256) || rollback
attempt=0
while true; do
  actual=$(timeout 2 openssl s_client -connect ${isIP(host) === 6 ? '[::1]' : '127.0.0.1'}:${port} </dev/null 2>/dev/null |
    openssl x509 -noout -fingerprint -sha256 2>/dev/null) || actual=
  [ -n "$expected" ] && [ "$actual" = "$expected" ] && break
  attempt=$((attempt+1))
  [ "$attempt" -lt 5 ] && ctl is-active --quiet "$name" || rollback
  sleep 0.4
done
ctl is-active --quiet "$name" && ctl enable "$name" || rollback
trap - HUP INT TERM
` + status
}

const errors: Record<number, string> = {
  33: '已有配置任务正在执行。',
  40: '无法访问 systemd，请检查 SSH 账号和服务权限。',
  41: '同名服务或目录不属于本插件，已停止操作。',
  42: '未能确认关闭，请检查 rd-webui-https.service。',
  43: '远端 SSH 环境找不到 openssl，请安装 openssl 并检查 PATH。',
  44: '当前账号已有公网服务，请刷新状态并先关闭。',
  45: '生成自签名证书失败，请检查远端 OpenSSL 和磁盘可用空间。',
  46: 'HTTPS 服务启动失败，请检查端口占用和 rd-webui-https.service 日志。',
  47: '无法复用 LLBot 的 Node.js，请确认 LLBot 正在运行，或安装系统 Node.js 18+。',
  48: '远端 SSH 环境找不到 timeout，请安装 coreutils 并检查 PATH。',
  49: '远端 SSH 环境找不到 flock，请安装 util-linux 并检查 PATH。',
  50: '系统级 HTTPS 服务需要 systemd 236 或更高版本。可改用支持用户级 systemd 的普通账号。',
}

export async function configurePublic(client: Client, host: string, request: PublicRequest): Promise<PublicResult> {
  const error = (message: string) => ({ state: 'error' as const, message })
  try {
    let command = setup + (request.action === 'disable' ? disable : status)
    if (request.action === 'enable') {
      const result = await detect(client, request.path, false)
      if (result.state === 'error') return result
      const item = result.inventory.items.find(i => i.path === request.path && i.complete)
      if (!item?.port || item.port < 1024 || (!item.pid && item.service?.active !== 'active'))
        return error('未找到正在运行的 LLBot。')
      if (request.port === item.port) return error('HTTPS 端口不能与面板端口相同。')
      if (await panel(client, item.port) !== 'online') return error('请先通过 SSH 转发确认面板可访问并设置密码。')
      command = enableCommand(host, request.port, item.port, item.pid)
    }
    const output = await execute(client, command)
    if (output.trim() === 'OFF') return { state: 'off' }
    const match = /^(ON|FAILED)\n# Ports (\d{1,5}) (\d{1,5})\n/.exec(output)
    if (match) {
      const port = Number(match[2])
      const fingerprint = /=((?:[0-9A-F]{2}:){31}[0-9A-F]{2})$/im.exec(output)?.[1] ?? ''
      const address = isIP(host) === 6 ? '[' + host + ']' : host
      return { state: match[1] === 'ON' ? 'on' : 'failed', port, target: Number(match[3]),
        fingerprint, url: 'https://' + address + ':' + port + '/' }
    }
  } catch (e) {
    if (e instanceof DeployError && e.exitCode && errors[e.exitCode]) return error(errors[e.exitCode])
  }
  return error('公网状态未知，请刷新或检查远端 rd-webui-https.service。')
}
