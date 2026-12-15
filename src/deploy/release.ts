import { createHash } from 'node:crypto'
import { get } from 'node:https'
import { getCACertificates } from 'node:tls'

export const version = '9.0.13'

// Pinned to the SHA-256 digests published with LuckyLilliaBot v9.0.13.
const releases = {
  x64: { size: 3369806, sha256: 'a628e6c4b6a786c7658b3338903bad8703d1e85e64e4b1e3b5d738d4c07e9bbd' },
  arm64: { size: 3320440, sha256: '5afbe97624ccbb8fa337ab5746b4296586898f0cd95841334221a5a359fe9e46' },
}

export type Arch = keyof typeof releases
export function release(arch: Arch) {
  return {
    ...releases[arch],
    url: `https://github.com/LuckyLilliaDev/LuckyLilliaBot/releases/download/v${version}/LuckyLillia-CLI-linux-${arch}.zip`,
  }
}

function fetchZip(url: URL, size: number, signal: AbortSignal, redirects = 0): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (redirects > 4 || !['https://github.com', 'https://release-assets.githubusercontent.com',
      'https://objects.githubusercontent.com'].includes(url.origin)) {
      return reject(new Error('发行包下载地址异常'))
    }
    const ca = [...getCACertificates('default'), ...getCACertificates('system')]
    get(url, { signal, ca, headers: { 'User-Agent': 'LLBotRemoteDeploy' } }, response => {
      const code = response.statusCode ?? 0
      if (code >= 300 && code < 400 && response.headers.location) {
        response.destroy()
        try { resolve(fetchZip(new URL(response.headers.location, url), size, signal, redirects + 1)) }
        catch (error) { reject(error) }
        return
      }
      if (code !== 200) {
        response.destroy()
        return reject(new Error('HTTP ' + code))
      }
      const chunks: Buffer[] = []
      let received = 0
      response.on('data', (chunk: Buffer) => {
        received += chunk.length
        if (received > size) response.destroy(new Error('发行包大小异常'))
        else chunks.push(chunk)
      })
      response.once('error', reject)
      response.once('end', () => resolve(Buffer.concat(chunks)))
    }).once('error', reject)
  })
}

export async function download(arch: Arch) {
  const asset = release(arch)
  const zip = await fetchZip(new URL(asset.url), asset.size, AbortSignal.timeout(90000))
  if (zip.length !== asset.size || createHash('sha256').update(zip).digest('hex') !== asset.sha256) {
    throw new Error('发行包校验失败')
  }
  return zip
}
