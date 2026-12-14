import { generateKeyPairSync } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import ssh2 from 'ssh2'
import { expect, it, vi } from 'vitest'
import type { WebUIServer } from '@luckylillia-dev/plugin-sdk'
import { createTestApp } from '@luckylillia-dev/plugin-sdk/testing'
import * as plugin from '../src/index.js'
import { parseMetrics, probe } from '../src/metrics.js'
import { inspectCommand, validPath } from '../src/inspect.js'

it('只接受 Linux 绝对路径或当前用户主目录路径', () => {
  expect(validPath('/opt/My Bot')).toBe(true)
  expect(validPath('~/llbot')).toBe(true)
  expect(validPath('llbot')).toBe(false)
  expect(validPath('/opt/llbot\nother')).toBe(false)
})

const sample = 'edge-1\nx86_64\nDebian 12\n4\n0.42\n7200\n8192 2048\n10000 4000\n'

it('解析 Linux 资源数据并拒绝残缺输出', () => {
  expect(parseMetrics(sample)).toMatchObject({ load: 0.42, cores: 4, memory: { total: 8192, used: 6144 } })
  expect(() => parseMetrics('permission denied')).toThrow()
})

it('在本机 SSH 服务器核对指纹后登录、采集指标并断开', async () => {
  const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
    .export({ format: 'pem', type: 'pkcs1' })
  let logins = 0
  const commands: string[] = []
  const requests: string[] = []
  const server = new ssh2.Server({ hostKeys: [privateKey] }, client => {
    client.on('error', () => {})
    client.on('authentication', auth => {
      if (auth.method !== 'password') return auth.reject(['password'])
      logins++
      if (auth.username === 'admin' && auth.password === 'fixture') auth.accept()
      else auth.reject(['password'])
    })
    client.on('session', accept => {
      accept().on('exec', (open, _deny, info) => {
        commands.push(info.command)
        const channel = open()
        if (info.command === inspectCommand) {
          let body = ''
          channel.on('data', (buf: Buffer) => { body += buf.toString() })
          channel.on('end', () => {
            requests.push(body)
            channel.write(JSON.stringify({ items: [], warnings: [] }))
            channel.exit(0)
            channel.end()
          })
          return
        }
        channel.write(sample)
        channel.exit(0)
        channel.end()
      })
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const app = await createTestApp()
  try {
    const route = vi.fn<WebUIServer['route']>(() => () => {})
    app.ctx.provide('webuiServer', { route })
    await app.ctx.plugin(plugin)
    const [, handler] = route.mock.calls[0]
    async function post(path: string, body: object) {
      const response = await handler.fetch(new Request('http://localhost/api/remote-deploy/' + path, {
        method: 'POST', body: JSON.stringify(body),
      }))
      return (await response.json()).data
    }
    const login = { host: '127.0.0.1', port: String((server.address() as AddressInfo).port), user: 'admin', password: 'fixture' }
    const check = await post('connect', login)
    expect(check.state).toBe('verify')
    expect(check.fingerprint).toMatch(/^SHA256:/)
    expect((await post('connect', { ...login, fingerprint: 'SHA256:' + 'A'.repeat(43) })).state).toBe('error')
    expect(logins).toBe(0)
    const trusted = { ...login, fingerprint: check.fingerprint }
    expect((await post('connect', { ...trusted, password: 'wrong' })).state).toBe('error')
    const result = await post('connect', trusted)
    expect(result.state).toBe('connected')
    const session = { id: result.id }
    expect(await post('dashboard', session)).toEqual({ state: 'ok', metrics: parseMetrics(sample) })
    const path = "/home/user/Lucky Lillia's CLI"
    expect(await post('detect', { ...session, path })).toEqual({
      state: 'ok', inventory: { items: [], warnings: [] },
    })
    expect(requests.map(value => JSON.parse(value))).toEqual([{ path, web: true }])
    expect(commands).toEqual([probe, inspectCommand])
    expect(inspectCommand).not.toContain(path)
    await post('disconnect', session)
    expect(await post('dashboard', session)).toEqual({ state: 'closed' })
  } finally {
    await app.dispose()
    server.close()
  }
}, 15000)
