# Usage Monitor 0.0.12

Windows 本地 Codex 插件，按北京时间显示 Codex Proxy RS 当前账号的今日 Token、请求数、缓存率、实际消费和活动分组额度。数据来自所连接实例的个人用量统计，范围可能包括其他客户端，不等于单条 Codex 会话的消耗。

除了打开面板，还可以[在聊天中查询用量](#在聊天中查询用量)、比较多个账号的剩余额度或切换监控账号。

## 一键构建、安装和更新

需要 Windows、支持 MCP Apps 的 Codex 桌面客户端，以及 PATH 中的 Codex CLI、Node.js 22.16 以上版本和 npm。已用 Node.js 24 测试。请使用本地会话，云端会话无法访问本机插件。

使用完整源码目录时，首次安装和后续更新都可以双击根目录的 **`install.cmd`**。建议先完全退出 Codex，以免旧版文件被占用。脚本会在缺少 `node_modules` 时安装项目依赖，构建插件，按需注册本地市场，再安装并核对版本号和安装文件。成功后重新启动 Codex。脚本不会自动递增版本号或清除登录信息。

在 PowerShell 中可运行 `.\install.cmd --no-pause`，结束时无需按键。若同名市场已指向其他目录，脚本会停止并显示原目录。若只拿到了预构建的安装包，请按下方说明手动安装。

## 手动安装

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

4. 重新启动 Codex，打开「今日用量」面板。若要验证聊天工具，可在本地会话中输入 `@Usage Monitor 列出已保存的账号，标出当前账号`。该操作会将用户名和账号 ID 返回给聊天。确认 Codex 调用了 `list_accounts`，没有保存账号时返回空列表也表示工具已加载。

**如果提示“拒绝访问”或 `failed to back up plugin cache entry`**，旧版插件目录可能仍被占用。确认已退出正在使用该插件的 Codex 桌面客户端和 CLI 会话，再从独立的 PowerShell 窗口重试第 3 步。

自行发布新版时，只需修改根目录 `package.json` 的 `version`，再运行一键脚本或 `npm run build`。构建会同步插件清单、锁文件中的项目版本和本文标题，服务端与面板也会使用该版本。Codex 根据 `plugins/usage-monitor/.codex-plugin/plugin.json` 中的版本选择安装缓存目录。

## 常用管理命令

在 PowerShell 中运行以下命令。涉及 npm 的命令需在源码根目录执行。

| 操作 | 命令 |
| --- | --- |
| 一键构建、安装或更新 | `.\install.cmd` |
| 查看本地市场名称和目录 | `codex plugin marketplace list` |
| 查看本地用量工具市场中的插件 | `codex plugin list --marketplace usage-monitor-local` |
| 安装或更新插件并显示版本和路径 | `codex plugin add "usage-monitor@usage-monitor-local" --json` |
| 构建插件 | `npm run build` |
| 构建并运行自动化测试 | `npm run check` |
| 使用当前构建运行面板界面测试 | `npm run test:ui` |

## 在聊天中查询用量

插件共注册 10 个 MCP 工具，其中 5 个可由 Codex 在聊天中调用，另外 5 个仅供面板内部使用。首次查询用量前，请先在面板中登录。

在本地会话中输入 `@Usage Monitor`，然后直接提问，例如「强制刷新今天的用量，告诉我用了多少 Token、花了多少钱」或「比较所有账号的剩余额度，分别列出重置时间」。

**隐私提示**　查询结果中的账号 ID、用量、金额和分组信息会进入聊天上下文。列出账号还会返回用户名。面板的隐藏金额设置只影响界面显示。如果希望统计数据只在面板中显示，请使用 `@Usage Monitor 打开今日用量面板`。聊天工具不会返回服务地址、密码或会话 Cookie。

### 聊天可用的 MCP 工具

| 工具 | 操作 | 功能 | 参数 |
| --- | --- | --- | --- |
| `show_monitor` | 只读 | 打开今日用量面板 | 无 |
| `get_today_usage` | 只读 | 查询北京时间当天的 Token、请求数、实际消费和缓存率 | 可选 `accountId`、`force` |
| `get_quotas` | 只读 | 查询各分组每个周期的上限、已用金额、剩余额度和重置时间 | 可选 `accountId`、`allAccounts`、`force` |
| `list_accounts` | 只读 | 列出本机已保存的账号 ID、用户名和当前账号 ID，不校验会话是否过期 | 无 |
| `set_active_account` | 切换账号 | 修改同一 Windows 用户下所有用量面板的当前账号，不改变 Codex 本身的登录账号 | 必填 `accountId` |

### 查询范围与结果

- **指定账号**　两项查询默认读取当前账号。将 `list_accounts` 返回的 `accounts[].id` 传给 `accountId` 即可查询其他账号。**查询不会切换当前账号**。
- **比较全部账号**　调用 `get_quotas` 时传入 `{"allAccounts": true}`，此时不能同时指定 `accountId`。某个账号过期时，该账号会标记 `expired`，其他账号仍可返回结果。
- **查看额度**　`selectedGroupId` 对应面板显示的分组，`limitingPeriod` 表示剩余额度最少的周期。`unlimited: true` 表示该组不限额。分组选择不影响个人用量统计。
- **强制刷新**　查询与面板共享缓存。传入 `{"force": true}` 可刷新所查指标。用量查询中的 `usageError`、`cacheRateError` 和额度查询中各账号的 `error` 分别标记刷新错误。对应数值若仍存在，则来自上次成功读取，缺失值为 `null`。
- **读懂数值**　缓存率范围为 0 到 1，例如 `0.86` 表示 86%。`usageAt`、`cacheRateAt` 和 `updatedAt` 是毫秒时间戳，额度重置时间 `resetsAt` 为 ISO 8601 字符串或 `null`。

### 面板内部工具

下面 5 个工具仅供面板调用。登录、移除账号、退出登录和更改所选分组请在面板中操作。

| 工具 | 功能 |
| --- | --- |
| `read_monitor` | 分步读取面板数据，包括用量、缓存率和额度 |
| `connect_account` | 打开本机密码框，登录或添加账号 |
| `switch_account` | 在面板内切换已保存的账号 |
| `select_group` | 选择面板显示的额度分组 |
| `disconnect_account` | 移除指定账号或清除全部本地登录信息 |

## 使用与隐私

- 全局页面和会话面板共享本机登录状态。宽度达到 720 像素时，今日消费与分组额度并排显示。较窄的面板依次显示消费、三项用量指标和额度。全局入口便于随时返回查看，各会话的侧面板分别打开，切换会话时不会自动固定同一个面板。
- 点击右上角的明暗模式下拉框，可选择「跟随软件」（默认，跟随 Codex）、「浅色」或「深色」。窄屏时下拉框只显示模式图标和箭头。
- 点击旁边的三色色样，可独立切换晴海蓝（灯塔）、松针绿（林间小屋）和暮光紫（天文台）。首次使用或原配色已移除时，默认显示晴海蓝。菜单下方的「液态玻璃」默认开启，关闭即可切换到经典风格，不影响配色和明暗模式。选中配色、点击外部或按 Esc 可关闭浮层。
- 输入服务根地址和用户名，点击「继续登录」。核对 Windows 密码框中的实际地址和账号后输入密码。不要把密码粘贴进聊天。远程地址要求 HTTPS，仅 localhost、127.0.0.1 和 [::1] 可以使用 HTTP。请使用最终服务地址，插件拒绝重定向。
- 服务地址、用户名和选中的分组会通过面板工具传给本地服务。密码仅用于当次登录，不通过 MCP 工具参数传递。会话 Cookie 和多账号设置在本机使用 Windows DPAPI 按当前用户加密保存于 `%LOCALAPPDATA%/CodexUsageMonitor/account.dat`（旧版单账号凭据会自动兼容迁移）。同一 Windows 账号下的全局页面和会话侧面板共享已保存的账号列表与当前活跃账号，切换账号后其他面板会在下次刷新时自动同步。
- 打开面板时，统计结果通过应用专用的工具结果元数据传给面板。点击今日消费旁的眼睛图标，可隐藏当前面板及其标签中的金额，仍显示用量、额度比例和重置时间。明暗模式、配色、液态玻璃、隐藏金额与周/月额度时间标记计算方式（实时 / 按天）的偏好保存在面板本地存储中，宿主禁用存储时仅在当前面板生效。分享屏幕前请检查其他已打开的面板。宿主可能需要批准本地工具调用。
- 打开时先显示占位块。用量、缓存率和分组额度分别更新，先返回的先显示。将鼠标悬停在底部更新时间上可查看各项的北京时间。普通工具调用单次等待上限为 30 秒，登录保留 150 秒供输入密码。单个上游请求超时为 10 秒。插件只向标准错误流记录接口简称、状态和耗时，不写入请求地址、账号、凭据或统计值。
- 各账号最近一次统计分别保存在 `%LOCALAPPDATA%/CodexUsageMonitor/snapshot-<id>.dat`，使用与对应账号和登录会话绑定的密钥加密。新进程读取或切换账号后可先显示该账号当日缓存，联网刷新时顶部统一提示“更新中”。移除账号、清除登录或检测到会话过期时仅清空对应账号缓存。缓存不可读时直接重新获取。
- 用量和缓存率默认每 60 秒更新，额度每 5 分钟更新。手动刷新会同时获取三项数据。宿主通知面板隐藏时暂停自动刷新，恢复可见时检查缓存。打开账号设置期间也会暂停。多个会话可能分别发出请求。
- 分组选择只影响额度，今日消费、Token 用量、请求次数和缓存率均为当前账号的个人汇总。额度条显示剩余金额最少的周期及已用比例，条下方的小三角（经典风格为竖线）标记当前周期已过进度（周/月额度可点击进度标签在「实时」和「按天」之间切换），并按本周期平均消耗速率预测用完日期/时间或提示「本周期够用」；达到 80% 和 95% 时分别提示即将用尽和余额不足，超过上限时显示超额金额。可展开「其他周期」或悬停查看具体重置时间。没有限制的分组显示「不限额」。部分数据暂不可用时显示 `--` 或在对应数字旁标注旧数据。跨北京时间零点清除昨日用量。
- 点击 Token 数字可复制完整数值。账号设置中可点击用户名旁的复制按钮。宿主禁止写入剪贴板时可手动复制。
- 点击右上角账号按钮可打开快捷切换菜单，直接在不同已登录账号间一键免密切换，或点击「添加账号」「账号设置」进入管理弹窗。添加账号默认保留当前数据源和服务地址，可按需修改后登录新账号（最多保存 20 个账号，同一服务地址与用户名重复登录会更新会话）。点击关闭按钮、弹窗外的遮罩或按 Esc 可返回用量面板。
- 在「账号设置」中可单独移除某个账号，或退出当前账号/退出全部账号。移除当前账号时，若仍有其他已保存账号会自动切换；移除最后一个账号或退出全部后，会清除本机保存的所有账号信息和用量缓存。同一 Windows 用户下的其他面板将在下次读取时同步，远程会话不受影响。卸载前建议先退出全部账号。当前账号会话失效时，可直接重新登录、移除该账号，或通过右上角菜单切换到其他有效账号。会话失效或权限不足时请核对实例版本与账号权限。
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
