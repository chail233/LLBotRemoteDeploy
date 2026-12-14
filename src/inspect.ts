import { readFileSync } from 'node:fs'
import type { Client, ClientChannel } from 'ssh2'

export interface Installation {
  path: string
  complete: boolean
  managed: boolean
  state: 'running' | 'stopped' | 'idle' | 'unknown'
  version: string | null
  pid: number | null
  service: { name: string, scope: string, active: string, enabled: string } | null
  port: number | null
  web: 'online' | 'unknown' | 'unreachable' | 'unchecked'
}

export interface Inventory {
  items: Installation[]
  warnings: string[]
}

export type Detection = { state: 'ok', inventory: Inventory } | { state: 'error', message: string }

export function validPath(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 1024 &&
    (!path || /^(?:~)?\//.test(path)) && !/[\x00-\x1f\x7f]/.test(path)
}

// Only the packaged script enters the shell command. Paths travel as JSON on stdin.
const script = readFileSync(new URL('../scripts/inspect.py', import.meta.url), 'utf8')
export const inspectCommand = "python3 -IB -c '" + script.replaceAll("'", "'\\''") + "'"

export function detect(client: Client, path: string, web: boolean): Promise<Detection> {
  return new Promise(resolve => {
    let channel: ClientChannel | undefined
    let done = false
    let output = ''
    const finish = (result: Detection) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(result)
      if (result.state === 'error') channel?.close()
    }
    const fail = (message = '检测未完成，请检查 SSH 执行权限和远端 Python 3 环境。') =>
      finish({ state: 'error', message })
    const timer = setTimeout(() => fail('检测超时，请稍后重试或指定安装目录。'), 15000)
    try {
      client.exec(inspectCommand, (error, stream) => {
        if (error) return fail()
        if (done) return stream.close()
        channel = stream
        stream.stderr.resume()
        stream.on('error', () => fail())
        stream.on('data', (chunk: Buffer) => {
          output += chunk.toString()
          if (output.length > 65536) fail('检测结果过大，请指定安装目录。')
        })
        stream.once('close', (code: number) => {
          if (done) return
          if (code === 127) return fail('远端找不到 python3，无法检测 LLBot。')
          if (code) return fail()
          try {
            const inventory: Inventory = JSON.parse(output)
            if (!Array.isArray(inventory.items) || !Array.isArray(inventory.warnings)) return fail()
            finish({ state: 'ok', inventory })
          } catch { fail() }
        })
        stream.end(JSON.stringify({ path, web }))
      })
    } catch { fail() }
  })
}
