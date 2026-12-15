import type { Client, ClientChannel } from 'ssh2'
import { setTimeout as delay } from 'node:timers/promises'
import { detect } from '../inspect.js'
import { panel } from '../detection/webui.js'
import { download, latest } from './release.js'
import { failures, install, preflight } from './commands.js'

export interface Deployment {
  state: 'running' | 'ready' | 'warning' | 'error'
  message: string
  step: number
  backup?: string
}

export type Options = { port: number, password: string } | { update: true, path: string }
export function validOptions(body: { port: number, password: string }) {
  return Number.isInteger(body.port) && body.port >= 1024 && body.port <= 65535 &&
    typeof body.password === 'string' && body.password.length >= 12 && body.password.length <= 128 &&
    body.password === body.password.trim() && !/[\x00-\x1f\x7f]/.test(body.password)
}

class DeployError extends Error {}

function execute(client: Client, command: string, input?: Buffer, report?: (line: string) => void) {
  return new Promise<string>((resolve, reject) => {
    let channel: ClientChannel | undefined
    let output = ''
    let finished = false
    function finish(code?: number) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (code === 0) resolve(output)
      else reject(new DeployError(failures[code ?? -1] ?? '远端命令失败或超时，请重新检测并检查 Linux 环境和权限。'))
    }
    const timer = setTimeout(() => { finish(); channel?.close() }, input ? 360000 : 20000)
    try {
      client.exec(command, (err, stream) => {
        if (err) return finish()
        if (finished) return stream.close()
        channel = stream
        stream.stderr.resume()
        stream.on('data', (chunk: Buffer) => {
          output += chunk.toString()
          if (output.length > 8192) { finish(); stream.close(); return }
          if (output.includes('REGISTER\n')) report?.('REGISTER')
          else if (output.includes('RUNTIME\n')) report?.('RUNTIME')
          else if (output.includes('EXTRACT\n')) report?.('EXTRACT')
        })
        stream.once('error', () => finish())
        stream.once('close', finish)
        stream.end(input)
      })
    } catch { finish() }
  })
}

export async function deploy(client: Client, options: Options, task: Deployment) {
  const update = (step: number, message: string) => Object.assign(task, { step, message })
  try {
    const check = await detect(client, '', false)
    if (check.state === 'error') throw new DeployError('安装前检测失败，请检查 SSH 和 SFTP 权限。')
    const updating = 'update' in options
    const item = updating ? check.inventory.items.find(i => i.path === options.path) : undefined
    if (updating && (!item?.managed || !item.complete || item.service?.name !== 'llbot.service' ||
        !item.version || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(item.version) || !item.port || item.port < 1024))
      throw new DeployError('仅支持更新本插件部署的完整 CLI 和 llbot.service。')
    if (!updating && check.inventory.items.length) throw new DeployError('已发现 LLBot 安装或服务，已取消部署。')
    const current = item?.version ?? undefined
    const port = updating ? item!.port! : options.port
    const raw = await execute(client, preflight(port, current))
    if (item && /^DEST:(.+)$/m.exec(raw)?.[1] !== item.path) throw new DeployError('请使用部署时的 SSH 账号更新。')
    const match = /^READY:(x64|arm64):(system|user):(login)?$/m.exec(raw)
    if (!match) throw new DeployError('无法确认目标架构和服务模式。')
    const arch = match[1] === 'x64' ? 'x64' : 'arm64'
    const alternate = match[2] === 'system' && /^DEST:\/opt\/LuckyLillia$/m.test(raw)
    const path = alternate ? '/opt/LuckyLillia' : match[2] === 'system' ? '/opt/llbot' : '~/llbot'
    update(2, '正在查询 GitHub 最新正式版')
    const { version, files } = await latest().catch(() => { throw new DeployError('无法获取 GitHub 正式版，请检查网络、API 限额和发行包。') })
    if (current && version.localeCompare(current, 'en', { numeric: true }) <= 0)
      throw new DeployError('当前版本已是最新或更高版本，未执行更新。')
    const asset = files[arch]
    if (!asset) throw new DeployError('最新正式版缺少可校验的 Linux ' + arch + ' 安装包。')
    const label = '下载并校验 CLI ' + version + ' · ' + arch
    update(2, label)
    const archive = await download(asset, percent => update(2, label + ' · ' + percent + '%')).catch(() => {
      throw new DeployError('官方 CLI 下载或 SHA-256 校验失败。请检查管理端到 GitHub 的网络。')
    })
    update(3, '正在通过 SSH 上传到 ' + path)
    const input = updating ? archive : Buffer.concat([Buffer.from(options.password + '\n'), archive])
    try {
      const result = await execute(client, install(port, asset, current, alternate), input, stage => {
        if (stage === 'RUNTIME') update(4, '正在下载并校验独立 Node.js 24 运行时')
        else if (stage === 'EXTRACT') update(4, updating ? '正在解压新版本' : '正在解压并写入面板配置')
        else update(5, updating ? '正在停服、备份数据并切换版本' : '正在注册并启动 llbot.service')
      })
      task.backup = /^BACKUP:(.+)$/m.exec(result)?.[1]
      if (!result.includes('STARTED')) throw new DeployError('远端未确认启动，请重新检测。')
    } finally { input.fill(0) }
    update(6, '服务已启动，等待 WebUI。首次启动可能需要下载 Node.js。')
    const linger = match[3] ? ' 当前用户未启用 linger，注销后服务可能停止。' : ''
    for (let i = 0; i < 20; i++) {
      if (await panel(client, port, true) === 'online') {
        task.state = 'ready'
        task.message = (updating ? '更新成功' : '部署成功') + ' · v' + version + ' · ' + path + ' · WebUI 127.0.0.1:' + port + linger
        return
      }
      await delay(3000)
    }
    task.state = 'warning'
    task.message = '已安装到 ' + path + '，尚未确认面板就绪。请检查服务日志、Node.js 下载及 SSH 转发权限。' + linger
  } catch (error) {
    task.state = 'error'
    task.message = error instanceof DeployError ? error.message : '部署中断，请重新检测远端状态。'
  }
}
