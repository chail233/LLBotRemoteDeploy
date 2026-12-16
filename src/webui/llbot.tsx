import { useEffect, useState } from 'react'
import type { WebUIContext } from '@luckylillia-dev/plugin-sdk/webui'
import type { Detection, Installation, Inventory } from '../detection/types.js'
import { DeployPanel } from './deploy.js'
import { RemotePanel } from './remote-panel.js'
import { PublicPanel } from './public-panel.js'

const states = { running: '运行中', stopped: '已停止', idle: '未发现运行进程', unknown: '运行状态未知' }
const panels = { unset: '待设置密码', online: '可访问', unknown: '身份未确认', unreachable: '无法访问', unchecked: '未探测' }
const enabled: Record<string, string> = { enabled: '开机自启', disabled: '未自启', static: '静态服务' }

function Details({ item }: { item: Installation }) {
  const { service } = item
  return <div className="rd-install">
    <div className="rd-command">
      <strong>{item.complete ? 'LuckyLillia CLI' : '安装不完整或版本不兼容'} {item.version && 'v' + item.version}</strong>
      <span className={item.state === 'running' ? 'rd-state' : ''}>{states[item.state]}</span>
    </div>
    <dl>
      <dt>安装目录</dt><dd>{item.path}</dd>
      <dt>部署记录</dt><dd>{item.managed ? '本插件部署' : '无有效记录'}</dd>
      {item.pid && <><dt>进程</dt><dd>PID {item.pid}</dd></>}
      <dt>systemd</dt><dd>{service
        ? [service.name, service.scope === 'user' ? '用户服务' : '系统服务', service.active,
          enabled[service.enabled] ?? service.enabled].filter(Boolean).join(' · ')
        : '未匹配服务'}</dd>
      <dt>WebUI</dt><dd>{item.port ? '127.0.0.1:' + item.port + ' · ' + panels[item.web] : '端口未知'}</dd>
    </dl>
  </div>
}

export function LLBotPanel({ ctx, id, deploying, onBusy }: {
  ctx: WebUIContext, id: string, deploying: boolean, onBusy: (value: boolean) => void
}) {
  const [input, setInput] = useState('')
  const [scan, setScan] = useState({ path: '' })
  const [data, setData] = useState<Inventory>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [time, setTime] = useState('')
  const valid = !input.trim() || /^(?:~)?\//.test(input.trim())

  useEffect(() => {
    if (deploying) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    let previous: Inventory | undefined
    let nextWeb = 0
    setData(undefined)
    setTime('')
    setError('')
    async function check() {
      setBusy(true)
      try {
        const web = Date.now() >= nextWeb
        const result = await ctx.api<Detection>('/api/remote-deploy/detect', {
          method: 'POST', body: { id, path: scan.path, web },
        })
        if (!active) return
        if (result.state === 'error') setError(result.message)
        else {
          const inventory = result.inventory
          if (web) nextWeb = Date.now() + 30000
          else for (const item of inventory.items) {
            const last = previous?.items.find(old => old.path === item.path && old.port === item.port &&
              old.pid === item.pid && old.state === item.state && old.complete === item.complete)
            if (last) item.web = last.web
          }
          previous = inventory
          setData(inventory)
          setError('')
          setTime(new Date().toLocaleTimeString())
        }
      } catch {
        if (active) setError('无法获取检测结果，请确认已重载「远程部署」插件。')
      }
      if (!active) return
      setBusy(false)
      timer = setTimeout(check, 10000)
    }
    void check()
    return () => { active = false; clearTimeout(timer) }
  }, [ctx, id, scan, deploying])

  return <section className="rd-llbot">
    <header>
      <h2>LLBot 服务</h2>
      <span className="text-theme-secondary" role="status">{deploying ? '部署任务执行中' : busy ? '正在检测…' : time && '上次检测 ' + time}</span>
    </header>
    {error && <div role="alert">{error}{data && ' 下方保留上次检测结果。'}</div>}
    {data && !data.items.length && !deploying && <div className="rd-install">
      <strong>{data.warnings.length ? '暂未确认 CLI 安装' : '未检测到 LLBot CLI'}</strong>
      <p>{scan.path ? '检查目录：' + scan.path : '已检查常用目录、服务和可见进程。若安装位置自定义，请指定目录。'}</p>
    </div>}
    {data?.items.map(item => <Details key={item.path} item={item} />)}
    <RemotePanel ctx={ctx} id={id} items={data?.items ?? []} disabled={deploying || !!error} />
    <PublicPanel key={id} ctx={ctx} id={id} items={data?.items ?? []} disabled={deploying || !!error} />
    {!!data?.warnings.length && <p>{data.warnings.join(' · ')}</p>}
    <DeployPanel ctx={ctx} id={id} items={data?.items ?? []} available={!!data && !scan.path && !error && !deploying}
      onBusy={onBusy} onComplete={() => { setInput(''); setScan({ path: '' }) }} />
    {!deploying && <form onSubmit={event => {
      event.preventDefault()
      if (!busy && valid) setScan({ path: input.trim() })
    }}>
      <label>指定 CLI 安装目录（留空自动发现）
        <input value={input} className="input-field" placeholder="/opt/llbot" maxLength={1024}
          onChange={event => setInput(event.target.value)} />
      </label>
      <button className="btn-glass" disabled={busy || !valid}>{input.trim() ? '检测目录' : '重新检测'}</button>
    </form>}
    {!valid && <div role="alert">请填写绝对路径或以 ~/ 开头的目录。</div>}
  </section>
}
