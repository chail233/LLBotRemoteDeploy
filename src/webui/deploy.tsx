import { useEffect, useRef, useState } from 'react'
import type { WebUIContext } from '@luckylillia-dev/plugin-sdk/webui'
import type { Installation } from '../detection/types.js'
import type { Deployment } from '../deploy/index.js'

interface Props {
  ctx: WebUIContext
  id: string
  items: Installation[]
  available: boolean
  onBusy: (running: boolean) => void
  onComplete: () => void
}

export function DeployPanel({ ctx, id, items, available, onBusy, onComplete }: Props) {
  const [version, setVersion] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [lookupError, setLookupError] = useState(false)
  const [target, setTarget] = useState('')
  const [updating, setUpdating] = useState(false)
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [port, setPort] = useState('3080')
  const [visible, setVisible] = useState(false)
  const [task, setTask] = useState<Deployment>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [posting, setPosting] = useState(false)
  const running = task?.state === 'running'
  const submitting = useRef(false)

  useEffect(() => {
    let active = true
    setVersion('')
    setLookupError(false)
    ctx.api<{ version: string }>('/api/remote-deploy/release', {
      method: 'POST', body: { id, refresh: refresh > 0 },
    }).then(r => { if (active) setVersion(r.version) })
      .catch(() => { if (active) setLookupError(true) })
    return () => { active = false }
  }, [ctx, id, refresh])

  function receive(result: Deployment) {
    setTask(result)
    setError('')
    if (result.state === 'running') return
    submitting.current = false
    onBusy(false)
    setOpen(false)
    setTarget('')
    setPassword('')
    setVisible(false)
    onComplete()
  }

  useEffect(() => {
    if (!running || posting) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    let failures = 0
    const poll = async () => {
      try {
        const result = await ctx.api<Deployment>('/api/remote-deploy/deployment', { method: 'POST', body: { id } })
        if (!active) return
        receive(result)
        if (result.state !== 'running') return
        failures = 0
      } catch {
        if (!active) return
        if (++failures >= 3) {
          setError('进度查询失败，任务可能仍在执行。请恢复管理端连接后查询进度。')
          return
        }
      }
      timer = setTimeout(poll, 1500)
    }
    timer = setTimeout(poll, 1000)
    return () => { active = false; clearTimeout(timer) }
  }, [ctx, id, running, posting, retry])

  async function submit(path?: string) {
    if (submitting.current || !available) return
    submitting.current = true
    setUpdating(!!path)
    setPosting(true)
    setTask({ state: 'running', step: 0, message: '正在提交任务…' })
    setError('')
    onBusy(true)
    setVisible(false)
    setOpen(false)
    setPassword('')
    try {
      receive(await ctx.api<Deployment>(path ? '/api/remote-deploy/update' : '/api/remote-deploy/deploy', {
        method: 'POST', body: path ? { id, path } : { id, password, port: Number(port) },
      }))
    } catch {
      // A response can be lost after the job has started. Query before offering a retry.
      setTask({ state: 'running', step: 0, message: '正在确认管理端是否已收到任务…' })
    } finally { setPosting(false) }
  }

  const stages = ['检查环境', '获取发行包', 'SSH 上传', '解压校验', updating ? '备份与切换' : '注册服务', '验证面板']
  return <>
    {available && !running && <div className="rd-command">
      <span>{version ? 'GitHub 最新正式版 v' + version : lookupError ? '版本查询失败，请检查 GitHub 网络或 API 限额' : '正在查询最新正式版…'}</span>
      <button className="btn-glass" disabled={!version && !lookupError} onClick={() => { setTarget(''); setRefresh(n => n + 1) }}>检查更新</button>
    </div>}
    {task && <div className="rd-install" role="status">
      <strong>{{ running: updating ? '更新中' : '部署中', ready: '已就绪', warning: '等待确认', error: updating ? '更新未完成' : '部署未完成' }[task.state]}</strong>
      {(running || task.state === 'ready') && <>
        <progress style={{ width: '100%' }} aria-label="部署进度" value={running ? Math.max(0, task.step - 1) : stages.length} max={stages.length} />
        <div className="rd-stages">{stages.map((label, index) =>
          <span key={label} className={index < task.step ? 'rd-state' : 'text-theme-secondary'}
            aria-current={running && index + 1 === task.step ? 'step' : undefined}>
            {!running || index + 1 < task.step ? '✓' : index + 1} {label}
          </span>)}</div>
      </>}
      <p>{task.message}</p>
      {task.backup && <p>旧版本备份目录 {task.backup}</p>}
      {error && <div role="alert">{error}
        <button className="btn-glass" onClick={() => { setError(''); setRetry(retry + 1) }}>查询进度</button>
      </div>}
    </div>}
    {available && !running && version && items.map(item => {
      if (!item.version || !/^\d+\.\d+\.\d+$/.test(item.version)) return null
      const newer = version.localeCompare(item.version, 'en', { numeric: true }) > 0
      if (!newer) return <p key={item.path}>{item.path} · 无需更新</p>
      if (!item.managed || !item.complete || item.service?.name !== 'llbot.service')
        return <p key={item.path}>{item.path} · 发现新版，仅支持更新本插件部署的完整服务。</p>
      return <div className="rd-install" key={item.path}>
        <strong>{item.path} · v{item.version} → v{version}</strong>
        {target === item.path ? <>
          <p>将短暂停服，保留旧目录，复制 data 数据并启动新版。请确认有足够空间保存备份。</p>
          <div className="rd-command">
            <button className="btn-glass" onClick={() => setTarget('')}>取消</button>
            <button className="btn-primary" onClick={() => void submit(item.path)}>确认更新</button>
          </div>
        </> : <button className="btn-primary" onClick={() => setTarget(item.path)}>更新 LLBot</button>}
      </div>
    })}
    {available && !items.length && !running && !submitting.current && (open ?
      <form className="rd-install rd-deploy" onSubmit={event => { event.preventDefault(); void submit() }}>
        <strong>部署 LuckyLillia CLI {version && 'v' + version} · Linux x64 / ARM64</strong>
        <p>root 登录时创建独立 llbot 账号，安装至 /opt/llbot。若该目录是 LLBot 源码仓库，则改用 /opt/LuckyLillia。普通账号安装至 ~/llbot。将启用并启动对应的 systemd 服务。</p>
        <p>面板仅监听远端 127.0.0.1。请单独保存面板密码，部署后通过 SSH 隧道访问。首次启动可能下载 Node.js。</p>
        <label>WebUI 端口
          <input className="input-field" type="number" min={1024} max={65535} value={port}
            onChange={e => setPort(e.target.value)} required />
        </label>
        <label>新建 WebUI 密码
          <input className="input-field" type={visible ? 'text' : 'password'} autoComplete="new-password"
            placeholder="12–128 位，请勿复用 SSH 密码" value={password} minLength={12} maxLength={128}
            required onChange={e => setPassword(e.target.value)} />
        </label>
        <div className="rd-command">
          <button type="button" className="btn-glass" onClick={() => setVisible(!visible)}>{visible ? '隐藏密码' : '显示密码'}</button>
          <button type="button" className="btn-glass" onClick={() => { setOpen(false); setPassword(''); setVisible(false) }}>取消</button>
          <button className="btn-primary" disabled={!version || password.length < 12 || password !== password.trim()}>确认部署</button>
        </div>
      </form> :
      <button className="btn-primary" onClick={() => setOpen(true)}>一键部署 LLBot</button>)}
  </>
}
