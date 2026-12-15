import { useEffect, useRef, useState } from 'react'
import type { WebUIContext } from '@luckylillia-dev/plugin-sdk/webui'
import type { Deployment } from '../deploy/index.js'

interface Props {
  ctx: WebUIContext
  id: string
  available: boolean
  onBusy: (running: boolean) => void
  onComplete: () => void
}

export function DeployPanel({ ctx, id, available, onBusy, onComplete }: Props) {
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [port, setPort] = useState('3080')
  const [visible, setVisible] = useState(false)
  const [task, setTask] = useState<Deployment>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const running = task?.state === 'running'
  const submitting = useRef(false)

  function receive(result: Deployment) {
    setTask(result)
    setError('')
    if (result.state === 'running') return
    submitting.current = false
    onBusy(false)
    setOpen(false)
    setPassword('')
    setVisible(false)
    onComplete()
  }

  useEffect(() => {
    if (!running) return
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
  }, [ctx, id, running, retry])

  async function submit() {
    if (submitting.current || !available) return
    submitting.current = true
    setTask(undefined)
    setError('')
    onBusy(true)
    setVisible(false)
    setOpen(false)
    setPassword('')
    try {
      receive(await ctx.api<Deployment>('/api/remote-deploy/deploy', {
        method: 'POST', body: { id, password, port: Number(port) },
      }))
    } catch {
      // A response can be lost after the job has started. Query before offering a retry.
      setTask({ state: 'running', step: 0, message: '正在确认管理端是否已收到任务…' })
    }
  }

  return <>
    {!task && submitting.current && <p role="status">正在提交部署任务…</p>}
    {task && <div className="rd-install" role="status">
      <strong>{{ running: '部署中', ready: '已就绪', warning: '等待确认', error: '部署未完成' }[task.state]}</strong>
      {running && <progress aria-label="部署进度" value={task.step} max={6} />}
      <p>{task.message}</p>
      {error && <div role="alert">{error}
        <button className="btn-glass" onClick={() => { setError(''); setRetry(retry + 1) }}>查询进度</button>
      </div>}
    </div>}
    {available && !running && !submitting.current && (open ?
      <form className="rd-install rd-deploy" onSubmit={event => { event.preventDefault(); void submit() }}>
        <strong>部署 LuckyLillia CLI 9.0.13 · Linux x64 / ARM64</strong>
        <p>root 登录时创建独立 llbot 账号，安装至 /opt/llbot。普通账号安装至 ~/llbot。将启用并启动对应的 systemd 服务。</p>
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
          <button className="btn-primary" disabled={password.length < 12 || password !== password.trim()}>确认部署</button>
        </div>
      </form> :
      <button className="btn-primary" onClick={() => setOpen(true)}>一键部署 LLBot</button>)}
  </>
}
