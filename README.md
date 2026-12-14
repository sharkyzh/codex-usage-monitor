# Usage Monitor 1.1.2

Windows 本地 Codex 插件，按北京时间显示 Codex Proxy RS 当前账号的今日 Token、请求数、缓存率、实际消费和活动分组额度。数据来自所连接实例的个人用量统计，范围可能包括其他客户端，不等于单条 Codex 会话的消耗。

## 安装

需要 Windows、支持 MCP Apps 的 Codex 桌面客户端、Codex CLI 和 PATH 中的 Node.js 22.16 以上版本。已用 Node.js 24 测试。使用本地会话，云端会话无法访问本机插件。

1. 将安装包完整解压到长期保留的目录，保留隐藏的 `.agents` 和 `.codex-plugin`。已有源码目录也可直接使用其中已构建的版本。
2. 在包含本文件和 `.agents` 的根目录打开 PowerShell，运行下方命令。它们会向当前用户的 Codex 添加本地市场和插件。本地市场只需注册一次。安装包已包含运行代码，无需执行 npm install。
3. 重新打开 Codex，从主侧边栏的插件入口打开「今日用量」全局页面，无需先进入某个工作会话。也可以在本地会话侧面板中选择「今日用量」，或在聊天中使用 `@Usage Monitor 打开今日用量面板`。具体入口和标签展示取决于客户端版本。

```powershell
codex plugin marketplace add "."
codex plugin add "usage-monitor@usage-monitor-local"
```

## 手动更新

Codex 从已注册的本地市场目录读取插件。可运行 `codex plugin marketplace list`，查看 `usage-monitor-local` 对应的目录。目录未变时，无需重新添加市场，也无需运行 `codex plugin marketplace upgrade`。

1. 完全退出 Codex 桌面客户端，在上述目录打开独立的 PowerShell 窗口。
2. 根据更新来源准备新版插件，任选一种方式。
   - 使用**新版安装包**时，将安装包完整解压到原安装目录，保留隐藏的 `.agents` 和 `.codex-plugin`。可直接进入下一步。
   - **从源码更新**时，在更新源码后运行 `npm run build`，构建成功后再继续。首次构建或依赖变更时，先运行 `npm ci --ignore-scripts`。
3. 运行下方命令重新安装插件，核对输出中的 `version` 和 `installedPath`。

   ```powershell
   codex plugin add "usage-monitor@usage-monitor-local" --json
   ```

4. 重新启动 Codex，打开「今日用量」面板确认更新生效。

**如果提示“拒绝访问”或 `failed to back up plugin cache entry`**，旧版插件目录可能仍被占用。确认已退出正在使用该插件的 Codex 桌面客户端和 CLI 会话，再从独立的 PowerShell 窗口重试第 3 步。

自行发布新版时，建议在构建前递增 `plugins/usage-monitor/.codex-plugin/plugin.json` 中的 `version`，让 Codex 使用新的版本缓存目录。同步更新 `package.json`、`package-lock.json` 中的项目版本、`src/server.ts` 和 `src/ui/main.ts` 中的版本号，以及本文件标题。使用已构建的安装包时无需手动修改版本号。

## 常用管理命令

在 PowerShell 中运行以下命令。涉及 npm 的命令需在源码根目录执行。

| 操作 | 命令 |
| --- | --- |
| 查看本地市场名称和目录 | `codex plugin marketplace list` |
| 查看本地用量工具市场中的插件 | `codex plugin list --marketplace usage-monitor-local` |
| 安装或更新插件并显示版本和路径 | `codex plugin add "usage-monitor@usage-monitor-local" --json` |
| 构建插件 | `npm run build` |
| 构建并运行自动化测试 | `npm run check` |
| 使用当前构建运行面板界面测试 | `npm run test:ui` |

## 使用与隐私

