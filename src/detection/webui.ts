import { get } from 'node:http'
import type { Client, ClientChannel } from 'ssh2'
import type { Installation } from './types.js'

export function panel(client: Client, port: number, requirePassword = false): Promise<Installation['web']> {
  return new Promise(resolve => {
    let socket: ClientChannel | undefined
    let done = false
    const finish = (status: Installation['web']) => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket?.destroy()
      resolve(status)
    }
    const timer = setTimeout(() => finish('unreachable'), 2500)
    const host = '127.0.0.1'
    try {
      client.forwardOut(host, 0, host, port, (err, stream) => {
        if (err) return finish('unreachable')
        if (done) return stream.destroy()
        socket = stream
        stream.on('error', () => finish('unreachable'))
        // Supply the existing SSH channel. Never open a local TCP socket or follow redirects.
        const req = get({ host, port, path: '/api/config', createConnection: () => stream }, res => {
          const reason = res.headers['x-webui-auth']
          const auth = res.statusCode === 401 || res.statusCode === 403
          const recognized = reason === 'required' || reason === 'locked' || (!requirePassword && reason === 'unset')
          finish(auth && recognized ? 'online' : 'unknown')
          res.destroy()
        })
        req.on('error', () => finish('unreachable'))
      })
    } catch { finish('unreachable') }
  })
}
