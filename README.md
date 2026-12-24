# LLBot Remote Deploy

在 LLBot WebUI 里通过 SSH 部署和更新远端 [LuckyLillia CLI](https://github.com/LuckyLilliaDev/LuckyLillia.CLI)，查看服务器资源和服务状态。默认通过 SSH 隧道打开远程面板，无需向公网开放端口。

## 快速开始

准备一台 Linux x64 或 ARM64 服务器，提供 systemd、bash、unzip、sha256sum 和至少 512 MiB 可用空间。SSH 需支持密码登录、SFTP 和 TCP 转发。

1. **安装插件**　在本机 LLBot WebUI 导入插件 `.tgz` 安装包并启用，打开侧栏「远程部署」。
2. **连接服务器**　填写 SSH 地址、端口、用户名和密码。首次连接时，通过服务器控制台核对主机指纹。
3. **部署 LLBot**　点击「一键部署 LLBot」，选择面板端口（默认 `3080`）并确认。已有安装可跳过此步，未自动识别时可指定 CLI 目录。
4. **打开面板**　点击「打开远程 WebUI」。新部署的面板没有预设密码，**首次打开后立即设置强密码**。

使用 SSH 隧道时，请在运行管理端的电脑上访问面板，并保持「远程部署」页面打开。断开 SSH 会关闭隧道，远端 LLBot 继续由 systemd 管理。

## 从其他设备访问（可选）

公网 HTTPS 默认关闭，无需域名。面板设好密码后，在「公网访问」中选择独立端口，点击「对公网开放 WebUI」。

- 在防火墙和云安全组中仅向可信 IP 放行 TCP `8443`（默认值），无需开放 `3080`。
- 访问 `https://服务器公网IP:8443/`。浏览器会提示自签名证书不受信任，登录前请核对证书的 SHA-256 指纹与插件显示的一致。
- **断开 SSH 不会关闭公网访问。** 用原 SSH 账号重新连接，点击「关闭公网访问」即可停用。再次开启会生成新证书。

HTTPS 代理可复用 LLBot 的 Node.js。远端需有 OpenSSL、`timeout` 和 `flock`，使用 root 开启时还需 systemd 236 或更高版本。

## 更新 LLBot

用原部署账号连接，点击「检查更新」→「更新 LLBot」。仅支持本插件部署的实例。更新会短暂停服，迁移 `bin/llbot/data`，并将旧安装保留在同级的 `llbot-backup.*/llbot` 目录中。

## 从源码打包

使用 Node.js 24，在项目根目录执行以下命令。生成的 `.tgz` 可直接导入 WebUI。

```sh
npm ci
npm run check
npm pack
```

[MIT 许可证](LICENSE)
