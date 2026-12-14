import type { Client, ClientChannel } from 'ssh2'

// Constant read-only probe. All sizes use KiB. Never interpolate user input here.
export const probe = `export LC_ALL=C
uname -n
uname -m
awk -F= '/^PRETTY_NAME=/{gsub(/"/,"",$2); print $2; exit}' /etc/os-release
getconf _NPROCESSORS_ONLN
awk '{print $1}' /proc/loadavg
awk '{print int($1)}' /proc/uptime
awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} END{print t,a}' /proc/meminfo
df -Pk / | awk 'END {print $2,$3}'`

export function parseMetrics(output: string) {
  const lines = output.trimEnd().split(/\r?\n/)
  const [hostname, arch, os, cores, load, uptime, memory, disk] = lines
  const [total, available] = memory?.split(/\s+/).map(Number) ?? []
  const [size, used] = disk?.split(/\s+/).map(Number) ?? []
  if (lines.length !== 8 || !hostname || !arch ||
    ![cores, load, uptime, total, available, size, used].every(n =>
      n !== '' && Number.isFinite(Number(n)) && Number(n) >= 0) ||
    !total || !size || !Number(cores) || available > total || used > size) {
    throw new Error('无法读取 Linux 资源信息')
  }
  return {
    hostname, arch, os: os || 'Linux', cores: Number(cores), load: Number(load), uptime: Number(uptime),
    memory: { total, used: total - available }, disk: { total: size, used },
  }
}

export type Metrics = ReturnType<typeof parseMetrics>

export function collect(client: Client): Promise<Metrics> {
  return new Promise((resolve, reject) => {
    let stream: ClientChannel | undefined
    let done = false
    let output = ''
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (!ok) {
        stream?.close()
        reject(new Error('资源采集失败'))
        return
      }
      try { resolve(parseMetrics(output)) } catch (error) { reject(error) }
    }
    const timer = setTimeout(() => finish(false), 8000)
    try {
      client.exec(probe, (error, channel) => {
        if (error) return finish(false)
        if (done) return channel.close()
        stream = channel
        channel.stderr.resume()
        channel.on('data', (chunk: Buffer) => {
          output += chunk.toString()
          if (output.length > 8192) finish(false)
        })
        channel.once('error', () => finish(false))
        channel.once('close', () => finish(true))
      })
    } catch { finish(false) }
  })
}
