import { randomBytes } from 'node:crypto'
import { createServer, type Socket } from 'node:net'
import type { Client, ClientChannel } from 'ssh2'

const loopback = '127.0.0.1'

export interface Tunnel {
  url: string
  path: string
  port: number
  close: () => void
}

// Keep the original WebUI protocol intact, including WebSocket and streaming requests.
export function listen(client: Client, path: string, port: number): Promise<Tunnel> {
  return new Promise((resolve, reject) => {
    const sockets = new Set<Socket>()
    const server = createServer({ pauseOnConnect: true }, socket => {
      sockets.add(socket)
      let channel: ClientChannel | undefined
      const timeout = setTimeout(() => socket.destroy(), 10000)
      socket.on('error', () => socket.destroy())
      socket.once('close', () => {
        clearTimeout(timeout)
        sockets.delete(socket)
        channel?.destroy()
      })
      try {
        client.forwardOut(loopback, socket.remotePort ?? 0, loopback, port, (error, stream) => {
          clearTimeout(timeout)
          if (error) return socket.destroy()
          if (socket.destroyed) return stream.destroy()
          channel = stream
          stream.on('error', () => socket.destroy())
          stream.once('close', () => socket.end())
          socket.pipe(stream).pipe(socket)
        })
      } catch { socket.destroy() }
    })
    const close = () => {
      server.close()
      for (const socket of sockets) socket.destroy()
    }
    server.maxConnections = 48
    server.on('error', err => { close(); reject(err) })
    server.listen(0, loopback, () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        close()
        return reject(new Error('无法获取本地端口'))
      }
      // Separate browser cookie/storage namespaces for the local and remote panels.
      const url = 'http://llbot-' + randomBytes(12).toString('hex') + '.localhost:' + address.port + '/'
      resolve({ url, path, port, close })
    })
  })
}
