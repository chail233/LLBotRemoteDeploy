import type { Context } from '@luckylillia-dev/plugin-sdk'

export const name = 'remote-deploy'
export const inject = ['webuiServer']

export interface PluginStatus {
  platform: string
  arch: string
  node: string
}

const prefix = '/api/remote-deploy'

export function apply(ctx: Context) {
  ctx.webuiServer.route(prefix, {
    fetch(request) {
      if (new URL(request.url).pathname !== prefix + '/status') {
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
