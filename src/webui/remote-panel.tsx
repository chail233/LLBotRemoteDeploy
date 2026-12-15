import { useState } from 'react'
import type { WebUIContext } from '@luckylillia-dev/plugin-sdk/webui'
import type { Installation } from '../detection/types.js'

type OpenResult = { state: 'open', url: string } | { state: 'error', message: string }

export function RemotePanel({ ctx, id, items, disabled }: {
  ctx: WebUIContext, id: string, items: Installation[], disabled: boolean
}) {
  const [tunnel, setTunnel] = useState<{ path: string, url: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const candidates = items.filter(item => item.complete && item.port && (item.web === 'online' || item.web === 'unset'))
  if (!tunnel && !busy && !error && !candidates.length) return null

  async function open(path: string) {
    if (busy) return
    setBusy(true)
    setError('')
    // Reserve the tab while the click still counts as a browser user gesture.
    const tab = window.open('about:blank', '_blank')
    try {
      if (tab) {
        tab.opener = null
        tab.document.title = '正在连接远程 LLBot'
        tab.document.body.textContent = '正在通过 SSH 打开远程 WebUI…'
      }
      const result = await ctx.api<OpenResult>('/api/remote-deploy/panel/open', { method: 'POST', body: { id, path } })
      if (result.state === 'error') {
        tab?.close()
        setError(result.message)
        return
      }
      if (!/^http:\/\/llbot-[a-f0-9]{24}\.localhost:\d{1,5}\/$/.test(result.url)) throw Error()
      setTunnel({ path, url: result.url })
      if (tab && !tab.closed) tab.location.replace(result.url)
    } catch {
      tab?.close()
      setError('无法打开远程 WebUI，请检查管理端连接并确认已重载插件。')
    } finally { setBusy(false) }
  }

  async function close() {
    setBusy(true)
    setError('')
    try {
      await ctx.api('/api/remote-deploy/panel/close', { method: 'POST', body: { id } })
      setTunnel(undefined)
    } catch {
      setError('关闭转发失败，请重试或断开 SSH。')
    } finally { setBusy(false) }
  }

  return <div className="rd-install">
    <div className="rd-command">
      {tunnel ? <>
        <strong className="rd-state">SSH 转发中 · {tunnel.path}</strong>
        <a href={tunnel.url} target="_blank" rel="noopener noreferrer">打开远程 WebUI ↗</a>
        <button className="btn-glass" disabled={busy} onClick={close}>关闭转发</button>
      </> : candidates.map(item =>
        <button key={item.path} className="btn-primary" disabled={busy || disabled} onClick={() => open(item.path)}>
          {busy ? '正在建立 SSH 转发…' : '打开远程 WebUI ↗'}{candidates.length > 1 && ' · ' + item.path}
        </button>)}
    </div>
    {candidates.some(item => item.web === 'unset') && <p role="alert">面板尚未设置密码，请立即打开远程 WebUI 设置密码。</p>}
    <p>请在运行管理端的电脑上打开面板并保留当前页面，断开 SSH 后转发将关闭。</p>
    {tunnel && <code>{tunnel.url}</code>}
    {error && <p role="alert">{error}</p>}
  </div>
}
