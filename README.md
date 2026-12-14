# LLBot Remote Deploy

LuckyLilliaBot 远程部署插件。计划在本地 WebUI 中通过 SSH 管理 Linux 服务器，使用官方 CLI 无头运行 LLBot，由 systemd 托管进程，通过 SSH 隧道访问远程面板。

当前版本提供「远程部署」侧栏页面和管理端环境接口，用于验证 LLBot 插件加载、WebUI 登录和前后端通信。尚未实现 SSH、远程安装或服务管理，不需要服务器凭据。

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
2. 打开侧边栏「远程部署」，确认页面能显示管理端的操作系统、CPU 架构和 Node.js 版本。无需登录 QQ。
3. 修改源码时保持 `npm run dev` 运行。若宿主未开启热重载，重新加载插件即可。

也可使用 `npm pack` 创建本地安装包，再通过 WebUI 导入。项目默认禁止发布到 npm。

## 代码结构

| 文件 | 用途 |
| --- | --- |
| `package.json` | 插件清单、WebUI 入口、开发命令 |
| `src/index.ts` | 注册受 WebUI 登录保护的 `GET /api/remote-deploy/status` |
| `src/webui/index.tsx` | 注册侧栏页面，使用宿主的 React 和 WebUI SDK |
| `test/index.test.ts` | 用官方 SDK 测试宿主和模拟 WebUI 服务检查路由行为 |

后端编译到 `lib/index.js`，前端编译到 `lib/webui/index.js`。宿主会将整个 `lib/webui/` 目录提供给浏览器，后端代码和凭据请放在该目录之外。前端跨目录引用后端类型时使用 `import type`。

## 参考

- [官方插件开发指南](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/docs/getting-started.md)
- [官方 WebUI 扩展指南](https://github.com/LuckyLilliaDev/LuckyLilliaBot/blob/v9.0.13/docs/webui.md)
- [Linux CLI 启动器](https://github.com/LuckyLilliaDev/LuckyLillia.CLI)
- [早期调研与面板接口清单](RESEARCH.md) 记录了 Docker 备选方案，首版计划采用 CLI + systemd。
