import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { get } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { enableCommand } from '../src/public-panel.js'
import { proxy } from '../src/public-proxy.js'

it('only accepts validated addresses and distinct unprivileged ports', () => {
  expect(() => enableCommand("host'; echo x", 8443, 3080)).toThrow()
  expect(() => enableCommand('host', 8443, 3080, -1)).toThrow()
  expect(enableCommand('host', 8443, 3080)).not.toMatch(/python|proxy\.py/i)
  for (const port of [443, 3080, 65536, NaN, 1.2]) expect(() => enableCommand('host', port, 3080)).toThrow()
  expect(enableCommand('2001:db8::1', 8443, 3080)).toContain('subjectAltName=IP:2001:db8::1')
  expect(enableCommand('host.example', 8443, 3080)).toContain('subjectAltName=DNS:host.example')
})

const available = spawnSync('openssl', ['version']).status === 0
it.skipIf(!available)('relays HTTPS with the pinned certificate and blocks password setup', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rd-https-'))
  const host = '127.0.0.1'
  let reason = 'required'
  let visits = 0
  const server = createServer((req, res) => {
    if (req.url === '/api/config') res.writeHead(403, { 'X-WebUI-Auth': reason }).end()
    else { visits++; res.end('LLBot') }
  })
  let child: ReturnType<typeof spawn> | undefined
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=LLBot WebUI', '-addext', 'subjectAltName=IP:' + host, '-addext', 'basicConstraints=critical,CA:FALSE',
      '-keyout', 'key', '-out', 'cert'], { cwd: dir, stdio: 'pipe' })
    const ca = readFileSync(join(dir, 'cert'))
    writeFileSync(join(dir, 'panel.pem'), Buffer.concat([ca, readFileSync(join(dir, 'key'))]))
    server.listen(0, host)
    await once(server, 'listening')
    const target = (server.address() as AddressInfo).port
    writeFileSync(join(dir, 'proxy.cjs'), proxy)
    child = spawn(process.execPath, ['proxy.cjs', '0', String(target), host], {
      cwd: dir, env: { ...process.env, CREDENTIALS_DIRECTORY: dir },
    })
    const port = Number((await once(child.stdout!, 'data'))[0])
    const presented = spawnSync('openssl', ['s_client', '-connect', host + ':' + port], { input: '', timeout: 3000 })
    const fingerprint = (input: Buffer) => execFileSync('openssl', ['x509', '-noout', '-fingerprint', '-sha256'], { input, stdio: 'pipe' })
    expect(fingerprint(presented.stdout)).toEqual(fingerprint(ca))
    const request = () => new Promise<string>((resolve, reject) => {
      get({ host, port, ca, agent: false }, res => {
        let data = ''
        res.on('data', chunk => { data += chunk })
        res.on('end', () => resolve(data))
      }).on('error', reject)
    })
    expect(await request()).toBe('LLBot')
    reason = 'locked'
    expect(await request()).toBe('LLBot')
    reason = 'unset'
    await expect(request()).rejects.toThrow()
    expect(visits).toBe(2)
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 15000)
