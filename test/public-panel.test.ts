import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, mkdtempSync, openSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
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

it.skipIf(process.platform !== 'linux')('selects credentials and identifies missing remote tools before installation', () => {
  const script = enableCommand('127.0.0.1', 8443, 3080).split('# Prefer a shared runtime.')[0]
  function check(version: number, missing = '') {
    return spawnSync('/bin/sh', ['-c', `
id() { echo 0; }
systemctl() {
  if [ "$1" = --version ]; then echo "systemd $VERSION (test)"; else echo LoadState=not-found; fi
}
command() { [ "$2" != "$MISSING" ]; }
${script}
echo "$credentials"
`], { encoding: 'utf8', env: { ...process.env, VERSION: String(version), MISSING: missing } })
  }
  expect(check(235).status).toBe(50)
  for (const version of [236, 245, 246]) {
    expect(check(version).stdout).toContain('StandardInput=file:/etc/rd-webui-https/private/panel.pem\nEnvironment=RD_PEM_STDIN=1')
  }
  expect(check(247).stdout).toContain('LoadCredential=panel.pem:')
  expect(check(247, 'openssl').status).toBe(43)
  expect(check(247, 'timeout').status).toBe(48)
  expect(check(247, 'flock').status).toBe(49)
})

const available = spawnSync('openssl', ['version']).status === 0
it.skipIf(!available).each(['file', 'stdin'])('relays HTTPS and blocks password setup with PEM via %s', async mode => {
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
    const command = enableCommand(host, 8443, 3080)
    const config = command.split("<<'CERT_CONFIG'\n")[1].split('\nCERT_CONFIG')[0]
    expect(command).toContain('-config "$tmp/openssl.cnf"')
    expect(command).not.toContain('-addext')
    writeFileSync(join(dir, 'openssl.cnf'), config + '\n')
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '365',
      '-config', 'openssl.cnf', '-keyout', 'key', '-out', 'cert'], { cwd: dir, stdio: 'pipe' })
    const details = execFileSync('openssl', ['x509', '-in', 'cert', '-noout', '-text'], { cwd: dir, encoding: 'utf8' })
    expect(details.match(/X509v3 Basic Constraints/g)).toHaveLength(1)
    expect(details).toContain('CA:FALSE')
    expect(details).not.toContain('CA:TRUE')
    expect(details).toContain('TLS Web Server Authentication')
    expect(details).toContain('IP Address:' + host)
    const ca = readFileSync(join(dir, 'cert'))
    writeFileSync(join(dir, 'panel.pem'), Buffer.concat([ca, readFileSync(join(dir, 'key'))]))
    server.listen(0, host)
    await once(server, 'listening')
    const target = (server.address() as AddressInfo).port
    writeFileSync(join(dir, 'proxy.cjs'), proxy)
    const fd = mode === 'stdin' ? openSync(join(dir, 'panel.pem'), 'r') : undefined
    try {
      child = spawn(process.execPath, ['proxy.cjs', '0', String(target), host], {
        cwd: dir, stdio: [fd ?? 'ignore', 'pipe', 'pipe'],
        env: { ...process.env, CREDENTIALS_DIRECTORY: mode === 'file' ? dir : undefined, RD_PEM_STDIN: fd === undefined ? '0' : '1' },
      })
    } finally { if (fd !== undefined) closeSync(fd) }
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
