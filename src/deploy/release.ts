import { createHash } from 'node:crypto'
import { get } from 'node:https'
import { getCACertificates } from 'node:tls'

export type Arch = 'arm64' | 'x64'
export interface Asset { arch: Arch, version: string, size: number, url: string, sha256: string }
const repo = 'LuckyLilliaDev/LuckyLilliaBot'
const api = 'https://api.github.com/repos/' + repo + '/releases/latest'

export function parseRelease(data: unknown) {
  const { tag_name, draft, prerelease, assets } = data as Record<string, unknown>
  if (draft !== false || prerelease !== false || typeof tag_name !== 'string' ||
      !/^v?\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(tag_name) || !Array.isArray(assets)) throw Error('发行信息无效')
  const version = tag_name.replace(/^v/, '')
  const files: Partial<Record<Arch, Asset>> = {}
  for (const arch of ['x64', 'arm64'] as const) {
    const name = 'LuckyLillia-CLI-linux-' + arch + '.zip'
    const url = 'https://github.com/' + repo + '/releases/download/' + tag_name + '/' + name
    const file = assets.find(a => a?.name === name && a.browser_download_url === url)
    if (file && Number.isSafeInteger(file.size) && file.size > 0 && file.size <= 128 * 1024 * 1024 &&
        typeof file.digest === 'string' && /^sha256:[0-9a-f]{64}$/.test(file.digest)) {
      files[arch] = { arch, version, size: file.size, url, sha256: file.digest.slice(7) }
    }
  }
  if (!files.x64 && !files.arm64) throw Error('缺少可校验的 Linux 包')
  return { version, files }
}

let cached: ReturnType<typeof parseRelease> | undefined
let expires = 0
let pending: Promise<ReturnType<typeof parseRelease>> | undefined
export async function latest(refresh = false) {
  if (!refresh && cached && Date.now() < expires) return cached
  pending ??= fetchBytes(new URL(api), 2 * 1024 * 1024, AbortSignal.timeout(15000))
    .then(bytes => {
      cached = parseRelease(JSON.parse(bytes.toString()))
      expires = Date.now() + 300000
      return cached
    }).finally(() => { pending = undefined })
  return pending
}

function fetchBytes(url: URL, size: number, signal: AbortSignal, progress?: (percent: number) => void, redirects = 0): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (redirects > 4 || !['https://api.github.com', 'https://github.com', 'https://release-assets.githubusercontent.com',
      'https://objects.githubusercontent.com'].includes(url.origin)) {
      return reject(new Error('发行包下载地址异常'))
    }
    const ca = [...getCACertificates('default'), ...getCACertificates('system')]
    get(url, { signal, ca, headers: { 'User-Agent': 'LLBotRemoteDeploy' } }, response => {
      const code = response.statusCode ?? 0
      if (code >= 300 && code < 400 && response.headers.location) {
        response.destroy()
        try { resolve(fetchBytes(new URL(response.headers.location, url), size, signal, progress, redirects + 1)) }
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
        else { chunks.push(chunk); progress?.(Math.floor(received * 100 / size)) }
      })
      response.once('error', reject)
      response.once('end', () => resolve(Buffer.concat(chunks)))
    }).once('error', reject)
  })
}

export async function download(asset: Asset, progress?: (percent: number) => void) {
  const zip = await fetchBytes(new URL(asset.url), asset.size, AbortSignal.timeout(90000), progress)
  if (zip.length !== asset.size || createHash('sha256').update(zip).digest('hex') !== asset.sha256) {
    throw new Error('发行包校验失败')
  }
  return zip
}
