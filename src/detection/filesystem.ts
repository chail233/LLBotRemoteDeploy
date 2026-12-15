import { posix } from 'node:path'
import { promisify } from 'node:util'
import type { SFTPWrapper } from 'ssh2'
import type { Installation, Running, Unit } from './types.js'

const packages = ['llonebot-dist', '@luckylillia-dev/luckylillia']
export const defaults = ['/opt/llbot', '/opt/LuckyLillia', '/usr/local/llbot', '~/llbot', '~/LuckyLillia', '~/LLBot']

// SSH_FX_NO_SUCH_FILE is distinct from permission denied and transport errors.
async function optional<T>(query: Promise<T>) {
  try { return await query } catch (error) {
    if ((error as { code?: number }).code !== 2) throw error
  }
}

export function filesystem(sftp: SFTPWrapper) {
  const stat = promisify(sftp.stat.bind(sftp))
  const realpath = promisify(sftp.realpath.bind(sftp))
  const file = async (path: string) => (await optional(stat(path)))?.isFile() ?? false
  let home: Promise<string> | undefined

  async function root(path: string) {
    if (path.startsWith('~/')) {
      home ??= realpath('.')
      path = posix.join(await home, path.slice(2))
    }
    const dir = path.replace(/\/(LuckyLillia\.sh|bin\/llbot)\/?$/, '') || '/'
    return optional(realpath(dir))
  }

  async function json(path: string): Promise<Record<string, unknown>> {
    const info = await optional(stat(path))
    if (!info?.isFile()) return {}
    const limit = 256 * 1024
    if (info.size > limit) throw new Error('配置过大')
    // Finish CLOSE before the inspection releases the SFTP channel.
    const handle = await new Promise<Buffer>((resolve, reject) =>
      sftp.open(path, 'r', (err, value) => err ? reject(err) : resolve(value)))
    const bytes = Buffer.alloc(info.size)
    try {
      let offset = 0
      while (offset < bytes.length) {
        const count = await new Promise<number>((resolve, reject) =>
          sftp.read(handle, bytes, offset, bytes.length - offset, offset, (err, n) => err ? reject(err) : resolve(n)))
        if (!count) throw new Error('配置读取不完整')
        offset += count
      }
    } finally {
      await new Promise<void>((resolve, reject) => sftp.close(handle, err => err ? reject(err) : resolve()))
    }
    const parsed = JSON.parse(bytes.toString('utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  }

  return { root, file, json }
}

export async function inspectRoot(fs: ReturnType<typeof filesystem>, path: string, process: Running | undefined,
  service: Unit | undefined, warnings: Set<string>): Promise<Installation | undefined> {
  const core = posix.join(path, 'bin/llbot')
  const [launcher, main, marker] = await Promise.all([
    fs.file(posix.join(path, 'LuckyLillia.sh')), fs.file(core + '/llbot.js'),
    fs.file(posix.join(path, '.remote-deploy.json')),
  ])
  if (!launcher && !main && !marker && !process && !service) return
  const manifest = await fs.json(core + '/package.json').catch(() => {
    warnings.add('核心包信息无法读取')
    return { name: null, version: null }
  })
  const known = typeof manifest.name === 'string' && packages.includes(manifest.name)
  if (!launcher && !known && !marker && !process && !service) return
  const version = known && typeof manifest.version === 'string' ? manifest.version : null
  const complete = launcher && main && !!version && (await Promise.all([
    fs.file(core + '/llbot-core.js'), fs.file(core + '/llbot-manager.js'),
  ])).every(Boolean)

  let managed = false
  let deployedPort: number | undefined
  if (marker) {
    try {
      const meta = await fs.json(posix.join(path, '.remote-deploy.json'))
      managed = meta.managedBy === 'luckylillia-plugin-remote-deploy' && meta.installType === 'cli' && meta.schemaVersion === 1
      if (managed && typeof meta.webuiPort === 'number') deployedPort = meta.webuiPort
    } catch { warnings.add('部署记录无法读取') }
  }

  let port: number | null = process?.port ?? null
  try {
    if (port === null) {
      const config = await fs.json(core + '/data/manager.json')
      const gateway = config.gateway as { port?: unknown } | undefined
      port = Number(gateway?.port ?? deployedPort ?? 3080)
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口无效')
  } catch {
    warnings.add('面板端口无法确认')
    port = null
  }

  let state: Installation['state'] = 'unknown'
  if (process) state = 'running'
  else if (service && ['inactive', 'failed'].includes(service.active)) state = 'stopped'
  else if (complete && !service && !warnings.has('部分进程不可读')) state = 'idle'
  return { path, complete, version, managed, port, state, pid: process?.pid ?? null,
    service: service ?? null, web: 'unchecked' }
}
