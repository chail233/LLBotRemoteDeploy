import type { Client, SFTPWrapper } from 'ssh2'
import { defaults, filesystem, inspectRoot } from './filesystem.js'
import { processes } from './process.js'
import { services } from './systemd.js'
import { panel } from './webui.js'
import type { Inventory } from './types.js'

export async function inventory(client: Client, sftp: SFTPWrapper, raw: string, manual: string, web: boolean): Promise<Inventory> {
  const fs = filesystem(sftp)
  const warnings = new Set<string>()
  const running = processes(raw, warnings)
  const units = services(raw, warnings)
  const candidates = new Set([...running.keys(), ...units.keys(), ...(manual ? [manual] : defaults)])
  const canonical = new Map<string, string>()
  await Promise.all([...candidates].map(async path => {
    try {
      const root = await fs.root(path)
      if (root) canonical.set(path, root)
      else if (running.has(path) || units.has(path)) warnings.add('进程或服务指向的目录不存在')
    } catch { warnings.add('部分目录无法访问，请检查路径和读取权限') }
  }))
  const roots = new Set<string>()
  for (const path of candidates) {
    const root = canonical.get(path)
    if (!root) continue
    const process = running.get(path)
    const unit = units.get(path)
    if (process) running.set(root, process)
    if (unit) units.set(root, unit)
    if (!manual || path === manual) roots.add(root)
  }

  const items: Inventory['items'] = []
  // Bound concurrent SFTP reads on hosts with many installations.
  const paths = [...roots]
  for (let i = 0; i < paths.length; i += 4) {
    const batch = await Promise.all(paths.slice(i, i + 4).map(async root => {
      try {
        return await inspectRoot(fs, root, running.get(root), units.get(root), warnings)
      } catch { warnings.add('部分文件无法访问，请检查读取权限') }
    }))
    for (const item of batch) if (item) items.push(item)
    if (items.length >= 8) {
      if (items.length > 8 || i + 4 < paths.length) warnings.add('仅显示前 8 项，请指定目录查看其他安装')
      items.splice(8)
      break
    }
  }
  if (web) await Promise.all(items.map(async item => {
    if (item.complete && item.port && (item.pid || item.service?.active === 'active')) {
      item.web = await panel(client, item.port)
    }
  }))
  return { items, warnings: [...warnings].sort() }
}
