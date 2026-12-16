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

// This integration test includes multiple SSH handshakes and SFTP scans on both CI platforms.
it('在本机 SSH 服务器核对指纹后登录、采集指标并断开', async () => {
  const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
    .export({ format: 'pem', type: 'pkcs1' })
  let logins = 0
  const commands: string[] = []
  const path = "/home/user/Lucky Lillia's CLI"
  const core = path + '/bin/llbot'
  const files = new Map([
    [path + '/LuckyLillia.sh', ''],
    [core + '/llbot.js', ''],
    [core + '/llbot-core.js', ''],
    [core + '/llbot-manager.js', ''],
    [core + '/package.json', '{"name":"llonebot-dist","version":"9.0.13"}'],
    [core + '/data/manager.json', '{"gateway":{"port":4321}}'],
  ])
  const targets: string[] = []
  let authReason = 'required'
  let denyForward = false
  let denySftp = false
  const server = new ssh2.Server({ hostKeys: [privateKey] }, client => {
    client.on('error', () => {})
    client.on('authentication', auth => {
      if (auth.method !== 'password') return auth.reject(['password'])
      logins++
      if (auth.username === 'admin' && auth.password === 'fixture') auth.accept()
      else auth.reject(['password'])
    })
    client.on('tcpip', (open, deny, info) => {
      targets.push(info.destIP + ':' + info.destPort)
      if (denyForward) return deny()
      const channel = open()
      channel.once('data', (data: Buffer) => {
        if (data.toString().startsWith('GET / HTTP/1.1'))
          return channel.end('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nLLBot')
        channel.end('HTTP/1.1 403 Forbidden\r\nX-Webui-Auth: ' + authReason + '\r\nContent-Length: 0\r\n\r\n')
      })
    })
    client.on('session', accept => {
      const session = accept()
      session.on('sftp', (open, deny) => {
        if (denySftp) return deny()
        const s = open()
        const attrs = { mode: 0o100644, uid: 0, gid: 0, size: 0, atime: 0, mtime: 0 }
        s.on('REALPATH', (id, name) => {
          if (name === '/restricted') return s.status(id, 3)
          if (name !== path && name !== '.') return s.status(id, 2)
          s.name(id, [{ filename: name === '.' ? '/home/user' : path, longname: name, attrs }])
        })
        s.on('STAT', (id, name) => {
          const data = files.get(name)
          if (data === undefined) return s.status(id, 2)
          s.attrs(id, { ...attrs, size: Buffer.byteLength(data) })
        })
        s.on('OPEN', (id, name) => s.handle(id, Buffer.from(name)))
        s.on('READ', (id, handle, offset, length) => {
          const bytes = Buffer.from(files.get(handle.toString()) ?? '')
          if (offset >= bytes.length) return s.status(id, 1)
          s.data(id, bytes.subarray(offset, offset + length))
        })
        s.on('CLOSE', id => s.status(id, 0))
      })
      session.on('exec', (open, _deny, info) => {
        commands.push(info.command)
        const channel = open()
        if (info.command.includes('name=rd-webui-https.service')) {
          if (info.command.includes('openssl req')) {
            channel.write('ON\n# Ports 8443 4321\nsha256 Fingerprint=' + 'AB:'.repeat(31) + 'AB\n')
          } else channel.write('OFF\n')
          channel.exit(0)
          channel.end()
          return
        }
        if (info.command === inspectCommand) {
          channel.write('/proc/42\t' + core + '\tllbot-manager.js\t\ndone\n@system\nLoadState=not-found\n@user\nLoadState=not-found\n')
          channel.exit(0)
          channel.end()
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
    expect(await post('detect', session)).toMatchObject({
      state: 'ok', inventory: { items: [{ path, complete: true, version: '9.0.13',
        state: 'running', pid: 42, port: 4321, web: 'online' }], warnings: [] },
    })
    expect(targets).toEqual(['127.0.0.1:4321'])
    expect(commands).toEqual([probe, inspectCommand])
    expect(inspectCommand).not.toContain(path)
    expect((await post('detect', { ...session, path, web: false })).inventory.items[0].web).toBe('unchecked')
    expect(targets).toHaveLength(1)
    const openPanel = () => post('panel/open', { ...session, path, port: 9999 })
    expect((await post('panel/open', { ...session, path: '/missing' })).state).toBe('error')
    const opened = await openPanel()
    expect(opened.state).toBe('open')
    expect(opened.url).toMatch(/^http:\/\/llbot-[a-f0-9]{24}\.localhost:\d+\/$/)
    expect(await openPanel()).toEqual(opened)
    const local = (url: string) => 'http://127.0.0.1:' + new URL(url).port
    expect(await (await fetch(local(opened.url))).text()).toBe('LLBot')
    expect(new Set(targets)).toEqual(new Set(['127.0.0.1:4321']))
    await post('panel/close', session)
    await expect(fetch(local(opened.url))).rejects.toThrow()
    const publish = { ...session, path, action: 'enable', port: 8443 }
    expect(await post('panel/public', { ...publish, port: 99999 })).toBeUndefined()
    expect(await post('panel/public', { ...publish, port: 4321 })).toMatchObject({ state: 'error' })
    expect(await post('panel/public', { ...publish, target: 9999 })).toMatchObject({
      state: 'on', target: 4321, url: 'https://127.0.0.1:8443/', fingerprint: 'AB:'.repeat(31) + 'AB',
    })
    expect(commands.at(-1)).toContain('proxy.cjs 8443 4321 0.0.0.0')
    expect(commands.at(-1)).toContain('readlink "/proc/42/exe"')
    expect(commands.at(-1)).not.toContain(path)
    authReason = 'unset'
    expect(await post('panel/public', publish)).toMatchObject({ state: 'error' })
    expect(commands.at(-1)).toBe(inspectCommand)
    expect((await post('detect', session)).inventory.items[0].web).toBe('unset')
    const second = await openPanel()
    expect(second.state).toBe('open')
    denyForward = true
    expect((await openPanel()).state).toBe('error')
    expect((await post('detect', { ...session, path })).inventory.items[0].web).toBe('unreachable')
    const denied = await post('detect', { ...session, path: '/restricted' })
    expect(denied.inventory.warnings).toHaveLength(1)
    const options = { ...session, port: 3080 }
    const start = commands.length
    expect((await post('deploy', options)).state).toBe('running')
    expect((await post('deploy', options)).state).toBe('running')
    await vi.waitFor(async () => {
      expect(await post('deployment', session)).toMatchObject({ state: 'error', message: expect.stringContaining('已发现') })
    }, { timeout: 3000 })
    expect(commands.slice(start)).toEqual([inspectCommand])
    denySftp = true
    expect(await post('panel/public', { ...session, action: 'disable' })).toEqual({ state: 'off' })
    expect(commands.at(-1)).toContain('ctl stop "$name" && ctl disable')
    expect(await post('panel/public', { ...session, action: 'status' })).toEqual({ state: 'off' })
    expect((await post('detect', session)).state).toBe('error')
    await post('disconnect', session)
    await expect(fetch(local(second.url))).rejects.toThrow()
    expect((await openPanel()).state).toBe('error')
    expect((await post('deploy', options)).state).toBe('error')
    expect(await post('dashboard', session)).toEqual({ state: 'closed' })
  } finally {
    await app.dispose()
    server.close()
  }
}, 45000)
