import { useEffect, useRef, useState } from 'react'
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

  function update(next: Profile) {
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
      <footer>
        <div className="rd-command">
          <strong>通过终端连接</strong>
          <button type="button" className="btn-primary" disabled={!ssh} onClick={copy}>复制 SSH 命令</button>
        </div>
        {ssh && <code>{ssh}</code>}
        <p className="text-theme-secondary">{ssh
          ? '在 PowerShell 中执行命令，核对主机指纹后按提示输入密码。此页面不会发起连接或传送密码。'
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
    .rd-server code { display:block; margin-top:12px; padding:12px; border-radius:8px; background:color-mix(in srgb,currentColor 6%,transparent); overflow-wrap:anywhere; user-select:all }
  `)
  ctx.page({ id: 'deploy', title: '远程部署', icon: 'server', component: RemoteDeployPage })
}
