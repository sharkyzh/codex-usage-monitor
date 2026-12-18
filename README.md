# Usage Monitor 0.0.20

适用于 Windows 和 macOS 的本地 Codex 插件，按北京时间显示 Codex Proxy RS 当前账号的今日 Token、请求数、缓存率、实际消费和活动分组额度。数据来自所连接实例的个人用量统计，范围可能包括其他客户端，不等于单条 Codex 会话的消耗。

除了打开面板，还可以[在聊天中查询用量](#在聊天中查询用量)、比较多个账号的剩余额度或切换监控账号。

![今日用量面板，展示模拟账号的消费、额度和缓存率](docs/preview.png)

## 快速安装

准备 Windows 或 macOS、支持 MCP Apps 的 Codex 桌面客户端、Codex CLI、Node.js 22.16 或更高版本（推荐 24）和自己的 Codex Proxy RS 账号。在 Windows PowerShell 或 macOS 终端确认 `codex --version` 和 `node --version` 可用。安装和更新前请完全退出 Codex。

macOS 从 0.0.16 开始支持。Apple Silicon 和 Intel 使用同一个包，需确保本机能运行上述客户端和 Node.js。换电脑或系统后请重新登录，两个系统的加密文件不能互换。

**以下方式任选一种。** 它们共用市场名 `usage-monitor-local`，更新时请沿用原方式。用 `codex plugin marketplace list` 可查看当前来源。

### 方式一 · GitHub 插件市场

需要 Git 和 GitHub 访问权限。在独立的终端窗口中运行以下命令，直接安装 `main` 分支中已构建的插件。

```powershell
codex plugin marketplace add sharkyzh/codex-usage-monitor --ref main
codex plugin add "usage-monitor@usage-monitor-local" --json
```

后续更新时运行以下两条命令。此渠道跟随 `main`，可能比最新正式版更新。

```powershell
codex plugin marketplace upgrade usage-monitor-local
codex plugin add "usage-monitor@usage-monitor-local" --json
```

### 方式二 · 双击安装正式版

1. 在 [GitHub Releases](https://github.com/sharkyzh/codex-usage-monitor/releases) 中下载附件 **`usage-monitor-v版本号.zip`**。GitHub 自动提供的 `Source code` 是源码包。若尚无发行版，请使用方式一。
2. 完整解压到新目录，保留 `.agents`、`.codex-plugin` 和 `.mcp.json` 等隐藏项目。Windows 双击 **`install.cmd`**，macOS 双击 **`install.command`**。无需 Git、npm 或管理员权限。
3. 看到「已安装并验证」后即可移走解压目录。插件市场保存在下表所列数据目录的 `marketplace` 子目录。更新时下载新版并重复以上步骤，无需清除账号。

| 系统 | 数据目录 | 在下载目录校验安装包 |
| --- | --- | --- |
| Windows | `%LOCALAPPDATA%\CodexUsageMonitor` | `Get-FileHash .\usage-monitor-v*.zip -Algorithm SHA256` |
| macOS | `~/Library/Application Support/CodexUsageMonitor` | `shasum -a 256 usage-monitor-v*.zip` |

请与同版本的 `.zip.sha256` 附件比对。若 macOS 无法双击启动脚本，确认来源和校验值后，在解压目录打开终端，运行 `node install.mjs`。

### 首次使用与故障排查

重启 Codex，从主侧边栏的插件入口打开「今日用量」，或在本地会话中输入 `@Usage Monitor 打开今日用量面板`。填写服务根地址、用户名，在系统密码框中登录。云端会话无法访问本机插件。

- **出现同名市场提示**时，脚本会停止。原先手动注册本地目录的用户可将新版 ZIP 完整解压到原目录，在该目录执行 `codex plugin add "usage-monitor@usage-monitor-local" --json`。请保留该目录。
- **提示“拒绝访问”或 `failed to back up plugin cache entry`** 时，请退出正在使用插件的 Codex 桌面客户端和 CLI 会话，再从独立的 PowerShell 窗口重试。
- **macOS 提示无法读写凭据**时，请确认登录钥匙串已解锁，并允许本机访问 Usage Monitor 的钥匙串项目。系统拒绝访问时插件会停止读写加密账号文件。
- **使用完整源码**时，还需要 npm。在根目录运行 `node install.mjs` 会在缺少 `node_modules` 时安装依赖，构建后从源码目录注册并安装。依赖变更后先运行 `npm ci --ignore-scripts`。双击安装脚本也支持命令行运行，Windows 使用 `.\install.cmd --no-pause`，macOS 使用 `sh install.command --no-pause`。

## 常用管理命令

在 PowerShell 或终端中运行以下命令。涉及 npm 的命令需在源码根目录执行。

| 操作 | 命令 |
| --- | --- |
| 安装或更新本地包或源码版 | `node install.mjs` |
| 查看本地市场名称和目录 | `codex plugin marketplace list` |
| 查看本地用量工具市场中的插件 | `codex plugin list --marketplace usage-monitor-local` |
| 安装或更新插件并显示版本和路径 | `codex plugin add "usage-monitor@usage-monitor-local" --json` |
| 构建插件 | `npm run build` |
| 构建并运行自动化测试 | `npm run check` |
| 使用当前构建运行面板界面测试 | `npm run test:ui` |
| 构建、测试并生成双平台安装包和校验文件 | `npm run package` |

## 在聊天中查询用量

插件共注册 10 个 MCP 工具，其中 5 个可由 Codex 在聊天中调用，另外 5 个仅供面板内部使用。首次查询用量前，请先在面板中登录。

在本地会话中输入 `@Usage Monitor`，然后直接提问，例如「强制刷新今天的用量，告诉我用了多少 Token、花了多少钱」或「比较所有账号的剩余额度，分别列出重置时间」。

**隐私提示**　查询结果中的账号 ID、用量、金额和分组信息会进入聊天上下文。列出账号还会返回用户名。面板的隐藏金额设置只影响界面显示。如果希望统计数据只在面板中显示，请使用 `@Usage Monitor 打开今日用量面板`。聊天工具不会返回服务地址、密码或会话 Cookie。

### 聊天可用的 MCP 工具

| 工具 | 操作 | 功能 | 参数 |
| --- | --- | --- | --- |
| `show_monitor` | 只读 | 打开今日用量面板 | 无 |
| `get_today_usage` | 只读 | 查询今日 Token 明细、请求健康、费用和缓存率 | 可选 `accountId`、`force`、`detail` |
| `get_quotas` | 只读 | 查询各分组每个周期的上限、已用金额、剩余额度和重置时间 | 可选 `accountId`、`allAccounts`、`force` |
| `list_accounts` | 只读 | 列出本机已保存的账号 ID、用户名和当前账号 ID，不校验会话是否过期 | 无 |
| `set_active_account` | 切换账号 | 修改同一本机用户下所有用量面板的当前账号，不改变 Codex 本身的登录账号 | 必填 `accountId` |

### 查询范围与结果

- **指定账号**　两项查询默认读取当前账号。将 `list_accounts` 返回的 `accounts[].id` 传给 `accountId` 即可查询其他账号。**查询不会切换当前账号**。
- **比较全部账号**　调用 `get_quotas` 时传入 `{"allAccounts": true}`，此时不能同时指定 `accountId`。某个账号过期时，该账号会标记 `expired`，其他账号仍可返回结果。
- **查看额度**　`selectedGroupId` 对应面板显示的分组，`limitingPeriod` 表示剩余额度最少的周期。`unlimited: true` 表示该组不限额。分组选择不影响个人用量统计。
- **强制刷新**　查询与面板共享缓存。传入 `{"force": true}` 可刷新所查指标。用量查询中的 `usageError`、`cacheRateError` 和额度查询中各账号的 `error` 分别标记刷新错误。对应数值若仍存在，则来自上次成功读取，缺失值为 `null`。
- **读懂数值**　缓存率范围为 0 到 1，例如 `0.86` 表示 86%。`usageAt`、`cacheRateAt` 和 `updatedAt` 是毫秒时间戳，额度重置时间 `resetsAt` 为 ISO 8601 字符串或 `null`。

- **查看详情**　`get_today_usage` 默认返回个人汇总，不携带分时数组。`requests` 为总请求，`successRequests` 为成功请求。`healthAt` 和 `healthError` 单独标记请求统计的更新时间和错误，`costError` 表示消费金额回退失败。`approximateTokens` 或 `approximateRequests` 为真时，对应数值是近似值。
- **按需查询**　`detail` 可选 `model`（模型热点）、`performance`（总耗时分位数）或 `lastHour`（滚动 60 分钟，可跨北京时间零点）。详情结果带独立时间戳 `detail.at`，失败时查看 `detail.error`。按模型查询会将模型名称和各模型的统计传入聊天上下文。

### 面板内部工具

下面 5 个工具仅供面板调用。登录、移除账号、退出登录和更改所选分组请在面板中操作。

| 工具 | 功能 |
| --- | --- |
| `read_monitor` | 分步读取面板数据，包括用量、缓存率和额度 |
| `connect_account` | 打开本机密码框，登录或添加账号 |
| `switch_account` | 在面板内切换已保存的账号 |
| `select_group` | 选择面板显示的额度分组 |
| `disconnect_account` | 忘记指定账号的密码、移除指定账号或清除全部本地登录信息 |

## 使用与隐私

### 面板布局与外观

- 全局页面和会话面板共享本机登录状态。宽度达到 720 像素时，今日消费与分组额度并排显示。较窄的面板依次显示消费、三项用量指标和额度。全局入口便于随时返回查看，各会话的侧面板分别打开，切换会话时不会自动固定同一个面板。
- 点击右上角的明暗模式下拉框，可选择「跟随软件」（默认，跟随 Codex）、「浅色」或「深色」。窄屏时下拉框只显示模式图标和箭头。
- 点击旁边的三色色样，可独立切换晴海蓝（灯塔）、松针绿（林间小屋）和暮光紫（天文台）。首次使用或原配色已移除时，默认显示晴海蓝。菜单下方的「液态玻璃」默认开启，关闭即可切换到经典风格，不影响配色和明暗模式。选中配色、点击外部或按 Esc 可关闭浮层。

### 登录与隐私

- 输入服务根地址和用户名，点击「继续登录」。核对系统密码框中的实际地址和账号后输入密码。不要把密码粘贴进聊天。远程地址要求 HTTPS，仅 localhost、127.0.0.1 和 [::1] 可以使用 HTTP。请使用最终服务地址，插件拒绝重定向。
- **记住密码并自动登录**默认关闭，每个账号单独设置。新账号可在登录时勾选，已有账号可在「账号设置」中点击「记住密码并开启」，再通过系统密码框登录一次。请仅在受信任的设备上开启。
- 打开面板、刷新或通过聊天查询时，如果会话到期或服务返回 401，插件会使用已保存的密码向该账号原来的服务地址登录一次，再重试本次查询。自动登录返回 401、403 或新会话立即失效时，会清除该账号保存的密码，请手动重新登录。网络中断或限流时保留密码，可稍后重试。
- 在「账号设置」中点击「已开启 · 忘记密码」即可关闭自动登录并保留当前会话。取消勾选后成功重新登录、移除账号或退出登录也会清除对应的密码。
- 服务地址、用户名、是否开启自动登录和选中的分组会通过面板工具传给本地服务。密码不通过 MCP 工具参数或结果传递。会话 Cookie、多账号设置及选择记住的密码加密保存在数据目录的 `account.dat`。同一本机用户的全局页面和会话侧面板共享账号列表与当前活跃账号，切换后其他面板会在下次刷新时自动同步。
- **Windows** 使用 Windows PowerShell 和 WPF 密码框，DPAPI 按当前用户加密，兼容旧版单账号凭据。
- **macOS** 使用系统 AppleScript 隐藏输入框，120 秒未确认会取消。账号文件采用 AES-256-GCM 加密，随机密钥由登录钥匙串的 `CodexUsageMonitor` 项目保存。退出全部账号后只保留随机密钥供下次使用，钥匙串中没有登录密码或会话 Cookie。
- 打开面板时，统计结果通过应用专用的工具结果元数据传给面板。点击今日消费旁的眼睛图标，可隐藏当前面板及其标签中的金额，仍显示用量、额度比例和重置时间。明暗模式、配色、液态玻璃、隐藏金额与周/月额度时间标记计算方式（实时 / 按天）的偏好保存在面板本地存储中，宿主禁用存储时仅在当前面板生效。分享屏幕前请检查其他已打开的面板。宿主可能需要批准本地工具调用。
- 若组织策略禁止运行本地程序或弹出窗口，登录可能无法完成。无需运行 SubscribeMonitor，无需开放本机网络端口。
- 普通工具调用单次等待上限为 30 秒，登录保留 150 秒供输入密码。单个上游请求超时为 10 秒。插件只向标准错误流记录接口简称、状态和耗时，不写入请求地址、账号、凭据或统计值。

### 查看刷新状态

打开面板时，尚未加载的数据会显示为占位块。用量、缓存率和分组额度分别刷新，先返回的先显示。底部时间以**最近一次成功更新的指标**为准。例如，额度刚更新，但今日消费刷新失败并沿用上次的数值时，底部会显示「刚刚更新 · 含旧数据」。将鼠标悬停在底部时间上，或按 Tab 键将焦点移到这里，即可查看每项的更新时间（北京时间）和状态。

| 底部提示 | 如何理解 |
| --- | --- |
| 更新中 | 仍有指标在刷新，已显示的数值可能来自缓存。 |
| 含旧数据 | 有指标刷新失败，面板保留上次成功读取的数值，并在对应位置标注「旧数据」。 |
| 部分不可用 | 有指标读取失败且没有可用缓存，缺失的数值显示为 `--`。 |
| 未获取到数据 | 本次读取结束后，所有指标都没有可用的更新时间。 |

- 各账号最近一次统计分别保存在数据目录的 `snapshot-<id>.dat`，使用与对应账号和登录会话绑定的密钥加密。新进程读取或切换账号后可先显示该账号当日缓存，联网刷新时顶部统一提示“更新中”。移除账号、清除登录或检测到会话过期时仅清空对应账号缓存。缓存不可读时直接重新获取。
- 用量、缓存率和请求统计默认每 60 秒更新，额度每 5 分钟更新。手动刷新会同时获取这四项数据。跨北京时间零点时清除昨日用量。面板隐藏或打开账号菜单、账号设置时暂停自动刷新，恢复可见时检查缓存。多个会话可能分别发出请求。

### 用量分析

首次打开默认展开「趋势」，面板会记住展开或收起的偏好。支持新版统计的实例按以下方式展示数据。

- **趋势**　切换 Token、消费、请求或缓存率，悬停或用左右键查看分时数据。图表略去开头连续无活动的时段。图下显示最近一个完整小时的起止时间和统计值。点击「查看最近 60 分钟」可按当前时刻单独查询滚动窗口。
- **用量**　输入包含缓存读取，计算总量时只加输入和输出。Token 缓存率按缓存读取除以输入计算，无输入时显示 `--`。请求缓存命中率是另一个指标。
- **成本**　查看缓存节省、服务层溢价、每次请求费用和费用覆盖率。隐藏金额也会遮挡详情和图表中的消费数字。
- **健康**　主面板优先展示成功请求。全部请求、成功率和完成率以服务返回为准。进入健康页会加载总耗时 P50、P95、P99。
- **热点**　按模型查看请求占比、Token、费用和延迟。热点、耗时分布和滚动窗口分别显示查询时间，可单独刷新。

常规用量每分钟读取一次成本卡和一次健康卡，缓存率与成本共用响应。费用覆盖不完整、币种异常或旧实例缺少精确统计时，按需查询摘要。摘要中的缩写会标为近似值 `≈`，此时不可复制精确 Token。缺少分析数据时保留原有概览和额度。

### 读懂分组额度

选择分组只影响额度。今日消费、Token 用量、请求次数和缓存率始终是当前账号的个人汇总。

- **已用额度**　面板优先显示剩余金额最少的周期。额度条的填充长度代表已用比例。达到 80% 时提示「即将用尽」，达到 95% 时提示「余额不足」，超过上限时显示超额金额。没有限制的分组显示「不限额」。
- **已过时间**　小三角（经典风格为竖线）标记周期进度。例如「已用 40%」和「已过25%」表示周期才过四分之一，额度已用了四成。展开「其他周期」可分别查看各周期的用量和进度，悬停可查看具体重置时间。
- **用完时间预测**　点击周额度或月额度的进度标签，可在「实时」和「按天」之间切换。「实时」按本周期平均消耗速率估算，「按天」按日均消耗估算。若预计到重置时仍有剩余，面板会提示「本周期够用」。

### 复制数值与管理账号

- 点击 Token 数字可复制完整数值。在「账号设置」中，点击用户名旁的复制按钮可复制用户名。复制成功后会短暂显示「已复制」。宿主禁止写入剪贴板时可手动复制。
- 点击右上角账号按钮可打开快捷切换菜单，直接在不同已登录账号间一键免密切换，或点击「添加账号」「账号设置」进入管理弹窗。添加账号默认保留当前数据源和服务地址，可按需修改后登录新账号（最多保存 20 个账号，同一服务地址与用户名重复登录会更新会话）。点击关闭按钮、弹窗外的遮罩或按 Esc 可返回用量面板。
- 保存多个账号后，可在「账号设置」中滚动查看账号列表，单独移除某个账号，或选择「退出当前账号」「退出全部账号」。单独移除时，请核对确认框中加粗的用户名。移除当前账号后，面板会自动切换到另一个已保存的账号。
- 移除最后一个账号或退出全部账号会清除本机保存的所有账号信息和用量缓存。同一本机用户下的其他面板将在下次读取时同步，远程会话不受影响。卸载前建议先退出全部账号。
- 当前账号会话失效时，可直接重新登录、移除该账号，或通过右上角菜单切换到其他有效账号。会话失效或权限不足时请核对实例版本与账号权限。

## 开发与扩展（仅源码目录）

### 发布正式版

1. 修改根目录 `package.json` 的 `version`，使用三段数字版本号。构建会同步插件清单、锁文件和本文标题。Codex 根据插件清单版本选择安装缓存目录。
2. 在 Windows 或 macOS 上运行下方命令。检查 `artifacts/usage-monitor-v版本号.zip` 和对应的 `.zip.sha256`，在独立环境中试装。发布流程会在 Windows 上打包，并在 macOS 上校验安装入口、构建结果、密码框脚本编译和真实钥匙串的模拟会话读写。发布前还应在 Mac 桌面端手动验证密码框确认、取消和重新登录。
3. 将源码、同步后的版本文件和 `plugins/usage-monitor/` 中的构建结果一起同步到 GitHub 的 `main`。确认仓库已启用 Actions，允许发布任务写入仓库内容。
4. 打开 [Actions → 发布 Usage Monitor](https://github.com/sharkyzh/codex-usage-monitor/actions/workflows/release.yml)，点击 **Run workflow**，选择 `main`，再点击 **Run workflow** 确认发布。按钮在工作流同步到 GitHub 默认分支后可用，需要仓库写入权限。
5. 工作流从选中提交的 `package.json` 读取版本。构建、测试、Git 产物核对、面板测试和校验和检查全部通过后，手动发布会为本次构建的提交创建缺失的标签，例如 `v1.2.3`，再创建 [GitHub Release](https://github.com/sharkyzh/codex-usage-monitor/releases)，附带安装包、SHA-256 和自动生成的发布说明。

也可以直接推送与版本一致的 Git 标签触发发布，两种方式任选其一。使用镜像时请确认对应的分支或标签已同步至 GitHub。

同名标签指向同一提交时可以复用，指向其他提交时会停止发布。已有 Release 不会被覆盖。若修复后提交已变化，请使用尚未占用的版本号重新构建、同步，再从 `main` 发起新运行。`Re-run jobs` 会重跑原提交。

```powershell
npm ci --ignore-scripts
npm run package
npm run test:ui
```

构建生成 `plugins/usage-monitor/server.cjs` 与 `panel.html`。界面测试使用本机 Edge 和模拟的 MCP Apps 宿主，拦截外部请求。测试截图在 `artifacts/`。使用 `tests/codex-smoke.mjs` 前，需在项目的 `artifacts/codex-test` 隔离 CODEX_HOME 中安装测试包。该检查仅启动隔离 app-server 并读取工具清单。请勿将测试配置设为日常配置。

新增数据源时，在 `src/providers/` 实现 `ProviderDefinition` 的登录和连接逻辑，返回 `IUsageProvider`，再在 `src/providers/index.ts` 注册。适配器将上游结果转换为 `Usage` 和 `Quota[]`，无可用值时使用 null，缓存率使用 0 到 1。首版的登录界面支持用户名和密码，增加 TOTP 等认证过程需要同步扩展交互。为新适配器添加脱敏的响应样本和回环测试。

## 文件说明

- `.agents/plugins/marketplace.json` 声明项目本地市场。`plugins/usage-monitor/.codex-plugin/plugin.json` 和 `.mcp.json` 声明插件及相对启动路径。
- `src/core.ts` 定义数据源接口、额度选择和缓存。`src/providers/proxy.ts` 处理 Codex Proxy RS 协议，`src/providers/index.ts` 注册数据源。
- `src/accounts.ts` 管理账号和缓存，`src/windows.ts`、`src/macos.ts` 分别负责本机密码提示和凭据保护。`src/server.ts` 注册 MCP 工具与资源。`src/panel.ts` 定义面板数据。
- `src/ui/index.html`、`style.css`、`main.ts` 分别负责布局、明暗主题和面板交互。
- `package.json`、`package-lock.json`、`tsconfig.json`、`build.mjs` 固定依赖和构建流程。`.gitignore` 排除依赖和验证产物。
- `tests/provider.test.ts` 验证数据映射、网络和刷新策略。`tests/plugin.test.ts` 验证加密会话和打包的 MCP 服务，在 macOS 上使用随机测试目录对应的独立钥匙串项目，测试后清理。`tests/macos.test.ts` 模拟系统命令验证凭据保护和错误处理。`tests/panel.mjs` 和 `tests/codex-smoke.mjs` 分别检查浏览器面板和 Codex 工具发现。
