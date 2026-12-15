# LLBot Remote Deploy

在本地 WebUI 中通过 SSH 连接 Linux 服务器，查看资源用量、检测 LLBot 并部署官方无头 CLI。服务由 systemd 托管。

## 连接服务器

1. 在可信的本机 WebUI 或 HTTPS 页面中输入服务器地址、端口、用户名和密码。连接由运行 LLBot 的主机发起，该主机需要能访问服务器的 SSH 端口。
2. 点击「连接服务器」。密码会提交给 LLBot 后端。首次连接时，先从云服务商控制台等独立可信渠道核对主机公钥的 SHA256 指纹，确认后后端才会向 SSH 服务器进行密码认证。登录成功后，浏览器按实例、地址和端口记住指纹。指纹发生变化时会阻止登录。
3. 仪表盘每 10 秒通过同一 SSH 会话读取 Linux 系统、平均负载、内存和根分区数据。需要账号允许执行只读命令并可访问 /proc。平均负载与 CPU 百分比含义不同。
4. 点击「断开连接」或离开插件页面时释放会话。部署中离开页面会等任务结束再释放，会丢失进度视图。空闲会话两分钟后过期。停用插件会立即关闭全部会话，可能中断部署。

## 检测 LLBot CLI

连接后，仪表盘中的「LLBot 服务」自动检测 Linux 上的 CLI。管理端用 TypeScript 解析结果，远端需要 SSH 命令执行权限、SFTP 和常用 Linux 工具（awk、tr、readlink）。无需为检测安装 Python、Node.js 或 curl。systemd 不可用时仍可检查文件和进程。

- 默认检查可见的 Node 进程、名称包含 llbot 或 LuckyLillia 的常见 systemd 服务、/opt/llbot、/opt/LuckyLillia、/usr/local/llbot 及当前用户主目录下的常用路径。未运行且使用自定义目录的安装可手动填写路径。清空后点击「重新检测」恢复自动发现。
- 根据启动脚本、核心文件、包名和版本判断安装完整性，另行读取可选的 .remote-deploy.json 部署记录。展示的是磁盘版本。未发现安装并不能排除其他用户、容器或不可访问的目录中还有 LLBot。
- 约每 10 秒更新检测结果，约每 30 秒对运行中的安装检查本机回环地址上的面板。端口依次取自进程 --webui-port、manager.json、部署记录，默认 3080。仅通过环境变量改端口、只绑定其他地址等情况可能导致探测失败。探测不使用面板密码。
- 面板检测使用 SSH TCP 转发。禁止转发时，即使服务正常，面板也可能显示无法访问。修改后端后需在 LLBot 中重载插件。运行 `npm test` 可验证检测逻辑和本地 SSH 集成。

地址、端口和用户名自动保存在当前 WebUI 的 IndexedDB 中，按实例区分。密码默认只保留在当前页面，勾选后使用 AES-GCM 加密保存。密钥也存放在同一浏览器环境，可信度取决于设备和同源插件。仅在可信设备上使用。取消勾选或更改连接目标后会清除已保存的密码。

## 一键部署

自动检测未发现 CLI 时，在「LLBot 服务」中点击「一键部署 LLBot」。选择空闲端口（默认 3080），点击「确认部署」。请等待进度结束，仪表盘会重新检测。

- 支持 Linux x64 和 ARM64。远端需要 systemd、bash、unzip、sha256sum、常用 GNU 工具和至少 512 MiB 可用空间。管理端从 GitHub Releases 获取最新正式版，按架构选择 CLI 包，上传前后均校验 SHA-256。远端首次启动可能需要联网下载 Node.js。glibc 低于 2.34 时使用 curl、tar 和 xz 从 nodejs.org 安装独立的 Node.js 24，校验后直接运行 CLI 内的 llbot.js，不修改系统 Node.js。
- root 登录时创建独立的 llbot 系统账号，安装至 `/opt/llbot`。若该目录是 LuckyLilliaBot 源码仓库，改用 `/opt/LuckyLillia`，保留原仓库。普通账号安装至 `~/llbot`，需要可用的用户级 systemd。未启用 linger 时，退出登录后用户服务可能停止。
- 已发现安装、目标目录或同名服务时停止部署。注册失败后可能保留安装目录和账号。可以用 `journalctl -u llbot.service` 查看系统服务日志，用户服务使用 `journalctl --user -u llbot.service`。
- 面板只监听远端回环地址。部署时不预设密码，请立即打开远程 WebUI 自行设密。设密前，能访问服务器回环端口的其他用户也可先设置密码。可在本机执行 `ssh -N -L 127.0.0.1:13080:127.0.0.1:3080 user@host`，再访问 `http://127.0.0.1:13080`。按实际情况替换 SSH 用户、地址和远端面板端口。

## 操作远程 WebUI

