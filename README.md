# SiliconHQ for DeepSeek Harness

SiliconHQ（`dsh-sihq`）让你在同一个 DeepSeek Harness（DSH）聊天里把任务交给不同的 coding agent。例如，让 Claude Code 实现改动，让 DSH 运行测试，再让只读 Codex 对照结果审查代码。你可以在 Desktop 里配置，也可以让 coding agent 通过 `dsh sihq` 配置，再到 GUI 选择同一条工作流。

当前版本为 **SIHQ 0.18.0**，同一个包提供 GUI 和终端入口，对应 **DSH Desktop 0.2.2-rc.5**。只使用 GUI 时，在 Desktop 插件页添加构建好的 SIHQ 主包即可。[安装和开发](docs/使用手册.md#安装和开发)

## 第一次运行

1. 打开关联本地项目的 DSH 聊天，输入 `/sihq` 并回车，选择流程。
2. 核对工作目录、步骤和执行者，在「任务」中填写需求。要沿用刚才讨论的约定，展开「引用上下文」勾选相应消息，再点「开始执行」。
3. 在右侧「当前工作流」看进度、报告和待审批事项。要找以前的运行，在原聊天再次输入 `/sihq`，选择「本会话运行记录」。后台日志和取消操作在 DSH Jobs 中。

初始配置提供两条流程。

| 流程 | 适合什么任务 | 初始执行方式 |
| --- | --- | --- |
| SiliconHQ 开发流程（`siliconhq`） | 从需求开始，交付经过独立审查的改动 | 计划 → 开发 → 独立审查。需要修改时回到开发，修复上限可设为 0、1 或 2 次，默认 2 次。额度用尽且仍需修改时生成反馈并汇总。计划、开发与修复、审查、反馈角色默认用 `spawn`，可分别更换。 |
| 只审查当前 diff（`diff-review`） | 已经写好代码，想审查当前目录内已暂存和未暂存的受跟踪改动 | 冻结启动时的 Git diff，交给 `sihq-codex-readonly` 审查。需要 Git 工作树，以及已安装并登录的 Codex CLI。 |

## 配置自己的执行后端

打开 **插件 → 已安装插件 → dsh-sihq → SiliconHQ 工作流**。这里保存三类对象，GUI 和 CLI 读写同一个 Desktop profile。

| 要决定什么 | 在 GUI 哪里设置 | 示例 |
| --- | --- | --- |
| **后端**决定怎样启动程序，以及它可以使用哪些工具 | 管理后端 → 新建后端 | 用本机 Antigravity 的 ACP 接口拟稿，或以 `ultracode` 启动 Claude Code |
| **Agent 实例**给执行者命名，供多个步骤复用 | 管理 Agent 实例 → 新建 Agent 实例 → 基础后端 | 为 Antigravity 建一个名为「拟稿人」的实例 |
| **工作流**安排谁先做、交付什么、什么时候等人确认 | 新建工作流 → 在末尾添加步骤 → 执行者 | 「拟稿人」输出草案 → 用户签发 → Claude Code 执行 |

已有合适的基础后端时，直接建实例或在步骤里选它即可。要接入新程序或改变启动方式，在「管理后端」选以下类型。DSH 复用官方 ACP 和 Claude Code provider，这两种接入都可以用表单完成。

| 类型 | 表单怎么填 |
| --- | --- |
| **ACP 兼容程序** | 选本机可执行程序，按顺序逐项添加参数。例如 Antigravity 选 `agy.exe`，依次添加 `acp` 和 `--sandbox`。权限请求默认自动拒绝，可改为自动允许。 |
| **Claude Code** | 可沿用 SDK 自带的 CLI，也可指定原生 Claude 可执行文件。可配模型、思考模式、权限模式和预授权工具。例如多智能体执行可选 `ultracode`、`acceptEdits`，在预授权工具中添加 `Workflow`，并在步骤说明写明分工、等待结果和验收要求。 |

这两类自定义后端都可用于**开发**步骤。拟稿也可以用开发步骤，在执行说明中约定「只返回草案」。需要宿主强制只读的分析、计划或审查步骤，请选 `sihq-codex-readonly` 或支持只读预设的后端。自定义后端的模型和启动选项由后端定义，修改会作用于使用它的后续委派。要让两种 Claude 配置长期并存，可以各建一个后端。

固定环境变量（`env`）会随定义保存并读回。密钥可选「引用宿主变量」（`envFrom`），例如 `{"API_KEY":"MY_AGENT_KEY"}` 表示子进程的 `API_KEY` 取自 Desktop 进程可读取的 `MY_AGENT_KEY`。删除后端前，请先改派引用它的实例和流程步骤。

## 在 PowerShell 原窗口运行

打开已启用 SiliconHQ 的 DeepSeek Harness Desktop。在项目目录输入 `dsh sihq`，再输入 `/sihq run`。终端会列出 Desktop 当前保存的工作流。输入编号，核对步骤和执行者，再输入任务并回车。启动成功后会显示 DSH 返回的 Job ID。

| 在 `sihq>` 输入 | 效果 |
| --- | --- |
| `/sihq run` | 选择流程并提交。选择编号或填写任务时输入 `/cancel` 可返回。 |
| `/sihq continue <运行 ID>` | 追加一轮。按步骤或角色选执行者，选择要交给本轮的上轮报告，再输入追加需求。直接回车可沿用上轮指派。内置流程还可让各角色继承自己的上轮报告。 |
| `/sihq status` | 核对本会话尚未确认的提交，再显示最近 25 条运行的流程 ID、状态、阶段和任务。 |
| `/sihq session <会话ID>` | 切换到当前项目已有的 DSH 聊天，在该聊天中查询或提交。 |
| `/exit` | 返回 PowerShell。Desktop 继续管理后台 Job。 |

若回车后连接中断，再输入 `/sihq run` 会让你选择“核对原任务”或“明确新建另一项任务”。直接回车核对原请求。退出终端后，可在同一会话的运行记录中查找已受理的任务。

终端默认在当前项目创建名为「SiliconHQ 终端」的聊天，再次进入同一项目会复用它。在 Desktop 打开这个聊天即可查看报告、处理审批或取消 Job。两端共用工作流、Agent 实例、启动预检和 Git diff 快照。终端可用 `/sihq status --offset 25` 翻页，或用 `/sihq status <运行 ID>` 查看详情。手动选取聊天引用或附加项目文档可在 GUI 操作。

首次从源码安装 GUI 和 CLI 时，先打开一次 DSH Desktop 完成 profile 初始化，再正常退出 Desktop，在本仓库根目录运行以下 PowerShell 命令。安装完成后重新打开 Desktop。请使用 Node.js 22.19.0 或更高版本。安装包生成在仓库的上一级目录。用同一个包注册两个 profile，`desktop` 提供工作流和配对，`sihq` 提供终端入口。两个 profile 应使用同一个 DSH home。

```powershell
npm ci
npm pack --pack-destination ..
$plugin = (Resolve-Path ../dsh-sihq-0.18.0.tgz).Path
dsh plugin --profile desktop add "file:$plugin"
dsh plugin --profile sihq add "file:$plugin"
```

如果以前装过 `dsh-sihq-terminal`，正常退出 Desktop，在装过旧连接插件的 profile 分别运行 `dsh plugin --profile desktop remove dsh-sihq-terminal` 和 `dsh plugin --profile sihq remove dsh-sihq-terminal`，再按上面的命令安装并打开 Desktop。保留原有 `dsh-sihq` 主插件及其配置。

## 让 coding agent 从命令行配置 Desktop

保持 Desktop 运行，把下面这段配置要求交给 Codex 或 Claude Code。

> 用 `dsh sihq` 给当前 Desktop 配置一条「三省六部」工作流。让 Antigravity 问需并拟稿，用户用审批卡答疑，让只读 Codex 审查并能退回改稿。用户签发后，让尚书省用 DSH 原生 spawn 派发子任务，让成员在根聊天共享任务板认领，收齐结果再交卷。先查询可用后端和命名实例，缺少时再创建。若已有同名流程，按原 ID 更新。先校验，再提交并读回，告诉我在 GUI 里选哪条流程。

也可以直接下载[三省六部示例](examples/sansheng-liubu.sihq.json)，在 SiliconHQ 设置点「导入工作流」，按预览映射中书省到本机 Antigravity ACP 或 `spawn`，门下省到只读 Codex，尚书省使用 `spawn`。在项目根聊天打开团队协作，在 DSH 子智能体设置将 `maxDepth` 设为至少 2。若要六部同时派发，给尚书省与六部预留七个活跃名额。签发后展开根聊天的「子智能体」即可看见成员和共享任务。

配置命令在普通 PowerShell 中运行。已进入 `sihq>` 时，输入 `/exit` 即可返回。成功时标准输出为 JSON，命令错误时从标准错误读取 `error` 和 `message`。`dsh sihq help` 可查看完整命令表。

| 目的 | 命令 |
| --- | --- |
| 读取当前配置和修订号 | `dsh sihq config show` 返回 `revision`、自定义后端、实例、工作流和默认选择 |
| 查后端是否已注册、适用哪些步骤 | `dsh sihq providers` 包含 DSH 内置、其他插件及 SIHQ 自定义的后端。查看 `registered`、`read`、`develop` |
| 查自己保存的后端定义 | `dsh sihq backend list`、`dsh sihq backend get <ID>` |
| 查后端提供的模型和思考强度 | `dsh sihq models <后端> [模型供应商 [模型]]` |
| 查实例和工作流 | `dsh sihq agent list`、`dsh sihq agent get <ID>`、`dsh sihq workflow list`、`dsh sihq workflow get <ID>` |
| 查变更文件、内置流程字段更新、自定义流程及实例的字段和类型 | `dsh sihq config schema` |
| 检查实例能否使用 | `dsh sihq agent check <ID>` 检查注册和路由。加 `--live` 会实际调用模型，可能消耗额度，结果包含总状态 `pass`、`fail` 或 `unconfirmed`。脚本加 `--require-pass` 可在未通过时取得退出码 1，JSON 仍写入标准输出 |
| 校验变更、查看将写入的设置 | `dsh sihq config validate changes.json` |
| 将全部变更一次提交至 Desktop | `dsh sihq config apply changes.json`。文件名也可写作 `-` 从标准输入读取 UTF-8 JSON。 |

### 一次创建后端、实例和工作流

下面的 PowerShell 示例创建「签发后执行」。流程先展示人工确认卡，通过后才轮到 Claude Code。自定义后端通过 `sihq-backend:<后端ID>` 引用，命名实例通过 `sihq-agent:<实例ID>` 引用。请在已安装 SIHQ 的 Desktop 运行时执行，并确保本机 Claude Code 可用。

```powershell
$change = @{
  revision = (dsh sihq config show | ConvertFrom-Json).revision
  changes = @(
    @{ kind = 'backend'; op = 'create'; id = 'claude-team'; value = @{
      name = 'Claude 多智能体'; type = 'claude-code'; model = 'opus'
      effort = 'ultracode'; permissionMode = 'acceptEdits'; allowedTools = @('Workflow')
    }}
    @{ kind = 'agent'; op = 'create'; id = 'implementer'; value = @{
      name = '执行人'; backend = 'sihq-backend:claude-team'
    }}
    @{ kind = 'workflow'; op = 'create'; id = 'approve-then-execute'; value = @{
      name = '签发后执行'
      steps = @(
        @{ id = 'approve'; name = '用户签发'; kind = 'approval'; backend = 'human'
           instructions = '核对任务范围，确认后授权执行。' }
        @{ id = 'execute'; name = 'Claude 执行'; kind = 'develop'; backend = 'sihq-agent:implementer'
           instructions = '用 Workflow 分派实施和独立复核，等待结果，报告改动及验证证据。' }
      )
    }}
  )
}
$file = 'sihq-example.json'
$change | ConvertTo-Json -Depth 12 | Set-Content -Encoding utf8 $file
dsh sihq config validate $file
if ($LASTEXITCODE -eq 0) {
  dsh sihq config apply $file
  if ($LASTEXITCODE -eq 0) { dsh sihq workflow get approve-then-execute }
}
```

提交成功后，在 **Desktop 的项目聊天**输入 `/sihq`，选择「签发后执行」，或直接输入 `/sihq run "签发后执行" "你的任务"`。示例使用 `create`，适合首次创建。之后修改时先用对应的 `get` 读取定义，保留 ID 并选择 `update`。

| `op` | 用法 |
| --- | --- |
| `create` / `update` | 对 `backend`、`agent`、`workflow` 给出 `value`。自定义对象更新时整条提交，省略的可选字段恢复默认。内置 `siliconhq` 支持按字段更新角色、审查策略和修复额度。 |
| `copy` | 复制工作流；另给 `to`（新 ID）和 `name`。复制内置流程会创建可编辑的开发与审查模板。 |
| `default` | 将该工作流设为默认。 |
| `delete` | 删除后端前，先更新引用它的实例或步骤，可在同一批次处理。删除有引用的实例时，用 `replacement` 给出兼容的实例 ID。删除默认自定义流程时可指定替代流程，缺省回到 `siliconhq`。 |

GUI 保存、草稿试用、导入预览与 CLI 的 `config validate/apply` 共用配置校验。命名 Agent 的供应商、模型和思考强度在实例上配置。步骤若留有旧覆盖，可以在 GUI 点击「清除原有模型覆盖」。DSH 管理的显式模型路由交给当前 profile 解析。普通后端离线时可以保存草稿，保存结果会列出警告；产品账户能否调用模型仍需实际委派确认。

工作流、实例和后端的 `list` 命令均会返回损坏行的位置。GUI 可以修复这些行，CLI 可以在同一 revision 的变更文件中提交 `{"kind":"workflow","op":"repair","index":0,"value":{...}}`，其中 `kind` 也可为 `agent` 或 `backend`。索引从 0 开始，始终指这次读取的原始位置。同批删除前面的行不会改变后续目标，已处理的行需要重新读取。省略 `value` 会删除指定损坏行。修复时同样检查名称、引用和执行权限。

Desktop 拒绝请求（HTTP 401 或 403）时，请按提示重新连接或核对地址。配置提交遇到断线时，两端会读回本次涉及的对象。CLI 返回 `status: "matched"` 表示当前值符合请求；若有差异或无法读回，请先执行 `dsh sihq config show` 核对。工作流启动回执不确定时，终端用 `/sihq status` 核对原提交，GUI 可查看本会话运行记录。

从启动预览到实际派发，SIHQ 会核对所用自定义后端的执行定义。修改后端的命令、模型、权限等设置后，请重新预览；运行中失败的步骤可改派并确认当前命名实例。较早版本的运行在首次重新派发自定义后端前也需要确认。续轮预览会列出需要确认的后端，确认只对新一轮生效。账户的模型可用性需要实际调用才能确定时，预检会按步骤提示。

正常后端编辑支持合并其他窗口的独立修改，同一字段冲突时可选择保留的值。

任一操作校验失败，整批不写入。遇到 `settings/conflict` 时重新读取最新定义，将差异合并后再校验并提交。配置校验与执行预检分开：模型的实际账户权限、项目目录和 Git diff 等条件在试运行时核实。保存后在 Desktop 的 SiliconHQ 设置查验实例，在项目聊天输入 `/sihq` 即可试跑。

## 如何创建和调用自己的流程

打开 **插件 → 已安装插件 → dsh-sihq → SiliconHQ 工作流**。点「新建工作流」，选择空白流程或开发与审查预设。也可以复制已有的自定义流程，改名后编辑。保存后，新流程会出现在项目聊天的 `/sihq` 列表中。

| 你想做什么 | 在聊天中输入 |
| --- | --- |
| 运行当前设为默认的流程 | `/sihq workflow "修复配置加载并补测试"` |
| 通过名称运行已保存的流程（同时匹配其他流程的 ID 时，请在菜单选择或用 `/sihq workflow --template <ID> "任务"`） | `/sihq run "只审查当前 diff" "检查错误处理"` |
| 用稳定 ID 调用，流程改名后仍可用 | `/sihq workflow --template "diff-review" "检查错误处理"` |
| 查流程 ID、查当前 profile 的后端 | `/sihq workflow templates`、`/sihq providers` |

要取得**自己新建流程的指令**，在该流程的「更多操作 → 查看调用指令」点「复制调用指令」，把示例里的「你的任务」替换成实际需求即可。「设为默认」决定第一条命令运行哪个流程。自定义流程支持编辑、试用草稿、复制和删除。后端离线时仍可保存草稿所做的修改，启动预检会指出需要处理的步骤。内置开发流程可以编辑角色，也可以从开发预设新建一条流程来改步骤。

## 一条流程能表达什么

| 能力 | 如何使用 |
| --- | --- |
| 六种步骤 | **只读分析、计划、开发、独立审查**由所选 Agent 执行。**人工确认**由人批准、拒绝或退回。**运行验证命令**由当前会话的 DSH shell 执行，填写可执行文件、逐项参数和超时。 |
| 步骤顺序、并行和分支 | 可以插入、移动、删除步骤，指定输入来自哪些上游报告。相邻且互不依赖的只读步骤可并行，开发步骤串行。后续步骤可按开发、审查或验证报告里的某一结果执行。 |
| 审查和返工 | 默认严格验收。也可选「按阻塞级别验收」，有证据的 P0/P1 缺陷或失败的验收项要求修改，仅有 P2/P3 建议时可通过并保留建议。缺少必要验证证据时可判为受阻。审查或验证可退回指定开发步骤，受修复预算约束。 |
| 上下文和执行说明 | 启动或续轮时可选聊天片段、已有步骤报告、项目 Markdown 和 Git diff。项目文档可按文件名查找。有 `RULES.md` 且宿主已安装 Hypo-Workflow 的 `hw` 时，还可按需求关键词查找。可单独让审查步骤在执行时读取最新 diff。编辑器的「查看 Agent 输入与输出要求」展示步骤说明怎样与任务、上游报告、输出格式组合；运行后可以核对实际派发的内容。 |
| 跨 profile 复用 | `*.sihq.json` 包含流程及其引用的命名实例。自定义后端的启动定义保存在原 profile，迁移时先在目标 profile 建好对应后端，或在导入时映射到已有后端。程序路径、环境变量和凭证按目标机器配置。 |

例如，在 Node.js 项目中，可以建一条「开发 → 运行验证命令 → 独立审查」流程。验证程序填 `node`，添加一个参数 `--test`。在审查步骤把验证步骤勾为「输入报告」，并启用「执行本步骤时读取最新 Git diff」。这样审查员能同时看到测试输出和开发刚写下的改动。需要测试失败后自动返工时，在验证步骤选定退回的开发步骤并设置次数。[自定义工作流](docs/使用手册.md#自定义工作流)

## 每一步能用哪些 Agent

在「管理 Agent 实例」中，**已注册的基础后端**列出当前 DSH 可调用的执行者。**我的命名实例**列出你为这些后端保存的配置，首次使用时可以为空。支持实例级覆盖的后端可以分别建立「快速开发」和「深入开发」实例，再在步骤的「执行者」下拉框中选择。实例可增删改查，删除被引用的实例时可统一替换引用。

| 后端 | 适用步骤与配置 |
| --- | --- |
| DSH `spawn` | 可承担全部 Agent 步骤。支持 DSH 模型供应商、模型和思考强度。开发实例可选宿主 Agent 预设，只读步骤使用 `sihq-readonly` 预设。 |
| DSH `fork` | 可用于开发与修复，继承父会话已完成的历史和父预设，可配置模型和思考强度。 |
| 官方 Codex（`codex`）、Claude Code（`claude-code`） | 启用对应的 DSH provider 后可用于开发与修复。可以用命名实例覆盖该次委派的模型和思考强度，登录状态和写入权限沿用基础 provider。 |
| `sihq-codex-readonly` | 用本机 Codex CLI 的只读沙箱执行分析、计划或审查，可选择模型和思考强度。 |
| SIHQ 自定义后端（`sihq-backend:<ID>`） | 用于开发步骤，模型和启动选项在「管理后端」配置，Agent 实例引用该定义。 |
| 其他已注册 provider（含 ACP） | 可用步骤、预设和模型选项取决于该后端声明的能力。使用社区 Product Subagents 0.4.1 时，若聊天已切换工作目录，插件会在派发开发步骤前提示你到目标目录新建聊天。 |

每次启动会保存步骤、执行者和显式模型设置。编辑实例后，新启动的流程采用新配置，恢复本轮沿用本轮指派。「继续下一轮」时可为各个 Agent 步骤或内置角色另选兼容的后端或命名实例，所选配置只写入这次运行的新轮次。模型或强度留空时沿用相应后端的默认值。实例的「检查配置」核对注册和路由。「实际委派测试」会发起一次模型调用。运行详情分别展示指派给谁，以及宿主或产品实际回报的模型。[Agent 实例与权限](docs/使用手册.md#agent-实例)

## 中断以后怎么继续

从旧版本升级后，若打开某条历史聊天时报 `unknown event type "sihq/launch"`，可以用 `dsh sihq repair-receipts <会话ID>` 检查该聊天。修复步骤及备份位置见[旧版会话恢复](docs/使用手册.md#旧版聊天恢复)。

| 当前情况 | 操作与结果 |
| --- | --- |
| 启动预检失败、预览过期，或目录与后端配置已变 | 在原弹窗点「重新检查」。保留任务文字，重新载入目录和执行者，再核对本轮引用。 |
| 运行中断，想从已有进度接着做 | 在原聊天点「恢复运行」或输入 `/sihq workflow resume <流程 ID>`。插件优先复用已保存的结果。 |
| 某次尝试失败，想重新执行或换人 | 先核对工作树，再点「重试」或「改派失败步骤」。改派会列出兼容实例和其他实例不可选的原因。原尝试的输入、错误和报告保留供查看。 |
| 本轮结束，想追加需求 | 点「继续下一轮」。按需换执行者、模型或思考强度（选相应 Agent 实例），再选择要交接的报告和其他资料。可在历史轮次查看旧指派。内置流程还可勾选让各角色继承自己的上轮报告。 |

验证报告保留退出码、标准输出和标准错误。程序实际以非零码退出，才会触发为验证失败配置的返工。若出现 `SANDBOX_PREPARATION_FAILED`，详情会说明宿主沙箱准备失败、验证命令未启动。取消后台验证后，如果宿主尚未确认命令退出，插件会阻止重叠工作区的新写入，重启后仍会核对停止记录。纯只读流程可在同一工作区并行，含开发或验证命令的流程需要独占工作区。部分历史数据库暂时被占用时，仍可浏览其余可读记录。[运行命令与恢复](docs/使用手册.md#命令)

## 原 SiliconHQ 的兼容入口

`/sihq run "任务"`（只有一个任务参数）调用原 SiliconHQ 的单任务 CLI。原有的计划、实现、审查、按 ID 恢复，以及有预算的 GPU kernel 优化也保留 CLI 入口，使用 SiliconHQ 自身的 Codex 配置。持久交互聊天和持续跟踪日志在终端使用。GPU 实验需要相应的 Linux/CUDA 环境。[兼容入口](docs/使用手册.md#兼容入口) · [上游 CLI 手册](UPSTREAM.md)

[完整使用手册](docs/使用手册.md) · [DSH 接口与社区后端兼容性](docs/DSH集成.md)
