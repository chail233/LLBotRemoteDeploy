import { useEffect, useState } from 'react'
import type { WebUIContext } from '@luckylillia-dev/plugin-sdk/webui'
import type { Installation } from '../detection/types.js'
import type { PublicRequest, PublicResult } from '../public-panel.js'

export function PublicPanel({ ctx, id, items, disabled }: {
  ctx: WebUIContext, id: string, items: Installation[], disabled: boolean
}) {
  const [result, setResult] = useState<PublicResult>()
  const [pending, setPending] = useState(true)
  const [port, setPort] = useState('8443')
  const candidates = items.filter(item => item.complete && item.port && item.web === 'online')

  async function send(request: PublicRequest) {
    setPending(true)
    try {
      setResult(await ctx.api<PublicResult>('/api/remote-deploy/panel/public', {
        method: 'POST', body: { id, ...request },
      }))
    } catch {
      setResult({ state: 'error', message: '无法确认公网状态，请刷新或重新连接 SSH。' })
    } finally { setPending(false) }
  }

  useEffect(() => { void send({ action: 'status' }) }, [id])
  const service = result && 'port' in result ? result : undefined
  const valid = /^\d{1,5}$/.test(port) && +port >= 1024 && +port <= 65535
  return <div className="rd-install">
    <div className="rd-command">
      <strong>公网访问 · 自签名 HTTPS</strong>
      <span role="status">{pending ? '正在处理…' : result?.state === 'on' ? '已开启'
        : result?.state === 'off' ? '已关闭' : result?.state === 'failed' ? '服务异常' : '状态未知'}</span>
      <button className="btn-glass" disabled={pending} onClick={() => send({ action: 'status' })}>刷新状态</button>
    </div>
    {result?.state === 'error' && <p role="alert">{result.message}</p>}
    {result?.state === 'off' && <>
      {candidates.length ? <>
        <p>开放后任何能连接该端口的人都可访问登录页。请使用强密码。断开 SSH 后仍保持开放。</p>
        <form onSubmit={event => event.preventDefault()}>
          <label>HTTPS 端口（1024–65535）
            <input className="input-field" type="number" min="1024" max="65535" value={port}
              onChange={event => setPort(event.target.value)} />
          </label>
          {candidates.map(item => <button key={item.path} type="button" className="btn-primary"
            disabled={pending || disabled || !valid || +port === item.port} onClick={() => {
              if (window.confirm('将 ' + item.path + ' 的 WebUI 开放到公网端口 ' + port + '？断开 SSH 后仍保持开放。'))
                void send({ action: 'enable', path: item.path, port: +port })
            }}>对公网开放 WebUI{candidates.length > 1 && ' · ' + item.path}</button>)}
        </form>
        {(!valid || candidates.some(item => +port === item.port)) && <p role="alert">请选择有效且与目标面板不同的端口。</p>}
      </> : <p>请先启动 LLBot，通过 SSH 转发设置面板密码，等待检测显示「可访问」。</p>}
    </>}
    {service && <>
      <p>HTTPS {service.port} → 127.0.0.1:{service.target} · 断开 SSH 后仍保持配置。</p>
      {service.state === 'on' && service.fingerprint ? <>
        <a href={service.url} target="_blank" rel="noopener noreferrer">{service.url} ↗</a>
        <p>浏览器会提示证书不受信任。登录前请核对证书 SHA-256 指纹，不一致时请勿继续。</p>
        <code>{service.fingerprint}</code>
        <p>地址取自 SSH 主机。请确认公网地址和防火墙，仅向需要的来源放行 TCP {service.port}。</p>
      </> : <p role="alert">无法确认服务或证书，请检查远端服务日志，或关闭后重新开启。</p>}
    </>}
    {result && result.state !== 'off' && <button className="btn-glass" disabled={pending}
      onClick={() => send({ action: 'disable' })}>关闭公网访问</button>}
  </div>
}
