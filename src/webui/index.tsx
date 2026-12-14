import { useEffect, useState } from 'react'
import { usePluginContext, type WebUIContext } from '@luckylillia-dev/plugin-sdk/webui'
import type { PluginStatus } from '../index.js'

function RemoteDeployPage() {
  const ctx = usePluginContext()
  const [status, setStatus] = useState<PluginStatus>()
  const [error, setError] = useState(false)

  useEffect(() => {
    let active = true
    ctx.api<PluginStatus>('/api/remote-deploy/status').then(
      data => { if (active) setStatus(data) },
      () => { if (active) setError(true) },
    )
    return () => { active = false }
  }, [ctx])

  return (
    <section className="card" style={{ padding: 24, maxWidth: 680 }}>
      <h2 className="text-theme" style={{ margin: 0, fontSize: 18 }}>管理端环境</h2>
      <p role="status" className="text-theme-secondary">
        {error ? '无法读取插件状态，请检查插件日志。'
          : status ? `插件已连接 · ${status.platform} / ${status.arch} · Node.js ${status.node}`
          : '正在连接插件…'}
      </p>
      <p className="text-theme-muted" style={{ marginBottom: 0 }}>
        当前为开发预览版，尚未接入 SSH 和远程部署功能。
      </p>
    </section>
  )
}

export default function apply(ctx: WebUIContext) {
  ctx.page({ id: 'deploy', title: '远程部署', icon: 'server', component: RemoteDeployPage })
}