- 全局页面和会话面板共享本机登录状态，按可用宽度调整布局。全局入口便于随时返回查看，各会话的侧面板分别打开，切换会话时不会自动固定同一个面板。
- 点击右上角的三色色样，可切换青瓷（默认）、深海、紫藤、暖杏四套配色。明暗模式跟随 Codex。配色偏好保存在面板本地存储中，宿主禁用存储时仅在当前面板生效。
- 输入服务根地址和用户名，点击「继续登录」。核对 Windows 密码框中的实际地址和账号后输入密码。不要把密码粘贴进聊天。远程地址要求 HTTPS，仅 localhost、127.0.0.1 和 [::1] 可以使用 HTTP。请使用最终服务地址，插件拒绝重定向。
- 服务地址、用户名和选中的分组会通过面板工具传给本地服务。密码仅用于当次登录，不通过 MCP 工具参数传递。会话 Cookie 和账号设置在本机使用 Windows DPAPI 按当前用户加密保存于 `%LOCALAPPDATA%/CodexUsageMonitor/account.dat`。同一 Windows 账号下的插件实例共享一个登录状态。
- 统计结果放在应用专用的工具结果元数据里，普通聊天工具仅打开面板。面板及其标签会显示消费金额，分享屏幕时请注意。宿主可能需要批准本地工具调用。
- 打开时先显示四张统计卡片，等待 Codex 调用插件期间用 `--` 占位。用量、缓存率和分组额度分别更新，先返回的先显示。普通工具调用单次等待上限为 30 秒，登录保留 150 秒供输入密码。单个上游请求超时为 10 秒。插件只向标准错误流记录接口简称、状态和耗时，不写入请求地址、账号、凭据或统计值。
- 最近一次统计保存在 `%LOCALAPPDATA%/CodexUsageMonitor/snapshot.dat`，使用与账号和登录会话绑定的密钥加密。新进程读取登录信息后可先显示同一会话当日的缓存，标注“上次”和北京时间，再联网更新。切换会话、清除登录或检测到会话过期时清空缓存。缓存不可读时直接重新获取。
- 用量和缓存率默认每 60 秒更新，额度每 5 分钟更新。手动刷新会同时获取三项数据。宿主通知面板隐藏时暂停自动刷新，恢复可见时检查缓存。打开账号设置期间也会暂停。多个会话可能分别发出请求。
- 下拉框选择分组，额度条显示所选组剩余金额最少的周期。分组选择只影响额度，四项日用量仍为个人汇总。没有限制的分组显示「不限额」。部分数据暂不可用时显示 `--` 或保留带时间标记的旧数据。跨北京时间零点清除昨日用量。
- 会话失效需重新登录。打开右上角账号设置可清除本机会话，此操作不会撤销远程会话。卸载前建议先清除。会话失效或权限不足时请核对实例版本与账号权限。
- 登录使用 Windows PowerShell 和系统 WPF 密码框。若组织策略禁止运行本地程序或弹出窗口，登录可能无法完成。无需运行 SubscribeMonitor，无需开放本机网络端口。

## 开发与扩展（仅源码目录）

```powershell
npm ci --ignore-scripts
npm run check
npm run test:ui
```

构建生成 `plugins/usage-monitor/server.cjs` 与 `panel.html`。界面测试使用本机 Edge 和模拟的 MCP Apps 宿主，拦截外部请求。测试截图在 `artifacts/`。使用 `tests/codex-smoke.mjs` 前，需在项目的 `artifacts/codex-test` 隔离 CODEX_HOME 中安装测试包。该检查仅启动隔离 app-server 并读取工具清单。请勿将测试配置设为日常配置。

新增数据源时，在 `src/providers/` 实现 `ProviderDefinition` 的登录和连接逻辑，返回 `IUsageProvider`，再在 `src/providers/index.ts` 注册。适配器将上游结果转换为 `Usage` 和 `Quota[]`，无可用值时使用 null，缓存率使用 0 到 1。首版的登录界面支持用户名和密码，增加 TOTP 等认证过程需要同步扩展交互。为新适配器添加脱敏的响应样本和回环测试。

## 文件说明

- `.agents/plugins/marketplace.json` 声明项目本地市场。`plugins/usage-monitor/.codex-plugin/plugin.json` 和 `.mcp.json` 声明插件及相对启动路径。
- `src/core.ts` 定义数据源接口、额度选择和缓存。`src/providers/proxy.ts` 处理 Codex Proxy RS 协议，`src/providers/index.ts` 注册数据源。
- `src/windows.ts` 负责本机密码提示和凭据保护。`src/server.ts` 注册 MCP 工具与资源。`src/panel.ts` 定义面板数据。
- `src/ui/index.html`、`style.css`、`main.ts` 分别负责布局、明暗主题和面板交互。
- `package.json`、`package-lock.json`、`tsconfig.json`、`build.mjs` 固定依赖和构建流程。`.gitignore` 排除依赖和验证产物。
- `tests/provider.test.ts` 验证数据映射、网络和刷新策略。`tests/plugin.test.ts` 验证加密会话和打包的 MCP 服务。`tests/panel.mjs` 和 `tests/codex-smoke.mjs` 分别检查浏览器面板和 Codex 工具发现。
