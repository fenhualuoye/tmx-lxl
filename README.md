# 乾元 AI 安全审计 · 融合版

乾元可以直接调用 [tmx 的问答脱敏函数](tmx/semantic.py) 和 [中文实体识别模型](tmx/local_ner.py)。进入「敏感规则 → 问答检测模式」，选好模式后点「应用模式」。初次运行使用轻量模式。运行乾元时无需另开 tmx 控制台。

| 模式 | 处理位置 | 首次使用 |
| --- | --- | --- |
| 轻量 | 本机 Rust 规则、内部敏感词与问答关联 | 启动乾元即可，无需 Python |
| 标准 | 本机初筛后，由本机 Python 模型补充识别人名、地址和商业敏感内容 | 在 Windows 上安装带 Tk 和 py 启动器的 Python 3.12 x64，运行 [tmx/Setup.cmd](tmx/Setup.cmd)。已有可用环境时直接切换 |
| 集中 | 本机初筛后，通过 HTTPS 把剩余问答交给内网 tmx 服务 | 先按下文配置服务器，在页面核对接收地址并确认发送范围 |

切换到增强检测前会用虚构内容自检。标准模式在应用时加载模型，空闲 5 分钟后自动退出，下次使用时重新加载。切回轻量模式可立即释放模型。首次加载较慢，检测失败时隐藏本轮正文并标记「内容检测未完成」。修复依赖、证书或服务后可在页面重新检测。

模式保存在本机项目根目录的 `audit-mode.json`。切换时清除待配对消息，不主动重扫历史记录。原有正文采集授权仍须单独开启。规则测试按当前模式执行，请只输入虚构样本。隔离演示和只读预览沿用本机规则。原版 Python 程序仍可按 [tmx 使用说明](tmx/使用说明.txt) 独立运行。

## 集中模式部署

1. 在受控内网服务器准备本仓库及 tmx 的 Python 环境。证书的 IP 地址须包含在证书的使用者备用名称中。通过部署环境注入下表变量。令牌需在服务端和客户端一致，请用机密管理工具提供。
2. 在仓库根目录运行 `tmx\.venv\Scripts\python.exe -I -B -X utf8 integration\central_server.py`。首次加载模型后会显示 `TMX ready`。仅向获授权的客户端开放服务端口。
3. 设置客户端环境变量，重启乾元并切换到集中模式。接收地址变更后须重新核对并确认。访问 `/health` 可查看 `analysis` 下的模式和状态。

| 环境变量 | 设置位置 | 值 |
| --- | --- | --- |
| `QY_CENTER_BIND` | 服务器 | 内网 IPv4 地址。默认仅监听本机 `127.0.0.1` |
| `QY_CENTER_PORT` | 服务器 | 默认 `18443` |
| `QY_CENTER_CERT`、`QY_CENTER_KEY` | 服务器 | PEM 证书链及私钥的绝对路径 |
| `QY_CENTER_TOKEN` | 两端 | 32 到 256 个可打印、无空格的 ASCII 字符组成的随机令牌 |
| `QY_CENTER_URL` | 客户端 | 例如 `https://192.168.1.10:18443/v1/sanitize`，仅支持私有或回环 IPv4 |
| `QY_CENTER_CA` | 客户端 | 使用内部 CA 时填写受信任 CA 的 PEM 文件路径 |

服务只接收初筛后的一对问答，不附带账号、会话 ID、工具参数或本地敏感词表。文本仍可能含有未被初筛识别的信息。授权的 CSV 导入会在预览和确认时检测新内容。仅保存元数据、回看已归档消息和恢复已脱敏临时 CSV 时使用本机规则。服务端在内存中处理问答，返回结果后由乾元保存审计记录。集中模式不集中存储历史对话。

