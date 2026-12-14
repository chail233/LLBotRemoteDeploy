# LLBot Remote Deploy

LuckyLilliaBot 远程部署插件。计划在本地 WebUI 中通过 SSH 管理 Linux 服务器，使用官方 CLI 无头运行 LLBot，由 systemd 托管进程，通过 SSH 隧道访问远程面板。

「远程部署」页可以填写一台服务器的连接信息并复制 SSH 命令。目前通过终端执行连接，密码需在终端提示时输入。页面不会向管理端发送密码。插件内连接、远程安装和服务管理尚未实现。

地址、端口和用户名自动保存在当前 WebUI 的 IndexedDB 中，按实例区分。密码默认只保留在当前页面，勾选后使用 AES-GCM 加密保存。密钥也存放在同一浏览器环境，可信度取决于设备和同源插件。仅在可信设备上使用。取消勾选或更改连接目标后会清除已保存的密码。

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

也可使用 `npm pack` 创建本地安装包，再通过 WebUI 导入。项目默认禁止发布到 npm。

## 代码结构

| 文件 | 用途 |
| --- | --- |
| `package.json` | 插件清单、WebUI 入口、开发命令 |
| `src/index.ts` | 注册受 WebUI 登录保护的 `GET /api/remote-deploy/status` |
| `src/webui/index.tsx` | 注册侧栏页面，使用宿主的 React 和 WebUI SDK |
| `src/webui/profile.ts` | 浏览器本地存储与 SSH 命令生成 |
| `test/index.test.ts` | 用官方 SDK 测试宿主和模拟 WebUI 服务检查路由行为 |

后端编译到 `lib/index.js`，前端编译到 `lib/webui/index.js`。宿主会将整个 `lib/webui/` 目录提供给浏览器，后端代码和凭据请放在该目录之外。前端跨目录引用后端类型时使用 `import type`。

## 参考

- [官方插件开发指南](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/docs/getting-started.md)
- [官方 WebUI 扩展指南](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/docs/webui.md)
- [Linux CLI 启动器](https://github.com/LuckyLilliaDev/LuckyLillia.CLI)
- [早期调研与面板接口清单](RESEARCH.md) 记录了 Docker 备选方案，首版计划采用 CLI + systemd。
