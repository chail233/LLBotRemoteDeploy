import type { Client, ClientChannel, SFTPWrapper } from 'ssh2'
import { inventory } from './detection/index.js'
import { processCommand } from './detection/process.js'
import { serviceCommand } from './detection/systemd.js'
import type { Detection } from './detection/types.js'

export function validPath(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 1024 &&
    (!path || /^(?:~)?\//.test(path)) && !/[\x00-\x1f\x7f]/.test(path)
}

export const inspectCommand = 'export LC_ALL=C\n' + processCommand + serviceCommand

export async function detect(client: Client, path: string, web: boolean): Promise<Detection> {
  let channel: ClientChannel | undefined
  let sftp: SFTPWrapper | undefined
  let done = false
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('检测超时，请稍后重试或指定安装目录。')), 15000)
  })
  const files = new Promise<SFTPWrapper>((resolve, reject) => {
    const fail = () => reject(new Error('无法打开 SFTP，请检查 SSH 服务的 SFTP 子系统和账号权限。'))
    client.sftp((err, stream) => {
      if (err) return fail()
      if (done) return stream.end()
      sftp = stream
      stream.on('error', fail)
      resolve(stream)
    })
  })
  const facts = new Promise<string>((resolve, reject) => {
    const fail = () => reject(new Error('无法读取进程和服务，请检查 SSH 命令执行权限。'))
    client.exec(inspectCommand, (err, stream) => {
      if (err) return fail()
      if (done) return stream.close()
      channel = stream
      stream.stderr.resume()
      const chunks: Buffer[] = []
      let size = 0
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > 262144) return fail()
        chunks.push(chunk)
      })
      stream.once('error', fail)
      stream.once('close', (code: number) => {
        if (code) return fail()
        resolve(Buffer.concat(chunks).toString('utf8'))
      })
      stream.end()
    })
  })
  try {
    const [fs, raw] = await Promise.race([Promise.all([files, facts]), timeout])
    const result = await Promise.race([inventory(client, fs, raw, path, web), timeout])
    return { state: 'ok', inventory: result }
  } catch (error) {
    return { state: 'error', message: error instanceof Error ? error.message : '检测失败' }
  } finally {
    done = true
    clearTimeout(timer!)
    channel?.close()
    sftp?.end()
  }
}