在运行 LLBot 管理端的同一台电脑打开「远程部署」，连接 SSH，等「LLBot 服务」显示「待设置密码」或「可访问」。点击「打开远程 WebUI」，在新标签页首次设置密码或使用已有密码登录，即可使用原版面板管理实例、配置插件和查看日志。浏览器拦截弹窗时可点击卡片中的链接，或将临时地址复制到 Edge / Chrome 中。

插件复用当前 SSH 会话，只在管理端的 `127.0.0.1` 监听随机端口。每次建立转发使用独立的 `*.localhost` 地址，面板密码由原版 WebUI 验证。远端须允许 SSH TCP 转发。无需在云服务器开放 WebUI 端口。

保留仪表盘页面。点击「关闭转发」只关闭本机监听和转发连接，服务器上的 LLBot 继续运行。每个会话同时转发一个面板。离开插件、断开 SSH 或会话过期会关闭转发。单独关闭面板标签页不会停止转发。

## 更新 LLBot

进入仪表盘会查询 GitHub 最新正式版，结果缓存 5 分钟。「检查更新」可立即刷新。发现较新版本时，使用原部署账号点击「更新 LLBot」并确认。部署和更新都会显示六步进度及下载百分比。

仅支持本插件部署且保留原 systemd 配置的实例。远端需具备 flock 和 cp，并预留复制数据的空间。更新时会短暂停服，复制 `bin/llbot/data`（含密码和配置），旧目录保留在安装目录同级的 `llbot-backup.*/llbot` 中。其他自定义文件仅保留在备份中。

切换版本时，插件会在启动后立即检查服务，并在 3 秒后复查。启动失败、任一检查失败或切换脚本收到 HUP、INT、TERM 信号时，会尝试恢复旧目录和原运行状态。断电或强制终止进程时无法保证回滚。后续面板超时只提示排查。确认新版本正常后可自行清理备份。

## 本地开发

使用 Node.js 24 和 npm。在项目根目录运行以下命令。

```sh
npm ci
npm run check
npm run dev
```

`check` 依次运行类型检查、Vitest 和编译。`dev` 持续编译插件，WebUI 由 LLBot 宿主提供。

## 在 LLBot 中联调

1. 在 LLBot 的「插件 → 本地安装」中扫描本项目所在的**父目录**，选择 `luckylillia-plugin-remote-deploy`，确认信任并启用。也可以启动 LLBot 时传入 `--plugin-dir <父目录> --plugin-hmr`。
2. 打开侧边栏「远程部署」，填写测试地址和用户名，确认命令预览与刷新后的配置。无需登录 QQ。
3. 修改源码时保持 `npm run dev` 运行。若宿主未开启热重载，重新加载插件即可。

也可使用 `npm pack` 创建本地安装包，再通过 WebUI 导入。npm 包名为 `luckylillia-plugin-remote-deploy`。

## 发布

维护者更新 `package.json` 和锁文件中的版本号后，使用对应的 `vX.Y.Z` 标签创建正式 GitHub Release。发布工作流将运行 CI，验证版本后通过 npm 可信发布上传。预发布版本不会自动发布到 npm。项目采用 [MIT 许可证](LICENSE)。

## 代码结构

| 文件 | 用途 |
| --- | --- |
| `package.json` | 插件清单、WebUI 入口、开发命令 |
| `src/index.ts` | 注册受 WebUI 登录保护的 `GET /api/remote-deploy/status` |
| `src/ssh.ts` | SSH 主机校验、密码认证和会话管理 |
| `src/tunnel.ts`、`src/webui/remote-panel.tsx` | 本机回环端口转发与原版远程 WebUI 入口 |
| `src/metrics.ts` | 固定只读命令与资源数据解析 |
| `src/inspect.ts`、`src/detection/` | 通过 SSH、SFTP 与 TCP 转发检测 CLI、服务和面板 |
| `src/deploy/`、`src/webui/deploy.tsx` | 安装预检、发行包校验、systemd 部署与进度展示 |
| `src/webui/llbot.tsx` | 展示检测结果和手动选择目录 |
| `src/webui/dashboard.tsx` | 仪表盘和定时刷新 |
| `src/webui/index.tsx` | 注册侧栏页面，使用宿主的 React 和 WebUI SDK |
| `src/webui/profile.ts` | 浏览器本地存储与 SSH 命令生成 |
| `test/index.test.ts` | 用官方 SDK 测试宿主和模拟 WebUI 服务检查路由行为 |

后端编译到 `lib/index.js`，前端编译到 `lib/webui/index.js`。宿主会将整个 `lib/webui/` 目录提供给浏览器，后端代码和凭据请放在该目录之外。前端跨目录引用后端类型时使用 `import type`。

## 参考

- [官方插件开发指南](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/docs/getting-started.md)
- [官方 WebUI 扩展指南](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/docs/webui.md)
- [Linux CLI 启动器](https://github.com/LuckyLilliaDev/LuckyLillia.CLI)
