import { useCallback, useEffect, useRef, useState } from 'react'
import type { Connection } from '../ssh.js'
import { Dashboard } from './dashboard.js'
import { usePluginContext, type WebUIContext } from '@luckylillia-dev/plugin-sdk/webui'
import { command, empty, load, save, type Profile } from './profile.js'

function RemoteDeployPage() {
  const ctx = usePluginContext()
  const scope = ctx.url?.('/') ?? '/'
  const [profile, setProfile] = useState<Profile>()
  const [message, setMessage] = useState('正在读取本地配置…')
  const [visible, setVisible] = useState(false)
  const revision = useRef(0)
  const secure = !!globalThis.crypto?.subtle
  const [id, setId] = useState('')
  const [busy, setBusy] = useState(false)
  const [challenge, setChallenge] = useState('')
  const [error, setError] = useState('')
  const active = useRef(false)
  const session = useRef('')
  const disconnect = useCallback((key: string) => {
    if (key) void ctx.api('/api/remote-deploy/disconnect', { method: 'POST', body: { id: key } })
      .catch(() => ctx.toast('断开请求失败，空闲会话将在两分钟后释放。', 'warning'))
  }, [ctx])

  const exit = useCallback((reason: string) => {
    disconnect(session.current)
    session.current = ''
    setId('')
    setError(reason)
  }, [disconnect])

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      disconnect(session.current)
      session.current = ''
    }
  }, [disconnect])

  useEffect(() => {
    let active = true
    setProfile(undefined)
    setVisible(false)
    load(scope).then(data => {
      if (!active) return
      setProfile(data)
      setMessage(data === empty ? '自动保存已开启' : '已从本地载入')
    }, () => {
      if (!active) return
      setProfile(empty)
      setMessage('读取失败，修改后将尝试覆盖本地配置')
    })
    return () => { active = false }
  }, [scope])

  if (!profile) return <p role="status">{message}</p>
  const { host, port, user, password, remember } = profile
  const ssh = command(profile)
  const pinKey = JSON.stringify(['remote-deploy', scope, host.toLowerCase(), Number(port)])

  async function connect(fingerprint?: string) {
    if (busy || !secure || !ssh || !password) return
    setBusy(true)
    setError('')
    setVisible(false)
    setChallenge('')
    let pinned: string | null
    try {
      pinned = localStorage.getItem(pinKey)
    } catch {
      setError('无法读取本地保存的主机指纹，请允许 WebUI 使用站点存储。')
      setBusy(false)
      return
    }
    try {
      const response = await ctx.fetch('/api/remote-deploy/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host, port, user, password, fingerprint: pinned ?? fingerprint }),
      })
      if (response.status === 404 || response.status === 405) {
        return setError('当前 LLBot 后端没有 SSH 连接接口。请在插件管理中重载「远程部署」，然后刷新页面。')
      }
      if (response.status === 400) return setError('连接参数无效，请检查服务器地址、端口和 SSH 用户名。')
      if (!response.ok) return setError('管理端接口返回 HTTP ' + response.status + '，请检查插件运行状态。')
      const payload = await response.json() as { success: boolean, data?: Connection }
      const result = payload.data
      if (!payload.success || !result) return setError('管理端返回了无法识别的结果，请重载插件。')
      if (!active.current) {
        if (result.state === 'connected') disconnect(result.id)
        return
      }
      if (result.state === 'verify') return setChallenge(result.fingerprint)
      if (result.state === 'error') return setError(result.message)
      session.current = result.id
      setId(result.id)
      if (fingerprint) {
        try { localStorage.setItem(pinKey, fingerprint) }
        catch { ctx.toast('未能保存主机指纹，下次需要再次核对。', 'warning') }
      }
    } catch {
      setError('未能获取 LLBot 的连接响应，请检查管理端是否在线并确认 WebUI 已登录。')
    } finally {
      if (active.current) setBusy(false)
    }
  }

  if (id) return <Dashboard id={id} ctx={ctx} target={user + '@' + host + ' · ' + port} onExit={exit} />

  function update(next: Profile) {
    setChallenge('')
    setError('')
    setProfile(next)
    const id = ++revision.current
    setMessage('正在保存…')
    save(scope, next).then(() => {
      if (id === revision.current) setMessage('已保存到本地')
    }, () => {
      if (id === revision.current) setMessage('保存失败，请检查站点存储权限。旧配置可能仍在本地。')
    })
  }

  function target(field: 'host' | 'port' | 'user', value: string) {
    if (!profile) return
    setVisible(false)
    update({ ...profile, [field]: value.trim(), password: '', remember: false })
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(ssh)
      ctx.toast('已复制 SSH 命令，不含密码', 'success')
    } catch {
      ctx.toast('请选中下方命令手动复制', 'warning')
    }
  }

  return (
    <section className="card rd-server text-theme">
      <header>
        <h2>SSH 服务器</h2>
        <span role="status" className="text-theme-secondary">{message}</span>
      </header>
      <fieldset disabled={busy}>
        <div className="rd-address">
          <label>服务器地址
            <input className="input-field" value={host} placeholder="IP 地址或域名" autoCapitalize="none"
              spellCheck={false} onChange={e => target('host', e.target.value)} />
          </label>
          <label>端口
            <input className="input-field" value={port} inputMode="numeric" maxLength={5}
              onChange={e => target('port', e.target.value)} />
          </label>
        </div>
        <label>SSH 用户名
          <input className="input-field" value={user} placeholder="例如 ubuntu" spellCheck={false}
            autoCapitalize="none" autoComplete="off" onChange={e => target('user', e.target.value)} />
        </label>
        <div>
          <label htmlFor="rd-password">SSH 密码</label>
          <div className="rd-password">
            <input id="rd-password" className="input-field" type={visible ? 'text' : 'password'}
              autoComplete="off" spellCheck={false} value={password} placeholder="输入服务器登录密码"
              onChange={e => {
                const next = { ...profile, password: e.target.value }
                if (remember) update(next)
                else setProfile(next)
              }} />
            <button type="button" className="btn-glass" aria-pressed={visible}
              onClick={() => setVisible(!visible)}>{visible ? '隐藏' : '显示'}</button>
          </div>
        </div>
        <div>
          <label className="rd-check">
            <input type="checkbox" checked={remember} disabled={!secure && !remember}
              onChange={e => update({ ...profile, remember: e.target.checked })} />
            在此设备保存密码
          </label>
          <p className="text-theme-secondary">
            {secure ? '仅在可信设备上勾选。取消勾选或更改地址、端口、用户名会移除已保存的密码。'
              : '当前页面无法加密保存密码，请通过 localhost 或 HTTPS 打开。'}
          </p>
        </div>
      </fieldset>
      {error && <div role="alert">{error}</div>}
      {challenge ? <div className="rd-verify">
        <strong>首次连接 · {host}:{port}</strong>
        <p>请与服务器控制台提供的主机公钥指纹核对。仅在完全一致时继续。</p>
        <code>{challenge}</code>
        <div className="rd-command">
          <button className="btn-glass" onClick={() => setChallenge('')}>取消</button>
          <button className="btn-primary" onClick={() => connect(challenge)}>确认指纹并连接</button>
        </div>
      </div> : <div>
        <button className="btn-primary rd-connect" disabled={!ssh || !password || busy || !secure}
          onClick={() => connect()}>{busy ? '正在建立 SSH 连接…' : '连接服务器'}</button>
        <p className="text-theme-secondary">{secure ? '由 LLBot 管理端发起 SSH 连接，首次登录需核对主机指纹。' : '请使用 HTTPS 或 localhost 后再连接。'}</p>
      </div>}
      <footer>
        <div className="rd-command">
          <strong>通过终端连接</strong>
          <button type="button" className="btn-glass" disabled={!ssh} onClick={copy}>复制 SSH 命令</button>
        </div>
        {ssh && <code>{ssh}</code>}
        <p className="text-theme-secondary">{ssh
          ? '也可以在 PowerShell 中执行此命令，按提示输入密码。'
          : '填写 IP 或域名、端口（1–65535）和用户名后即可生成命令。'}</p>
      </footer>
    </section>
  )
}

