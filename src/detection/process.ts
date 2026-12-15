import { posix } from 'node:path'
import type { Running } from './types.js'

// Only return LLBot entries, not unrelated arguments or environment variables.
export const processCommand = String.raw`
command -v awk >/dev/null && command -v tr >/dev/null && command -v readlink >/dev/null || exit 1
[ -r /proc/1/comm ] || echo denied
for d in /proc/[0-9]*; do
  read -r name < "$d/comm" 2>/dev/null || continue
  case "$name" in node|nodejs|MainThread) ;; *) continue ;; esac
  [ -r "$d/cmdline" ] || { echo denied; continue; }
  entry=$(tr '\000' '\n' < "$d/cmdline" | awk '
    /(^|\/)llbot(-manager|-core)?\.js$/ && !file {file=$0}
    prev=="--webui-port" {port=$0}
    /^--webui-port=/ {port=substr($0,14)}
    {prev=$0}
    END {if(file) print file "\t" port}')
  [ -n "$entry" ] || continue
  cwd=$(readlink "$d/cwd") || { echo denied; continue; }
  printf '%s\t%s\t%s\n' "$d" "$cwd" "$entry"
done
echo done`

export function processes(output: string, warnings: Set<string>) {
  const found = new Map<string, Running>()
  if (!/^done$/m.test(output) || /^denied$/m.test(output)) warnings.add('部分进程不可读')
  for (const line of output.split('\n')) {
    const [dir, cwd, entry, port] = line.split('\t')
    if (!/^\/proc\/\d+$/.test(dir) || !cwd?.startsWith('/') || !entry) continue
    const file = posix.resolve(cwd, entry)
    if (!/\/bin\/llbot\/llbot(-manager|-core)?\.js$/.test(file)) continue
    const root = posix.resolve(file, '../../..')
    const info = found.get(root) ?? { pid: Number(posix.basename(dir)) }
    if (file.endsWith('/llbot-manager.js')) info.pid = Number(posix.basename(dir))
    if (port) info.port = Number(port)
    found.set(root, info)
  }
  return found
}
