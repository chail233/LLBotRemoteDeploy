// Run with Node on Linux and an active user systemd session, after building the plugin.
// Limit the test listener to loopback and use a unique runtime-only unit.
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { get } from 'node:https'
import { connect } from 'node:tls'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const { enableCommand, configurePublic } = await import(resolve(process.argv[2] || 'lib', 'public-panel.js'))
assert(process.platform === 'linux' && process.getuid() !== 0)
const base = '/run/user/' + process.getuid()
assert.equal(statSync(base).uid, process.getuid())
const name = 'rd-test-' + randomUUID()
const unit = name + '.service'
const file = join(base, 'systemd/user', unit)
const dir = join(base, name)
assert(!existsSync(file) && !existsSync(dir))
const host = '127.0.0.1'
let reason = 'required'
let source
const server = createServer((req, res) => {
  source = req.socket.remoteAddress
  if (req.url === '/api/config') res.writeHead(403, { 'X-WebUI-Auth': reason }).end()
  else res.end('LLBot test')
})
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
  socket.write(Buffer.from([129, 2, 79, 75]))
  socket.on('error', () => socket.destroy())
  socket.on('data', () => socket.end(Buffer.from([136, 0])))
})
async function listen(listener) {
  listener.listen(0, host)
  await once(listener, 'listening')
  return listener.address().port
}
const target = await listen(server)
const reserved = createServer()
const port = await listen(reserved)
reserved.close()
const ctl = (...args) => execFileSync('systemctl', ['--user', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim()
function isolate(command) {
  return command.replaceAll('rd-webui-https', name)
    .replace('base="$HOME/.config"', 'base=' + base)
    .replace('ctl enable ', 'ctl --runtime enable ')
    .replaceAll('ctl disable ', 'ctl --runtime disable ')
    .replaceAll('0.0.0.0', host)
}
const client = {
  exec(command, ready) {
    const child = spawn('/bin/sh', ['-c', isolate(command)])
    const stream = child.stdin
    // ssh2 normally exposes stdin, stdout and exit status on one channel.
    const channel = Object.assign(child, { end: () => stream.end(), close: () => child.kill() })
    child.stdout.on('data', chunk => channel.emit('data', chunk))
    ready(null, channel)
  },
}
const action = action => configurePublic(client, host, { action })
const options = { host, port, servername: '', timeout: 3000 }
async function handshake(settings) {
  const socket = connect({ ...options, ...settings })
  socket.on('timeout', () => socket.destroy(Error('timeout')))
  try {
    await once(socket, 'secureConnect')
    return socket.getProtocol()
  } finally { socket.destroy() }
}
const run = command => execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8', timeout: 18000, stdio: 'pipe' })
try {
  assert.deepEqual(await action('status'), { state: 'off' })
  const command = isolate(enableCommand(host, port, target, process.pid))
  assert(!command.includes('0.0.0.0') && command.includes('proxy.cjs ' + port + ' ' + target + ' ' + host))
  assert(command.includes('base=' + base) && command.includes('name=' + unit))
  const result = run(command)
  assert.match(result, /^ON\n/)
  const status = await action('status')
  assert.equal(status.state, 'on')
  assert.equal(status.target, target)
  assert.equal(status.port, port)
  const pid = Number(ctl('show', unit, '-p', 'MainPID', '--value'))
  assert.equal(statSync('/proc/' + pid).uid, process.getuid())
  const pem = join(dir, 'private/panel.pem')
  assert.equal(statSync(pem).mode & 511, 384)
  assert.equal(statSync(join(dir, 'private')).mode & 511, 448)
  console.log('PASS systemd start/status, non-root UID, key 0600, private directory 0700')
  const ca = readFileSync(pem)
  const { X509Certificate } = await import('node:crypto')
  assert.equal(new X509Certificate(ca).fingerprint256, status.fingerprint)
  await assert.rejects(handshake({}), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
  for (const version of ['TLSv1.2', 'TLSv1.3'])
    assert.equal(await handshake({ ca, maxVersion: version }), version)
  await assert.rejects(handshake({ ca, minVersion: 'TLSv1', maxVersion: 'TLSv1.1' }))
  console.log('PASS fingerprint, untrusted cert rejected, TLS 1.2/1.3 accepted, legacy handshake rejected')
  const request = path => new Promise((resolve, reject) => {
    get({ ...options, ca, path, agent: false }, res => {
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve([res.statusCode, data]))
    }).on('error', reject).on('timeout', function () { this.destroy(Error('timeout')) })
  })
  assert.deepEqual(await request('/'), [200, 'LLBot test'])
  assert.equal(source, host)
  assert.deepEqual(await request('/api/config'), [403, ''])
  const ws = connect({ ...options, ca })
  await once(ws, 'secureConnect')
  ws.write('GET /ws HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n')
  let data = Buffer.alloc(0)
  ws.on('timeout', () => ws.destroy(Error('WS timeout')))
  while (!data.includes(Buffer.from([129, 2, 79, 75]))) data = Buffer.concat([data, (await once(ws, 'data'))[0]])
  assert.match(data.toString(), /^HTTP\/1.1 101/)
  ws.destroy()
  reason = 'unset'
  await assert.rejects(request('/'), { code: 'ECONNRESET' })
  reason = 'required'
  assert.deepEqual(await request('/'), [200, 'LLBot test'])
  console.log('PASS HTTPS, HTTP 403, WebSocket upgrade and frame, setup blocked, recovery')
  assert.deepEqual(await action('disable'), { state: 'off' })
  assert.deepEqual(await action('status'), { state: 'off' })
  await assert.rejects(handshake({ ca }), { code: 'ECONNREFUSED' })
  console.log('PASS stop, disabled status and listener closed')
  const occupied = createServer()
  occupied.listen(port, host)
  await once(occupied, 'listening')
  try {
    assert.throws(() => run(command), { status: 46 })
    assert.deepEqual(await action('status'), { state: 'off' })
  } finally { occupied.close() }
  assert.match(run(command), /^ON\n/)
  const next = await action('status')
  assert.equal(next.state, 'on')
  assert.notEqual(next.fingerprint, status.fingerprint)
  await assert.rejects(handshake({ ca }), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
  assert.deepEqual(await action('disable'), { state: 'off' })
  console.log('PASS occupied port rollback, fresh certificate after re-enable, old pin rejected')
} finally {
  server.close()
  try { ctl('--runtime', 'disable', '--now', unit) } catch {}
  if (existsSync(file)) unlinkSync(file)
  rmSync(dir, { recursive: true, force: true })
  ctl('daemon-reload')
}
