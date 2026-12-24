// Installed on the SSH host. Relay the byte stream so WebSocket upgrades also work.
export const proxy = `
const { closeSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const { get } = require('node:http')
const { connect } = require('node:net')
const { createServer } = require('node:tls')

const [port, target, bind] = process.argv.slice(2)
const fromStdin = process.env.RD_PEM_STDIN === '1'
const pem = readFileSync(fromStdin ? 0 : join(process.env.CREDENTIALS_DIRECTORY, 'panel.pem'))
if (fromStdin) closeSync(0)
const upstream = { host: '127.0.0.1', port: Number(target) }
const server = createServer({
  key: pem, cert: pem, minVersion: 'TLSv1.2', handshakeTimeout: 10000,
}, socket => {
  socket.on('error', () => socket.destroy())
  // A reset or replaced installation must not expose first-time password setup.
  const probe = get({ ...upstream, path: '/api/config', agent: false }, response => {
    const reason = response.headers['x-webui-auth']
    response.destroy()
    if (socket.destroyed || ![401, 403].includes(response.statusCode) ||
        !['required', 'locked'].includes(reason)) return socket.destroy()

    const peer = connect(upstream)
    peer.setTimeout(3000, () => peer.destroy())
    peer.once('connect', () => {
      peer.setTimeout(0)
      socket.pipe(peer).pipe(socket)
    })
    peer.on('error', () => socket.destroy())
    peer.once('close', () => socket.end())
    socket.once('close', () => peer.destroy())
  })
  probe.setTimeout(3000, () => probe.destroy())
  probe.on('error', () => socket.destroy())
  socket.once('close', () => probe.destroy())
})
server.listen(Number(port), bind, () => console.log(server.address().port))
`
