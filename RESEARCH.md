# LLBot 远程部署与面板管理插件调研

2026-12-14 · 基于 [LuckyLilliaBot v9.0.13](https://github.com/LuckyLilliaDev/LuckyLilliaBot/releases/tag/v9.0.13)（12 月 9 日发布）及官方在线文档。以下为源码和文档调研，尚未连接服务器、拉取镜像或实测登录。

## 建议的使用方式

在本机运行的 LLBot Desktop 或 CLI 中安装管理插件。用户在侧边栏选择「远程部署」，添加自己的 Linux 服务器，确认主机指纹、部署目录与要安装的插件。部署完成后，可以直接查看运行状态、修改常用配置，或点击「打开远程面板」进入远端原生 WebUI 完成扫码和高级配置。关闭本机 LLBot 时隧道断开，远端容器继续运行。

这个方案需要一个已经运行的管理端 LLBot。若产品目标是让完全没有 LLBot 的用户也能部署第一台服务器，可以复用同一套 TypeScript 部署逻辑，另接独立 CLI 或桌面入口。

| 部分 | 实现建议 |
| --- | --- |
| 本机 WebUI | 在 `llbot.webui` 声明入口，用 `ctx.page()` 添加侧栏页。显示部署进度、实例、插件、账号状态。 |
| 本机插件后端 | 注入 `webuiServer`，用 `ctx.webuiServer.route('/api/remote-deploy', …)` 提供固定操作。SSH、SFTP、端口转发和远端鉴权均在后端执行。 |
| 远端 Linux | 首版假定已有 SSH、Docker 和 Compose v2。通过 SSH 启停 Compose 项目，使用官方 LLBot 镜像，无需另装管理代理。 |
| 远端 WebUI | 后端通过 SSH 访问网关接口。需要完整面板时，在本机临时监听独立回环端口，浏览器新标签页打开原生 WebUI。 |

依据见 [WebUI 扩展文档](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/docs/webui.md) 与 [插件开发入门](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/docs/getting-started.md)。SSH 客户端可评估系统 OpenSSH 或 Node.js 的 `ssh2`，后者需验证在[插件市场不执行安装脚本](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/docs/publishing.md#普通-npm-依赖与安装脚本)时能正常运行。

**部署位置决定面板怎么打开。** SSH 本地转发的监听地址属于管理端进程所在的机器。管理端运行在另一台服务器或容器时，用户浏览器的 `127.0.0.1` 无法直接到达该监听端口。首版建议限定管理端与浏览器同机。异机模式可先提供后端代调的配置表单，完整面板另行设计独立来源的受控代理，验证 Cookie、静态资源、SSE 和 WebSocket。[OpenSSH 本地转发说明](https://man.openbsd.org/ssh#L)

## 部署流程

1. **预检**。核验 SSH 主机指纹，检查 Docker 权限、Compose 版本、CPU 架构、目录写权限、端口和已有项目。遇到已有数据先进入只读识别流程，避免覆盖密码和配置。官方[镜像构建流程](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/.github/workflows/docker.yml)覆盖 linux/amd64 和 linux/arm64，实际部署前还要确认目标标签可拉取。
2. **生成部署计划**。参考[官方安装脚本](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/script/install-llbot-docker.sh)自行生成 Compose 文件，通过 SFTP 上传。使用 `linyuchen/llbot:<已验证版本>`，挂载 `./data:/app/llbot/data`，配置 `restart: unless-stopped`。容器内沿用[镜像默认监听](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/docker/startup.sh)，宿主机仅映射 `127.0.0.1:3080:3080`。其他协议端口按需发布。Docker 28 之前还需注意同二层网络对回环映射的访问风险，见 [Docker 端口发布说明](https://docs.docker.com/engine/network/port-publishing/)。
3. **初始化**。新建部署时预置高强度 WebUI 密码到 `data/webui_token.txt`，限制文件权限，确保容器可读。若选择个人 QQ，首次启动可添加 `--plugin @luckylillia-dev/plugin-nt-protocol`。需要 OneBot 11 可选择 `@luckylillia-dev/plugin-onebot11`，Satori 已内置。启动参数会自动信任并启用相关插件和所需依赖，执行前列出选择。首次配置持久化后撤掉一次性参数，避免下次启动重新启用已停用的插件。见[命令行配置](https://luckylillia.com/guide/config)及[启动逻辑](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/src/main/startupPlugins.ts)。
4. **启动并分层检查**。依次检查 Compose 配置、拉取镜像、启动容器。分别记录容器运行、网关鉴权通过、目标实例运行、插件服务就绪、账号在线。网关可在实例停止时继续展示页面，HTTP 首页可访问只证明面板已响应。
5. **配置和登录**。面板密码、个人 QQ 的 NTQQ Auth Token、OneBot 等连接密钥分别管理。个人 QQ 首次登录保留原生扫码流程。只用 QQ 官方机器人或 Telegram 可跳过 NTQQ 步骤。见[官方安装指引](https://luckylillia.com/guide/choice_install)。

## 远程面板接口

以下来自 v9.0.13 WebUI 实现，按内部接口维护兼容性。首版以默认统一网关为目标。建立隧道后先读版本与实例列表，指定实例时始终显式带上 `/i/<实例名>`，避免误改默认实例。若使用 `--no-manager`，管理接口不可依赖，应识别并提示模式差异。

| 操作 | 方法与路径 | 用法 |
| --- | --- | --- |
| 运行版本 | `GET /api/core-update/status` | 读取 `data.current` |
| 实例列表 | `GET /api/manager/instances` | 读取 `data.selected` 和 `data.instances` |
| 启停实例 | `POST /api/manager/instances/<name>/{start,stop,restart}` | 只影响指定实例。整个服务停止后用 SSH 恢复 |
| 实例近期日志 | `GET /api/manager/instances/<name>/logs` | 展示前脱敏 |
| 账号状态 | `GET /i/<name>/api/bots` | 区分尚未登录和服务故障 |
| 实例设置 | `GET / POST /i/<name>/api/config` | 读取时检查 `envLocked`，保存时提交 `{config}` |
| 插件列表 | `GET /i/<name>/api/plugins` | 找到具体条目 ID，同一包可有多个条目 |
| 插件配置 | `GET /i/<name>/api/plugins/<id>/schema` | 读取 `schema`、`config`、`effective`、`rev` 和密钥字段信息 |
| 保存配置 | `PUT /i/<name>/api/plugins/<id>/config` | 基于已读配置合并修改，提交 `{config, ifRev: rev}`，显式清空密钥时才传 `clear` |
| 启停插件 | `POST /i/<name>/api/plugins/<id>/{enable,disable,reload}` | 处理信任提示和依赖状态 |

源码依据：[网关路由](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/src/main/manager/gateway.ts) · [实例接口](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/src/main/manager/api.ts) · [运行版本](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/src/main/manager/coreUpdateHandler.ts) · [配置和账号路由](https://github.com/LuckyLilliaDev/LuckyLilliaBot/tree/v9.0.13/src/plugin/internal/service/webui/BE/routes) · [插件配置客户端](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/src/plugin/internal/service/webui/FE/utils/pluginApi.ts)。

- **鉴权**。已设置密码时，网关接受 `X-WebUI-Token` 请求头，值为 WebUI 密码的 SHA-256 十六进制摘要。摘要同样属于敏感凭据。通过 `X-Webui-Auth` 区分面板鉴权失败与业务拒绝，密码错误时停止自动重试。所有实例共用网关密码，连续输错 4 次会锁定 1 小时。[网关鉴权源码](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/src/main/manager/auth.ts)
- **配置一致性**。保存时保留未编辑字段和密钥掩码，遇到 409 重新读取并显示差异，400 显示字段错误，428 显示待信任的包。保存后回读状态。运行中避免直接改 JSON，离线编辑前按[官方文件说明](https://luckylillia.com/guide/config_file)停掉对应实例。[密钥处理源码](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/src/plugin/host/secrets.ts)
- **权限**。管理插件只装在可信管理端。优先使用 SSH Agent 或本机密钥引用。WebUI 的 `role('secret')` 只对返回值打码，磁盘仍可能保留明文。只向前端提供指定主机的预定义动作，避免任意命令、任意端口转发或透传 URL。插件停用时关闭 SSH 连接和临时监听。[插件数据文档](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/docs/config-and-data.md)

## 首轮原型验收

| 场景 | 验收重点 |
| --- | --- |
| 空白 Linux 主机已装 Compose | 完成部署，仅经隧道打开面板。关掉管理端后远端仍运行，重连可找回实例 |
| 个人 QQ 首次登录 | [安装脚本](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/script/install-llbot-docker.sh)写入挂载目录根部的 `auth_token.txt`，[文件文档](https://luckylillia.com/guide/config_file)指向 `data/plugin-data/@luckylillia-dev+plugin-nt-protocol/auth_token.txt`。先由原生面板录入，验证重启后仍有效，再决定是否自动写文件 |
| 配置冲突与断线 | 同时用面板和插件编辑应触发版本冲突。SSH 中断后重连先查询实际状态，避免重复部署或重置密码 |
| 既有部署与升级 | 先比对运行版本和镜像版本。容器可能优先加载数据卷中较新的兼容核心，回滚演练必须包含数据卷备份及还原，见[运行时选择逻辑](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/src/main/runtime.ts) |

建议原型先跑通一台主机、一个默认实例、一次原生面板登录，以及一项可回读的配置修改。跨主机批量管理、自动安装 Docker、NativeQQ 镜像和自动升级回滚可在完成上述验证后分别评估。
