import { EventEmitter } from 'node:events'
import type { Client } from 'ssh2'
import { beforeEach, expect, it, vi } from 'vitest'
import { deploy, validOptions, type Deployment } from '../src/deploy/index.js'
import { download } from '../src/deploy/release.js'
import { panel } from '../src/detection/webui.js'

vi.mock('../src/inspect.js', () => ({
  detect: async () => ({ state: 'ok', inventory: { items: [], warnings: [] } }),
}))
vi.mock('../src/deploy/release.js', async original => ({
  ...await original<typeof import('../src/deploy/release.js')>(), download: vi.fn(),
}))
vi.mock('../src/detection/webui.js', () => ({ panel: vi.fn() }))
vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }))

const options = { port: 4000, password: 'test $() "secret"' }
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(download).mockResolvedValue(Buffer.from('zip'))
  vi.mocked(panel).mockResolvedValue('online')
})

async function run(check = 0, install = 0) {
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
          stream.emit('data', Buffer.from(input ? 'EXTRACT\nREGISTER\nSTARTED\n' : 'READY:arm64:user:login\n'))
          stream.emit('close', input ? install : check)
        },
      })
      callback(null, stream)
    },
  } as unknown as Client
  await deploy(client, options, task)
  return { commands, task, payload }
}

it('拒绝非法端口和分行密码', () => {
  expect(validOptions(options)).toBe(true)
  for (const port of [1023, 65536, 3080.1, NaN]) expect(validOptions({ ...options, port })).toBe(false)
  for (const password of ['short', ' ' + options.password, 'abc\n' + options.password])
    expect(validOptions({ ...options, password })).toBe(false)
})

it('根据预检选择架构，仅用标准输入传递密码和包，验证面板并提醒用户服务限制', async () => {
  const { commands, task, payload } = await run()
  expect(download).toHaveBeenCalledWith('arm64')
  expect(payload).toBe(options.password + '\nzip')
  expect(task.message).not.toContain(options.password)
  expect(commands.join('')).not.toContain(options.password)
  expect(panel).toHaveBeenCalledWith(expect.anything(), 4000, true)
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