[乾元原版](https://github.com/fenhualuoye/lxl/tree/3c8c0ac8004c01c0e53ba2a6def3a1715824f231) 保留了融合前的版本。[tmx 原版](https://github.com/fenhualuoye/tmx/tree/df5020108f539624a12d936f1951dd4269695cb5) 的全部 59 个文件直接纳入本仓库的 tmx 目录，含浏览器扩展和模型许可。无需单独拉取子模块。

当前入口为 Rust 主服务 `qianyuan.exe`。它提供管理页面、接收 Codex 日志、执行敏感规则并把审计记录写入 SQLite。Rust 会自动启动 Node.js 桌面桥接程序。Microsoft Copilot 桌面采集与进程跟踪独立运行。GitHub Copilot 暂不接入。

## 首次获取源码

在准备存放项目的父目录中运行以下命令。已有本地仓库时可跳过这一步。

```powershell
git clone https://github.com/fenhualuoye/tmx-lxl.git tmx-lxl
Set-Location -LiteralPath '.\tmx-lxl'
```

首次运行先完成[构建](#构建)，再按下节启动。以下路径以 `E:\develop\projects\rust\tmx-lxl` 为例，请按实际位置调整。仓库包含测试样例 `demo.jsonl`，本机审计日志、数据库、敏感词表、账号登录状态和构建产物均不随源码分发。

## 内容风险与人工复核

构建后，在项目根目录执行 `.\target\debug\qianyuan.exe --risk-demo`，打开 [本机演示](http://127.0.0.1:17870/#overview)。已有隔离构建时可运行 `.\target\audit\qianyuan.exe --risk-demo`。程序优先使用可执行文件旁的 `audit-ui.html`，否则读取 `web/dist/index.html`。演示使用内存数据库和虚构问答，重启后重置处置记录。演示不连接采集端。

1. 总览左侧按风险等级和时间列出最多四条待办。右侧按本地日期汇总近七天命中的问答轮次，包括已处置的记录。零命中日只显示数字 0。
2. 点开「疑似对外分享敏感信息」，查看命中规则和本轮问答。示例中的投标底价和金额已隐藏，仍能查看工具名、耗时和执行结果。对外分享意图需要人工核实，无法据此确认已发送。
3. 选择「确认并处理」后可标记已解决。误报和已解决的告警都可重新复核。告警中心可按等级及状态筛选，工具连续失败单独展示。

同一来源、会话和轮次的命中合并为一条内容告警。新增命中规则会重新进入待复核。正式服务首次打开数据库时自动创建 `risk_reviews` 表，使用 `id`、`risk_id`、`state`、`reviewed_at` 记录流水号、关联告警、处置状态和时间。启动时不重扫历史正文。既有日志、备份和历史归档仍可能含明文。

### 脱敏范围

- Codex 开启正文采集后，第一条消息先记录命中标签，正文最多在内存中等待 5 分钟。会话和轮次标识相同的问答配对后再保存处理结果。缺少轮次标识、等候超时或重启时，未配对的正文不落盘。
- Copilot 桌面版等待同一会话的回复，再将处理过的问答写入临时 CSV。个人版历史 CSV 只关联同组内时间明确、相邻且相隔不超过 5 分钟的提问和回复。同名对话可能混淆。再次导入包含完整问答的 CSV 时，预览会提示需要补充脱敏的旧消息。企业版按同批次内的请求标识关联。
- 姓名、地址、手机号等可局部遮盖。商业机密结合保密措辞、业务和金额、谈判限额及本地样本相似度判断，命中时隐藏整轮。凭证和内部敏感词命中时隐藏该条消息。规则可能漏报或误报，启用正文后剩余文字以明文保存在本机。该功能用于事后复核，无法阻止用户发送。
- 正常启动时，Rust 服务向新启动的桌面桥接进程指定本机检测程序。检测不可用时，新归档只记录标签和元数据。升级时须核对旧版导入服务和采集进程是否已退出。

## 日常启动

在当前 Windows 用户的 PowerShell 中运行以下命令。源码有更新时先重新[构建](#构建)。切换旧版前先完成下文的停服和备份。

```powershell
Set-Location -LiteralPath 'E:\develop\projects\rust\tmx-lxl'
.\target\debug\qianyuan.exe --track-ms
```

保持终端运行，打开 [乾元总览](http://127.0.0.1:17862/#overview)。在另一个终端查看服务状态。

```powershell
Invoke-RestMethod -Uri 'http://127.0.0.1:17862/health'
```

正常主服务返回 `backend = rust`、`storage = sqlite`、`preview = false`。用 `counts` 核对工具调用、用量和消息记录数。访问健康检查也会触发一次微软归档同步。

- `--track-ms` 仅启用 Microsoft Copilot 运行跟踪。省略该参数可在启动时跳过运行跟踪。桌面对话采集、正文保存和 CSV 导入各自独立。
- 若要采集微软窗口新增对话，在[对话同步](http://127.0.0.1:17862/#history)中选择是否保存正文，再开启桌面采集。新启动的采集器默认关闭。变更正文选项前先停止采集。快速切换会话可能漏记，界面的正文 Token 仅统计可见问答，微软实际计费用量未知。
- Codex 接入和正文授权在管理页分别配置。程序优先使用 `CODEX_HOME`，未设置时使用 `%USERPROFILE%\.codex`。首次接入会备份同目录的 `config.toml` 为 `config.toml.ai-audit.bak`。修改遥测配置后须完全退出并重新启动 Codex。仅重启乾元会保留配置。

## Microsoft 365 Copilot 企业版

进入[工具接入的企业版演示](http://127.0.0.1:17862/#tools?demo=enterprise)，切换会话 A 和 B，再点击「模拟追问 A」。演示只使用页面内的样例，会话、消息和 Token 均不写入正式审计库。个人版的桌面读取和账户 CSV 仍由「对话导入」管理。桌面渠道按接入方式归为个人版，无法从窗口独立核实账号的许可证类型。

正式接入使用 Microsoft Graph 历史导出接口，当前每次手动读取指定成员最近 24 小时的记录。没有后台订阅或自动补齐更早的历史。请在目标租户中确认用户的 Copilot 服务计划和云环境满足[微软接口要求](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/api/ai-services/interaction-export/aiinteractionhistory-getallenterpriseinteractions)，由管理员为应用批准 `AiEnterpriseInteraction.Read.All` 应用权限。该权限覆盖全组织，本版只请求指定的成员。

1. 在运行新版乾元的服务进程中提供以下环境变量。请使用受控的机密管理工具注入密钥，避免把它写进项目文件、启动参数或前端。
2. 以新版程序启动主服务。此版本的独立构建位于 `target\enterprise\qianyuan.exe`，按常规方式重新构建的 `target\debug\qianyuan.exe` 也包含企业版接口。同一端口只运行一个主服务。切换主服务前先确认个人版正在进行的同步，重启后按需恢复采集。
3. 在「工具接入 → Microsoft 365 Copilot · 企业版 → 正式接入」选择本次是否保存正文，点击「同步最近 24 小时」。已配置只说明进程收到配置，实际权限以同步结果为准。缺少配置或授权时不会用演示数据补录。

| 进程环境变量 | 用途 |
|---|---|
| `QY_M365_TENANT_ID` | 目录的租户 ID，GUID |
| `QY_M365_CLIENT_ID` | 注册应用的客户端 ID，GUID |
| `QY_M365_USER_ID` | 目标成员的 Entra 用户对象 ID，GUID |
| `QY_M365_CLIENT_SECRET` | 应用客户端密钥的值 |

Rust 服务只接受来自本机后台的同步请求，由 Node.js 辅助进程完成微软身份验证和 Graph 分页。每批最多处理 100 页、1 万条交互和 16 MiB 响应数据，任一限制超出或中途失败时放弃整批。重复导入按消息去重。会话和成员标识经摘要处理，同一会话内按请求 ID 配对问答。缺少请求 ID 时单独列出，未知交互类型跳过，卡片仅提取支持的文本。

企业版写入本机 SQLite 的 `messages` 表，来源为 `microsoft-copilot-enterprise`，不经过个人版 CSV 归档。默认只保存元数据。勾选正文后按上文规则处理，可补齐本时间窗口中先前缺失的正文。取消勾选不删除过去的记录。Token 只按未命中规则的可见正文在本机估算，无法据此核对微软账单。

## 构建

构建脚本使用当前活动的 Rust stable `x86_64-pc-windows-gnu` 工具链、随附的 `rust-lld.exe` 和 Cargo。正常运行还需要能从 PATH 找到 `node.exe`，并保留 `web` 的依赖和前端产物。首次构建先在项目根目录执行以下步骤。已有匹配依赖时可跳过 `npm.cmd ci`。

```powershell
Set-Location -LiteralPath 'E:\develop\projects\rust\tmx-lxl'
Push-Location -LiteralPath '.\web'
try {
    npm.cmd ci
    if ($LASTEXITCODE -ne 0) { throw '前端依赖安装失败' }
    npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }
} finally {
    Pop-Location
}
.\scripts\build-rust.ps1
```

脚本在 `target\build-tools` 准备构建工具，执行 `cargo build --locked --bin qianyuan`。仅更新 Rust 源码时可单独运行脚本。服务先从可执行文件所在的 `target/debug` 或 `target/release` 推断项目目录，找不到时再按编译时项目根目录定位 `web\dist\index.html`、桥接脚本和数据库。迁移目录后应在新位置重新构建。

## 旧记录导入和存储

主库位于 `E:\develop\projects\rust\tmx-lxl\data\audit.sqlite3`，使用 SQLite WAL 模式。每次打开数据库都会读取项目根目录存在的旧文件，保留原文件。以下记录按各表的 `(source, id)` 去重，缺少来源的旧记录归为 Codex。

| 文件 | SQLite 表 | 导入行为 |
| --- | --- | --- |
| `native-events.jsonl` | `events` | 启动时导入工具调用，重复项跳过 |
| `native-usage.jsonl` | `usage` | 启动时导入模型响应，重复项跳过 |
| `conversation-audit.jsonl` | `messages` | 启动时导入对话记录 |
| `microsoft-history\messages.json` | `messages` | 启动时同步，主服务约每 3 秒检查一次文件修改时间和大小，同来源同 ID 的内容变化会更新 |

旧 JSONL 遇到无效记录可能导致启动失败。请保留原文件，按报错文件和行号核对。微软 UIA 与 CSV 来源不同，重叠内容可能分别计入。移除归档中的记录不会自动删除数据库中的对应行。演示的 `events.jsonl` 和运行跟踪的 `copilot-runtime.jsonl` 不属于上表的导入范围。内部敏感词保存在根目录 `audit-words.json`。授权保存的对话可能含明文，备份与原件应使用相同的访问限制。

## 端口和访问范围

仅使用本机 `127.0.0.1`。引用页面时保留端口及主机名，避免用 `localhost` 替代。服务会核对 Host 和浏览器 Origin。主服务管理操作要求同源 POST 及 `X-Audit-Action: local`，开启 Codex 正文另需 `X-Audit-Content: yes`。日志入口只接受不带 Origin 的 JSON POST。上述校验不提供用户身份认证，请勿将本机端口代理到外网或局域网。

| 端口 | 用途 |
| --- | --- |
| 17862 | Rust 主服务、管理页、Codex 的 `/v1/logs` 和过滤结果回送入口 `/filtered/v1/logs`。与旧 Node 主服务互斥 |
| 17863 | 可选本机 OpenTelemetry Collector 的日志接收端，须独立运行。Rust 先在本地处理记录，再尝试转发 |
| 17864 | `--preview` 预览端口。跳过桌面桥接，只允许 GET 及对话查询、规则测试这两种 POST |
| 17865 | 旧有 GitHub Copilot 接入使用的本机 HTTPS 端口。当前无需开启 |
| 17866 | 微软历史归档和导入服务 |
| 17867 | Windows UI Automation 采集控制端。要求来自 17862 的页面及本地操作请求头 |
| 17870 | `--risk-demo` 隔离演示，仅使用虚构数据 |

桥接启动时检查 17866、17867 是否可连接。已在监听时会跳过对应服务的启动，旧进程可能仍保留原有开关状态。端口占用时先确认所属程序和接入状态，避免重复启动。

`--check` 在 `target/preview-audit.sqlite3` 中验证历史文件导入和数据库完整性，打印统计后退出，不占用端口。`--preview` 在 17864 上使用同一份隔离库，不启动桌面桥接。两种方式都不会写入正式库。查看正式服务和最新数据请使用 `/health`。预览库也包含本机历史数据，请按正式库的保密要求保管。

## 重启、备份和回退

1. 首次迁移或回退前，先停止正在使用的桌面采集和历史同步。回到对应主服务终端按 Ctrl+C，等待退出。若有独立运行的归档、采集或预览服务，确认其状态并停止相关写入。
2. 在所有数据库连接关闭后备份整个 `data` 目录，包括仍存在的 `-wal`、`-shm` 伴随文件。同时保留旧 JSONL、`microsoft-history`、敏感词表、Codex 配置及备份。运行中只复制 SQLite 主文件可能丢失已提交的数据。
3. 启动目标版本，核对健康信息、记录数、桌面采集及正文授权状态。重启乾元后按需重新开启桌面采集。若不再由乾元接收 Codex 遥测，先在管理页断开接入并重启 Codex。
4. 临时退回旧 Node 版时，确认 17862 已释放，再使用下方旧入口。Rust 新增的调用、用量和 Codex 消息只写入 SQLite，旧版不会自动读到这些增量。请保留数据库，避免用旧 JSONL 覆盖。再次启动 Rust 会按上表重新读取旧日志。

## 历史参考 · 早期 Rust 演示

下列命令和预期结果仅适用于早期演示版本。当前构建脚本只构建 `qianyuan`，不会生成演示所需的两个程序。

项目根目录执行 PowerShell 命令
```powershell
Push-Location web
npm.cmd install
npm.cmd run build
Pop-Location
cargo test
cargo build
.\target\debug\server.exe
```
另开终端在项目根目录执行
```powershell
Get-Content demo.jsonl | .\target\debug\agent.exe
```
访问 http://127.0.0.1:17861 ，预期 4 次调用、3 次失败、1 条告警、120 个已知 Token。点击会话查看同一用户的调用。浏览器按时间判断同一会话 5 分钟内连续失败至少 3 次，成功重置。
输入为 UTF-8 JSONL，time 为 Unix 毫秒，ms 为耗时，model 和 tokens 可省略。使用匿名代号，额外字段被丢弃，允许字段中的秘密无法识别。按用户、会话和 id 去重，内容冲突返回 409。上传失败可重放原文件。
工作目录 events.jsonl 明文保存。仅本机测试，无身份认证，不可作为可信审计凭证。需将 Pilot 输出转换为示例格式，演示程序自身未接入真实客户端。

## 历史参考 · 旧 Node 主服务与桌面接入

以下为旧版操作说明，仅供回退时查阅。常规启动由 Rust 自动管理桥接，当前不接入 GitHub Copilot。

旧版在项目根目录以当前 Windows 用户启动 `node web/native.mjs`，访问 http://127.0.0.1:17862/#tools 。两个开关独立，接收服务启动时默认关闭。重启后需重新选择。关闭接入保留已有记录。

- GitHub Copilot 需要完全退出后从接入页启动。审计地址、随机请求头和专用证书只用于这次启动。HTTPS 仅监听本机 17865。退出审计会关闭监听、废止本次请求头并删除公开证书文件。已启动的客户端若要停止发送尝试，请退出后正常重开。审计会话最长 14 天。
- 在 GitHub Copilot 的 Settings → Model providers → Add provider 里选择兼容端点。本地页面可显示 Codex 当前的基础地址与模型名。密钥由用户直接在客户端配置，接口是否支持 Responses 取决于客户端与提供商。模型配置和审计授权分别管理。
- GitHub 的工具与用量存在 native-events.jsonl 和 native-usage.jsonl，来源标识为 github-copilot。会话编号经摘要处理。缺少会话信息时按追踪编号分组，先收到的记录可能单独显示。模型用量只累计 chat，避免重复算入根调用。
- Microsoft Copilot 的运行状态与对话同步分别授权。进程跟踪每 15 秒检查一次安装路径，将变化记入 copilot-runtime.jsonl。它不能提供对话、模型或 Token。

### Microsoft Copilot 桌面采集

在乾元「同步 Microsoft Copilot」里勾选是否保存正文，选择接入。桌面采集使用 Windows UI Automation 读取当前官方客户端的聊天消息。退出后停止读取并保留既有归档。服务重启后默认关闭。运行记录、对话采集和 CSV 导入各自独立。

首次使用通过本机 .NET Framework 4.x 编译 web/windows/CopilotReader.cs。读取使用专用客户端路径和聊天编辑器标识，跳过草稿。新版随主服务运行，使用本机 17866 和 17867。旧版在线升级期间临时使用 17868 和 17869，旧服务退出后临时进程随之关闭。查看状态可运行 node web/ms-copilot.mjs status。

打开「对话同步」后开启实时同步。桌面端每次读取结束后等待 650 毫秒再检查，连续两次内容稳定才保存。生成中的回复会等到完成。新会话首次打开时以当前历史为起点，过快切换或最小化窗口可能漏采。只保留当前授权期内最近 32 个会话的匹配信息。

新增消息先按本机规则隐藏敏感正文，再写入 microsoft-history/exports/pending。乾元立即解析 CSV、按消息编号去重并写入 microsoft-history/messages.json，Rust 定期同步到 SQLite。导入成功后用 Copilot-Live.csv 替换上一批快照。中断时未完成的文件会在下次采集时重试。完整归档可在「对话回看」里导出。未启用保存正文时，CSV 和归档均只保留元数据及规则标签。

桌面时间取本机观察时间。微软账户与桌面没有共同消息编号，只对角色、正文一致且时间相差 30 秒以内的唯一匹配去重。不同步的时钟、同一时段的重复短句、缺少正文或时间都可能影响匹配。微软未提供实际 Token 用量。

### Microsoft Copilot 对话导出

在「对话同步」选择「Microsoft 365 聊天」或「Copilot 应用」。脚本只在乾元专用 Edge 的微软账户隐私页按名称查找导出项，通过页面内的 Enter 激活。不会移动桌面鼠标或向其他程序发送按键。发现同名选项、删除操作或不匹配的来源时会停止。微软需要登录时由用户完成验证。

也可在项目根目录运行下列命令。单次导出和定时同步共用原有归档，请勿同时开启。

```powershell
node web/ms-copilot.mjs once --keep-text
node web/ms-copilot.mjs start --live --keep-text
node web/ms-copilot.mjs status
node web/ms-copilot.mjs now
node web/ms-copilot.mjs stop
```

once 只运行一轮，start 默认在每轮完成后等 60 秒，再导出 Microsoft 365 聊天。加 --apps 可选普通 Copilot 应用，加 --window 可用临时窗口。命令行省略 --keep-text 时仅保存元数据及规则标签。启用正文后，按上文规则脱敏，剩余文字以明文保存在本机 microsoft-history/messages.json。停止同步会保留已有归档。

加 --live 后，成功导入一轮账户历史后等待 15 秒。网络错误时自动退避重试，限流时遵守服务器的等待时间。登录过期请在乾元专用 Edge 中完成验证。下载的临时文件在读取后清理。账户历史的更新时间和范围取决于微软，只有提问的 CSV 无法还原回答。服务重启后需重新开启同步。
- 验证命令为 `node --test web/desktop-audit.test.mjs web/github-traces.test.mjs web/usage.test.mjs` 和 `node web/native.mjs --test`，均使用隔离样例。
