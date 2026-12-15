import { EventEmitter } from 'node:events'
import type { Client } from 'ssh2'
import { beforeEach, expect, it, vi } from 'vitest'
import { deploy, validOptions, type Deployment } from '../src/deploy/index.js'
import { detect } from '../src/inspect.js'
import { download, latest, parseRelease } from '../src/deploy/release.js'
import { panel } from '../src/detection/webui.js'

vi.mock('../src/inspect.js', () => ({
  detect: vi.fn(),
}))
vi.mock('../src/deploy/release.js', async original => ({
  ...await original<typeof import('../src/deploy/release.js')>(), download: vi.fn(), latest: vi.fn(),
}))
vi.mock('../src/detection/webui.js', () => ({ panel: vi.fn() }))
vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }))

const options = { port: 4000 }
const name = 'LuckyLillia-CLI-linux-arm64.zip'
const file = {
  name, size: 3, digest: 'sha256:' + 'a'.repeat(64),
  browser_download_url: 'https://github.com/LuckyLilliaDev/LuckyLilliaBot/releases/download/v10.0.1/' + name,
}
const release = { tag_name: 'v10.0.1', draft: false, prerelease: false, assets: [file] }
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(detect).mockResolvedValue({ state: 'ok', inventory: { items: [], warnings: [] } })
  vi.mocked(latest).mockResolvedValue(parseRelease(release))
  vi.mocked(download).mockResolvedValue(Buffer.from('zip'))
  vi.mocked(panel).mockResolvedValue('online')
})

async function run(check = 0, install = 0, update = false) {
  const commands: string[] = []
  const task: Deployment = { state: 'running', step: 1, message: '' }
  let payload = ''
  const client = {
    exec(command: string, callback: (error: null, stream: EventEmitter) => void) {
      commands.push(command)
      const stream = Object.assign(new EventEmitter(), {
        stderr: { resume() {} },
        end(input?: Buffer) {
          if (input) payload = input.toString()
          if (input && update) stream.emit('data', Buffer.from('EXTRACT\nREGISTER\nBACK'))
          stream.emit('data', Buffer.from(!input ? 'DEST:/home/user/llbot\nREADY:arm64:user:login\n'
            : update ? 'UP:/home/user/llbot-backup.test\nSTARTED\n' : 'EXTRACT\nREGISTER\nSTARTED\n'))
          stream.emit('close', input ? install : check)
        },
      })
      callback(null, stream)
    },
  } as unknown as Client
  await deploy(client, update ? { update: true, path: '/home/user/llbot' } : options, task)
  return { commands, task, payload }
}

it('拒绝非法端口和旧版密码参数', () => {
  expect(validOptions(options)).toBe(true)
  for (const port of [1023, 65536, 3080.1, NaN]) expect(validOptions({ ...options, port })).toBe(false)
  const legacy = { ...options, password: 'old-password' }
  expect(validOptions(legacy)).toBe(false)
})

it('根据预检选择架构，仅用标准输入传递安装包，验证面板并提醒用户服务限制', async () => {
  const { commands, task, payload } = await run()
  expect(download).toHaveBeenCalledWith(expect.objectContaining({ arch: 'arm64', version: '10.0.1' }), expect.any(Function))
  expect(payload).toBe('zip')
  expect(commands.join('')).not.toContain('webui_token.txt')
  expect(panel).toHaveBeenCalledWith(expect.anything(), 4000)
  expect(task).toMatchObject({ state: 'ready', step: 6, message: expect.stringContaining('linger') })
})

it('端口冲突时跳过下载，校验失败时跳过面板探测', async () => {
  expect((await run(24)).task.message).toContain('端口')
  expect(download).not.toHaveBeenCalled()
  expect((await run(0, 27)).task.message).toContain('校验失败')
  expect(panel).not.toHaveBeenCalled()
})

it('面板持续不可达时保留已安装状态并提示排查', async () => {
  vi.mocked(panel).mockResolvedValue('unreachable')
  expect((await run()).task.state).toBe('warning')
  expect(panel).toHaveBeenCalledTimes(20)
})

it('拒绝预发布、非官方地址、无摘要和异常版本号', () => {
  for (const change of [{ prerelease: true }, { draft: true }, { tag_name: 'v10.0.1\n' },
    { assets: [{ ...file, digest: null }] }, { assets: [{ ...file, browser_download_url: 'https://example.org' }] }])
    expect(() => parseRelease({ ...release, ...change })).toThrow()
})

function existing(version: string, managed: boolean) {
  vi.mocked(detect).mockResolvedValue({ state: 'ok', inventory: { warnings: [], items: [{
    path: '/home/user/llbot', version, managed, complete: true, port: 4000, state: 'running',
    service: { name: 'llbot.service', active: 'active', enabled: 'enabled', scope: 'user' },
    pid: 42, web: 'unchecked',
  }] } })
}

it.each([
  ['9.99.9', true, 'ready'], ['10.0.1', true, 'error'], ['10.0.2', true, 'error'], ['9.0.0', false, 'error'],
] as const)('更新 %s，托管状态 %s', async (version, managed, expected) => {
  existing(version, managed)
  const { task, payload, commands } = await run(0, 0, true)
  expect(task.state).toBe(expected)
  if (expected === 'ready') {
    expect(task.backup).toBe('/home/user/llbot-backup.test')
    expect(payload).toBe('zip')
    expect(commands[1]).toContain('rollback')
    expect(commands[1]).not.toContain('webui_token.txt')
  } else expect(download).not.toHaveBeenCalled()
})

it('更新失败保留分段返回的备份路径，已恢复旧目录时不误报备份', async () => {
  existing('9.0.1', true)
  const interrupted = await run(0, 32, true)
  expect(interrupted.task).toMatchObject({ state: 'error', backup: '/home/user/llbot-backup.test' })
  const restored = await run(0, 31, true)
  expect(restored.task.backup).toBeUndefined()
  expect(restored.task.message).toContain('已恢复')
})

it('未设密码的原版 WebUI 可以完成首次部署', async () => {
  vi.mocked(panel).mockResolvedValue('unset')
  expect((await run()).task).toMatchObject({ state: 'ready', message: expect.stringContaining('设置密码') })
})
