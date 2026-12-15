import { expect, it } from 'vitest'
import { inspectRoot } from '../src/detection/filesystem.js'
import { processes } from '../src/detection/process.js'
import { services } from '../src/detection/systemd.js'
import { inspectCommand } from '../src/inspect.js'

const path = '/opt/llbot'
const core = path + '/bin/llbot'
function fixture() {
  const files = new Set<string>()
  const records = new Map<string, Record<string, unknown>>()
  const fs = {
    root: async (dir: string) => dir,
    file: async (name: string) => files.has(name),
    json: async (name: string) => records.get(name) ?? {},
  }
  const warnings = new Set<string>()
  function install() {
    files.add(path + '/LuckyLillia.sh')
    for (const entry of ['llbot.js', 'llbot-manager.js', 'llbot-core.js']) files.add(core + '/' + entry)
    records.set(core + '/package.json', { name: '@luckylillia-dev/luckylillia', version: '9.0.13' })
  }
  return { files, records, fs, warnings, install }
}

it('识别缺失、部分安装、已停止和部署记录', async () => {
  const { files, records, fs, warnings, install } = fixture()
  expect(await inspectRoot(fs, path, undefined, undefined, warnings)).toBeUndefined()
  files.add(path + '/LuckyLillia.sh')
  expect(await inspectRoot(fs, path, undefined, undefined, warnings)).toMatchObject({ complete: false, state: 'unknown' })
  install()
  files.add(path + '/.remote-deploy.json')
  records.set(path + '/.remote-deploy.json', {
    managedBy: 'luckylillia-plugin-remote-deploy', installType: 'cli', schemaVersion: 1, webuiPort: 4080,
  })
  const service = { name: 'llbot.service', scope: 'system', enabled: 'enabled', active: 'inactive' }
  expect(await inspectRoot(fs, path, undefined, service, warnings)).toMatchObject({
    complete: true, state: 'stopped', managed: true, web: 'unchecked', port: 4080,
  })
})

it('进程不可读时保留未知状态，配置端口异常时禁止探测', async () => {
  const { records, fs, warnings, install } = fixture()
  install()
  expect((await inspectRoot(fs, path, undefined, undefined, warnings))?.state).toBe('idle')
  processes('denied\ndone', warnings)
  records.set(core + '/data/manager.json', { gateway: { port: 90000 } })
  expect(await inspectRoot(fs, path, undefined, undefined, warnings)).toMatchObject({ state: 'unknown', port: null })
})

it('能合并多个进程，优先采用管理器 PID 与命令行端口', async () => {
  const { records, fs, warnings, install } = fixture()
  install()
  const running = processes([
    '/proc/1\t' + core + '\tllbot.js\t3344',
    '/proc/2\t/\t' + core + '/llbot-manager.js\t',
    '/proc/3\t/opt/unrelated\tllbot-core.js\t',
    'done',
  ].join('\n'), warnings)
  expect(running.size).toBe(1)
  records.set(core + '/data/manager.json', { gateway: { port: 8888 } })
  expect(await inspectRoot(fs, path, running.get(path), undefined, warnings))
    .toMatchObject({ pid: 2, state: 'running', port: 3344 })
})

it('可从用户级启动脚本及系统级工作目录识别服务', () => {
  const warnings = new Set<string>()
  const units = services([
    '@system', 'LoadState=loaded', 'Id=llbot.service', 'WorkingDirectory=/opt/demo/bin/llbot',
    '@user', 'LoadState=loaded', 'Id=llbot-user.service', 'Launcher=/opt/llbot/LuckyLillia.sh',
    'UnitFileState=enabled', 'ActiveState=active',
  ].join('\n'), warnings)
  expect(units.get('/opt/demo')?.scope).toBe('system')
  expect(units.get(path)).toMatchObject({ scope: 'user', enabled: 'enabled', active: 'active' })
  expect(warnings.size).toBe(0)
  expect(inspectCommand).not.toMatch(/python|node -e|curl/i)
})
