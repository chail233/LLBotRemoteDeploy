import type { WebUIServer } from '@luckylillia-dev/plugin-sdk'
import { createTestApp } from '@luckylillia-dev/plugin-sdk/testing'
import { expect, it, vi } from 'vitest'
import * as plugin from '../src/index.js'

it('通过 LLBot 登录保护的路由提供管理端环境信息', async () => {
  const app = await createTestApp()
  try {
    const route = vi.fn<WebUIServer['route']>(() => () => {})
    app.ctx.provide('webuiServer', { route })
    await app.ctx.plugin(plugin)
    expect(route).toHaveBeenCalledWith('/api/remote-deploy', expect.any(Object))

    const [, handler] = route.mock.calls[0]
    const url = 'http://localhost/api/remote-deploy/status'
    const response = await handler.fetch(new Request(url))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { platform: process.platform, arch: process.arch, node: process.versions.node },
    })

    const post = await handler.fetch(new Request(url, { method: 'POST' }))
    expect(post.status).toBe(405)
    expect(post.headers.get('Allow')).toBe('GET')
    const stale = await handler.fetch(new Request(url.replace('/status', '/release'), {
      method: 'POST', body: JSON.stringify({ id: 'expired', refresh: true }),
    }))
    expect(stale.status).toBe(400)
    expect((await handler.fetch(new Request(url + '/unknown'))).status).toBe(404)
  } finally {
    await app.dispose()
  }
})
