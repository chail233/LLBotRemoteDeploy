import { posix } from 'node:path'
import type { Unit } from './types.js'

// Extract only the launcher path from ExecStart. Arguments may contain secrets.
export const serviceCommand = String.raw`
for scope in system user; do
  echo "@$scope"
  systemctl --"$scope" show --no-pager \
    --property=Id,LoadState,ActiveState,UnitFileState,WorkingDirectory,ExecStart \
    llbot.service '*llbot*.service' '*lucky[lL]illia*.service' '*LuckyLillia*.service' 2>/dev/null |
    awk '/^ExecStart=/ {
      if (match($0, /\/[^ ;]*\/LuckyLillia\.sh[ ;]/)) print "Launcher=" substr($0,RSTART,RLENGTH-1)
      next
    } {print}'
done`

export function services(output: string, warnings: Set<string>) {
  const found = new Map<string, Unit>()
  for (const scope of ['system', 'user']) {
    const text = output.split('@' + scope + '\n')[1]?.split('\n@')[0]?.trim()
    if (!text) {
      warnings.add(scope === 'system' ? '系统服务状态不可用' : '用户服务状态不可用')
      continue
    }
    for (const block of text.split(/\n\n+/)) {
      const fields = new Map(block.split('\n').map(line => {
        const i = line.indexOf('=')
        return [line.slice(0, i), line.slice(i + 1)]
      }))
      if (fields.get('LoadState') !== 'loaded') continue
      const launcher = fields.get('Launcher')
      const path = launcher ? posix.dirname(launcher) : fields.get('WorkingDirectory')
      if (!path?.startsWith('/') || path === '/') {
        warnings.add('发现没有明确工作目录的 LLBot 服务，请指定安装目录')
        continue
      }
      found.set(path.replace(/\/bin\/llbot\/?$/, ''), {
        name: fields.get('Id') ?? '', scope, active: fields.get('ActiveState') ?? '',
        enabled: fields.get('UnitFileState') ?? '',
      })
    }
  }
  return found
}
