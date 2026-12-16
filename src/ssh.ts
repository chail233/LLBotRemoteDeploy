import { createHash, randomUUID } from 'node:crypto'
import ssh2, { type Client } from 'ssh2'
import { collect, type Metrics } from './metrics.js'
import { detect } from './inspect.js'
import type { Detection } from './detection/types.js'
import { deploy, type Deployment, type Options } from './deploy/index.js'
import { listen, type Tunnel } from './tunnel.js'
import { panel } from './detection/webui.js'
import { configurePublic, type PublicRequest } from './public-panel.js'

interface Login {
  host: string
  port: string
  user: string
  password: string
  fingerprint?: string
}

export type Connection =
  | { state: 'verify', fingerprint: string }
  | { state: 'connected', id: string }
  | { state: 'error', message: string }

export type Snapshot =
  | { state: 'ok', metrics: Metrics }
  | { state: 'closed' | 'unavailable' }

export function validLogin(value: unknown): value is Login {
  if (!value || typeof value !== 'object') return false
  const { host, port, user, password, fingerprint } = value as Login
  return typeof host === 'string' && /^[a-z0-9:.\-]{1,253}$/i.test(host)
    && typeof port === 'string' && /^\d{1,5}$/.test(port) && +port > 0 && +port <= 65535
    && typeof user === 'string' && /^[a-z0-9_][a-z0-9_.-]{0,63}$/i.test(user)
    && typeof password === 'string' && password.length > 0 && password.length <= 4096
    && (fingerprint === undefined || typeof fingerprint === 'string' && /^SHA256:[a-zA-Z0-9+/]{43}$/.test(fingerprint))
}

interface Session {
  client: Client
  host: string
  configuring?: boolean
  expiry?: NodeJS.Timeout
  reading?: Promise<Metrics>
  inspection?: Promise<Detection>
  deployment?: Deployment
  disconnectAfterDeploy?: boolean
  tunnel?: Tunnel
  opening?: symbol
}

function failure(message: string): { state: 'error', message: string } {
  return { state: 'error', message }
}

export class Sessions {
  private sessions = new Map<string, Session>()

  has(id: string) {
    return this.sessions.has(id)
  }

  private renew(id: string, session: Session) {
    clearTimeout(session.expiry)
    if (session.deployment?.state === 'running') return
    session.expiry = setTimeout(() => this.close(id), 120_000)
    session.expiry.unref()
  }

  close(id: string) {
    const session = this.sessions.get(id)
    if (!session) return
    this.sessions.delete(id)
    session.tunnel?.close()
    clearTimeout(session.expiry)
    session.client.destroy()
  }

  disconnect(id: string) {
    this.closePanel(id)
    const session = this.sessions.get(id)
    if (session?.deployment?.state === 'running') session.disconnectAfterDeploy = true
    else this.close(id)
  }

  closePanel(id: string) {
    const session = this.sessions.get(id)
    if (!session) return
    session.opening = undefined
    session.tunnel?.close()
    session.tunnel = undefined
  }

  async openPanel(id: string, path: string) {
    const session = this.sessions.get(id)
    if (!session) return failure('SSH 会话已断开，请重新连接。')
    if (session.opening) return failure('正在建立转发，请稍后重试。')
    if (session.deployment?.state === 'running') return failure('请等待部署结束。')
    const key = session.opening = Symbol()
    const cancelled = () => this.sessions.get(id) !== session || session.opening !== key
    this.renew(id, session)
    try {
      // Only forward the port of a verified CLI installation, never a client-supplied port.
      const result = await detect(session.client, path, false)
      if (result.state === 'error') return result
      const item = result.inventory.items.find(i => i.path === path && i.complete)
      if (!item?.port || (!item.pid && item.service?.active !== 'active'))
        return failure('未找到正在运行的 LLBot，请重新检测。')
      const status = await panel(session.client, item.port)
      if (status !== 'online' && status !== 'unset')
        return failure('无法确认远程面板身份，请检查 WebUI 和 SSH 转发权限。')
      if (cancelled()) return failure('已取消转发。')
      let tunnel = session.tunnel
      if (!tunnel || tunnel.path !== path || tunnel.port !== item.port) {
        tunnel = await listen(session.client, path, item.port)
        if (cancelled()) {
          tunnel.close()
          return failure('已取消转发。')
        }
        session.tunnel?.close()
        session.tunnel = tunnel
      }
      return { state: 'open' as const, url: tunnel.url }
    } catch {
      return failure('无法建立本地转发，请检查 SSH 连接和管理端监听权限。')
    } finally {
      if (!cancelled()) session.opening = undefined
    }
  }

