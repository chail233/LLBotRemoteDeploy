import { expect, it } from 'vitest'
import { command, empty } from '../src/webui/profile.js'

const profile = { ...empty, user: 'alice', host: 'example.org', password: 'test-only' }

it('只在 SSH 命令中包含用户名、端口和主机', () => {
  expect(command(profile)).toBe('ssh -p 22 alice@example.org')
  expect(command({ ...profile, host: '2001:db8::1', port: '2222' }))
    .toBe('ssh -p 2222 alice@2001:db8::1')
})

it.each([
  { host: 'https://example.org' }, { host: '-v' }, { host: 'a;whoami' },
  { user: '-oProxyCommand' }, { user: 'user name' }, { port: '0' },
  { port: '65536' }, { port: '2e3' }, { host: 'host:22' },
])('拒绝不安全或格式错误的命令参数 %j', fields => {
  expect(command({ ...profile, ...fields })).toBe('')
})
