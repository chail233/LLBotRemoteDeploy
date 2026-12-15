import { useEffect, useState } from 'react'
import type { WebUIContext } from '@luckylillia-dev/plugin-sdk/webui'
import type { Snapshot } from '../ssh.js'
import type { Metrics } from '../metrics.js'
import { LLBotPanel } from './llbot.js'

function Usage({ label, value }: { label: string, value: Metrics['disk'] }) {
  const percent = Math.round(value.used / value.total * 100)
  const gib = (n: number) => (n / 1048576).toFixed(2)
  return <article>
    <span>{label}</span>
    <strong>{percent}%</strong>
    <progress max={100} value={percent} aria-label={label} />
    <p>{gib(value.used)} / {gib(value.total)} GiB</p>
  </article>
}

interface Props {
  id: string
  target: string
  ctx: WebUIContext
  onExit: (message: string) => void
}

export function Dashboard({ id, target, ctx, onExit }: Props) {
  const [metrics, setMetrics] = useState<Metrics>()
  const [error, setError] = useState('')
  const [stamp, setStamp] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [deploying, setDeploying] = useState(false)

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      setBusy(true)
      try {
        const result = await ctx.api<Snapshot>('/api/remote-deploy/dashboard', { method: 'POST', body: { id } })
        if (!active) return
        if (result.state === 'closed') return onExit('SSH 会话已断开，请重新连接。')
        if (result.state === 'ok') {
          setMetrics(result.metrics)
          setStamp(new Date().toLocaleTimeString())
          setError('')
        } else setError('SSH 已连接，无法读取 Linux 指标。请检查命令执行权限和 /proc。')
      } catch {
        if (active) setError('管理端暂时无响应，正在等待重试。')
      }
      if (!active) return
      setBusy(false)
      timer = setTimeout(poll, 10000)
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [ctx, id, refresh, onExit])

  return <section className="card rd-server rd-dashboard text-theme">
    <header>
      <div>
        <div className="rd-state">{error ? '更新异常' : '●  SSH 已连接'}</div>
        <h2>{metrics?.hostname ?? '服务器仪表盘'}</h2>
        <p>{target}</p>
      </div>
      <button className="btn-glass" disabled={deploying} onClick={() => onExit('')}>断开连接</button>
    </header>
    {error && <div role="alert">{error}</div>}
    {metrics && <>
      <div className="rd-system">
        <span>{metrics.os}</span><span>{metrics.arch}</span>
        <span>已运行 {Math.floor(metrics.uptime / 86400)} 天 {Math.floor(metrics.uptime / 3600) % 24} 小时 {Math.floor(metrics.uptime / 60) % 60} 分钟</span>
      </div>
      <div className="rd-stats">
        <article>
          <span>1 分钟平均负载</span>
          <strong>{metrics.load.toFixed(2)}</strong>
          <p>{metrics.cores} 个逻辑 CPU</p>
        </article>
        <Usage label="内存" value={metrics.memory} />
        <Usage label="根分区 /" value={metrics.disk} />
      </div>
    </>}
    <footer className="rd-command">
      <span className="text-theme-secondary">{stamp ? '上次更新 ' + stamp : '等待首次采集'} · 每 10 秒刷新</span>
      <button className="btn-glass" disabled={busy} onClick={() => setRefresh(refresh + 1)}>{busy ? '读取中…' : '立即刷新'}</button>
    </footer>
    <LLBotPanel ctx={ctx} id={id} deploying={deploying} onBusy={setDeploying} />
  </section>
}
