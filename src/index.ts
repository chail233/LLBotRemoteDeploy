import type { Context } from '@luckylillia-dev/plugin-sdk'
import { Sessions, validLogin } from './ssh.js'
import { validPath } from './inspect.js'
import { latest } from './deploy/release.js'
import { validOptions } from './deploy/index.js'

export const name = 'remote-deploy'
export const inject = ['webuiServer']

export interface PluginStatus {
  platform: string
  arch: string
  node: string
}

const prefix = '/api/remote-deploy'

export function apply(ctx: Context) {
  const sessions = new Sessions()
  ctx.fiber.effect(() => () => sessions.dispose())
  ctx.webuiServer.route(prefix, {
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (['/connect', '/dashboard', '/disconnect', '/detect', '/deploy', '/deployment', '/release', '/update',
        '/panel/open', '/panel/close', '/panel/public'].some(action => path === prefix + action)) {
        if (request.method !== 'POST') {
          return Response.json({ success: false, message: '仅支持 POST' }, { status: 405, headers: { Allow: 'POST' } })
        }
        const body = await request.json().catch(() => null)
        const invalid = () => Response.json({ success: false, message: '连接参数无效' }, { status: 400 })
        if (path === prefix + '/connect') {
          if (!validLogin(body)) return invalid()
          return Response.json({ success: true, data: await sessions.connect(body) })
        }
        if (typeof body?.id !== 'string') return invalid()
        if (path === prefix + '/panel/public') {
          if (body.action === 'status' || body.action === 'disable')
            return Response.json({ success: true, data: await sessions.publicPanel(body.id, { action: body.action }) })
          if (body.action !== 'enable' || !body.path || !validPath(body.path) || !validOptions(body)) return invalid()
          return Response.json({ success: true, data: await sessions.publicPanel(body.id, {
            action: 'enable', path: body.path, port: body.port,
          }) })
        }
        if (path === prefix + '/panel/open') {
          if (!body.path || !validPath(body.path)) return invalid()
          return Response.json({ success: true, data: await sessions.openPanel(body.id, body.path) })
        }
        if (path === prefix + '/panel/close') {
          sessions.closePanel(body.id)
          return Response.json({ success: true, data: null })
        }
        if (path === prefix + '/release') {
          if (!sessions.has(body.id)) return invalid()
          try {
            const { version } = await latest(body.refresh === true)
            return Response.json({ success: true, data: { version } })
          } catch {
            return Response.json({ success: false, message: '无法获取 GitHub 最新正式版' }, { status: 502 })
          }
        }
        if (path === prefix + '/update') {
          if (!body.path || !validPath(body.path)) return invalid()
          return Response.json({ success: true, data: sessions.deployment(body.id, { update: true, path: body.path }) })
        }
        if (path === prefix + '/deploy') {
          if (!validOptions(body)) return invalid()
          return Response.json({ success: true, data: sessions.deployment(body.id, { port: body.port }) })
        }
        if (path === prefix + '/deployment') {
          return Response.json({ success: true, data: sessions.deployment(body.id) })
        }
        if (path === prefix + '/detect') {
          if (!validPath(body.path ?? '')) return invalid()
          return Response.json({ success: true, data: await sessions.inspect(body.id, body.path ?? '', body.web !== false) })
        }
        if (path === prefix + '/disconnect') {
          sessions.disconnect(body.id)
          return Response.json({ success: true, data: null })
        }
        return Response.json({ success: true, data: await sessions.snapshot(body.id) })
      }
      if (path !== prefix + '/status') {
        return Response.json({ success: false, message: '接口不存在' }, { status: 404 })
      }
      if (request.method !== 'GET') {
        return Response.json({ success: false, message: '仅支持 GET' }, {
          status: 405,
          headers: { Allow: 'GET' },
        })
      }

      const data: PluginStatus = {
        platform: process.platform,
        arch: process.arch,
        node: process.versions.node,
      }
      return Response.json({ success: true, data })
    },
  })
}