export default function apply(ctx: WebUIContext) {
  ctx.style('server', `
    .rd-server { max-width: 680px; padding: clamp(16px, 4vw, 30px); display: grid; gap: 20px; font-size: 14px }
    .rd-server header, .rd-server .rd-command { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px }
    .rd-server h2 { margin:0; font-size:20px; font-weight:650 }
    .rd-server header span, .rd-server p { font-size:13px; line-height:1.6 }
    .rd-server p { margin:7px 0 0 }
    .rd-server label { display:block; min-width:0; font-weight:500 }
    .rd-server .rd-address, .rd-server .rd-password { display:grid; gap:12px; grid-template-columns:minmax(0,1fr) 90px }
    .rd-server .rd-password { margin-top:7px; grid-template-columns:minmax(0,1fr) auto }
    .rd-server .input-field { min-width:0; width:100%; box-sizing:border-box; font-weight:400 }
    .rd-server label .input-field { display:block; margin-top:7px }
    .rd-server .rd-check { display:flex; align-items:center; gap:8px; cursor:pointer }
    .rd-server .rd-check input { accent-color:var(--accent); width:16px; height:16px }
    .rd-server footer { border-top:1px solid color-mix(in srgb,currentColor 12%,transparent); padding-top:18px }
    .rd-server button { padding:9px 15px; cursor:pointer }
    .rd-server button:disabled { cursor:not-allowed; opacity:.5 }
    .rd-server fieldset { display:grid; gap:18px; border:0; padding:0; margin:0; min-width:0 }
    .rd-server .rd-connect { width:100%; padding:12px }
    .rd-server [role=alert] { color:#da5343; font-weight:500 }
    .rd-server .rd-verify .rd-command { margin-top:16px }
    .rd-dashboard.rd-server { max-width:960px; overflow-wrap:anywhere }
    .rd-dashboard .rd-state { color:var(--accent); font-weight:600; margin-bottom:6px }
    .rd-dashboard .rd-system { display:flex; gap:16px; flex-wrap:wrap }
    .rd-dashboard .rd-stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(195px,100%),1fr)); gap:14px }
    .rd-dashboard article { border:1px solid color-mix(in srgb,currentColor 12%,transparent); padding:20px; border-radius:16px }
    .rd-dashboard article strong { display:block; font-size:32px; font-variant-numeric:tabular-nums; margin:10px 0 }
    .rd-dashboard progress { display:block; height:7px; width:100%; accent-color:var(--accent) }
    .rd-dashboard p { opacity:.75 }
    .rd-llbot { border-top:1px solid color-mix(in srgb,currentColor 12%,transparent); padding-top:20px; display:grid; gap:14px; min-width:0 }
    .rd-llbot .rd-install { padding:16px; border-radius:12px; background:color-mix(in srgb,currentColor 5%,transparent) }
    .rd-llbot dl { display:grid; grid-template-columns:80px minmax(0,1fr); gap:8px; margin:14px 0 0 }
    .rd-llbot dd { margin:0 }
    .rd-llbot dt { opacity:.7 }
    .rd-llbot form { display:flex; align-items:end; flex-wrap:wrap; gap:12px }
    .rd-llbot form label { flex:1 1 240px }
    .rd-llbot .rd-deploy { display:grid; gap:14px; align-items:stretch }
    .rd-stages { display:flex; flex-wrap:wrap; gap:8px 16px; font-size:13px }
    .rd-stages [aria-current] { font-weight:700; text-decoration:underline }
    .rd-llbot .rd-deploy p { margin:0 }
    .rd-llbot progress { margin-top:12px }
    .rd-server code { display:block; margin-top:12px; padding:12px; border-radius:8px; background:color-mix(in srgb,currentColor 6%,transparent); overflow-wrap:anywhere; user-select:all }
  `)
  ctx.page({ id: 'deploy', title: '远程部署', icon: 'server', component: RemoteDeployPage })
}