  async publicPanel(id: string, request: PublicRequest) {
    const session = this.sessions.get(id)
    if (!session) return failure('SSH 会话已断开，请重新连接。')
    if (session.configuring || (request.action === 'enable' && session.deployment?.state === 'running'))
      return failure('正在配置服务，请稍后重试。')
    this.renew(id, session)
    session.configuring = request.action !== 'status'
    try {
      return await configurePublic(session.client, session.host, request)
    } finally {
      if (request.action !== 'status') session.configuring = false
    }
  }

  deployment(id: string, options?: Options): Deployment {
    const session = this.sessions.get(id)
    if (!session) return { state: 'error', step: 0, message: 'SSH 会话已断开。' }
    if (!options || session.deployment?.state === 'running') {
      return session.deployment ?? { state: 'error', step: 0, message: '没有部署任务。' }
    }
    if (session.configuring) return { state: 'error', step: 0, message: '正在配置公网访问，请稍后重试。' }
    const task: Deployment = { state: 'running', step: 1, message: '检查已有安装、系统架构、端口和权限' }
    session.deployment = task
    clearTimeout(session.expiry)
    void deploy(session.client, options, task).finally(() => {
      if (this.sessions.get(id) !== session) return
      if (session.disconnectAfterDeploy) this.close(id)
      else this.renew(id, session)
    })
    return task
  }

  dispose() {
    for (const id of this.sessions.keys()) this.close(id)
  }

  async connect(login: Login): Promise<Connection> {
    if (this.sessions.size >= 8) return failure('连接数量已达上限，请先断开闲置连接。')
    const id = randomUUID()
    const client = new ssh2.Client()
    const session = { client, host: login.host }
    this.sessions.set(id, session)
    return new Promise(resolve => {
      let denied: Connection | undefined
      let ready = false
      const fail = (result: Connection) => {
        clearTimeout(timer)
        this.close(id)
        resolve(denied ?? result)
      }
      const timer = setTimeout(() => fail(failure('连接超时，请检查地址和端口。')), 16000)
      client.on('error', (err: Error & { level?: string }) => {
        fail(failure(err.level === 'client-authentication'
          ? '认证失败，请检查用户名、密码和服务器的密码登录设置。'
          : '无法建立 SSH 连接，请检查地址、端口和网络。'))
      })
      client.once('close', () => {
        if (!ready) fail(failure('服务器已关闭连接。'))
        else this.close(id)
      })
      client.once('ready', () => {
        clearTimeout(timer)
        if (!this.sessions.has(id)) return client.destroy()
        ready = true
        this.renew(id, session)
        resolve({ state: 'connected', id })
      })
      try {
        client.connect({
          host: login.host, port: +login.port, username: login.user, password: login.password,
          readyTimeout: 15000, keepaliveInterval: 15000, keepaliveCountMax: 2,
          hostVerifier(key: Buffer) {
            const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
            if (login.fingerprint === fingerprint) return true
            denied = login.fingerprint
              ? failure('主机指纹已改变，已阻止登录。请先向服务器管理员核实。')
              : { state: 'verify', fingerprint }
            return false
          },
        })
      } catch { fail(failure('SSH 客户端启动失败。')) }
    })
  }

  async inspect(id: string, path: string, web: boolean): Promise<Detection> {
    const session = this.sessions.get(id)
    if (!session) return failure('SSH 会话已断开，请重新连接。')
    if (session.inspection) return failure('正在检测，请稍后重试。')
    this.renew(id, session)
    session.inspection = detect(session.client, path, web).finally(() => { session.inspection = undefined })
    return session.inspection
  }

  async snapshot(id: string): Promise<Snapshot> {
    const session = this.sessions.get(id)
    if (!session) return { state: 'closed' }
    this.renew(id, session)
    session.reading ??= collect(session.client).finally(() => { session.reading = undefined })
    try {
      return { state: 'ok', metrics: await session.reading }
    } catch {
      return { state: this.sessions.has(id) ? 'unavailable' : 'closed' }
    }
  }
}
