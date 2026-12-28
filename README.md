# 企业 Web 工作区 · 基于 DeepSeek Harness

本仓库包含企业扩展和部署配置。官方核心及 Web 前端在 Git 子模块 [upstream/deepseek-harness](./upstream/deepseek-harness/README.zh.md)，固定为 [dsh-v0.3.0-rc.4 · 22a53e1](https://github.com/deepseek-ai/deepseek-harness/tree/22a53e17f6b4c38096bfa655da76c46f2f9887b3)。GitHub 目录旁的提交号指向该版本。下载父仓库 ZIP 不会包含子模块文件。

## 本机试用

**六阶段本机试点已通过最终验收。** [第六阶段最终验收与交付](./第六阶段最终验收与交付.md)列出了双账号、版本、原单核验和恢复结果。登录后点“记忆”管理本人规则，点“生图”查看任务、预览或下载成品。A 文生图和 B 参考图换背景均用 Grsai GPT Image 2.6 各完成一次。两笔原单和成品已完成恢复复查，见[第四阶段生图验收](./第四阶段本机运行与验收.md)和[第五阶段联调与恢复演练](./第五阶段本机运行与恢复演练.md)。

本机使用免密备份。先停止真实生图提交，确认没有在途任务，再运行 `node scripts/pilot-backup.ts --pause-and-backup`。备份期间会短暂停写，完成后重启原服务。使用 `node scripts/pilot-restore-drill.ts --isolated 恢复点编号` 在独立 Docker 副本还原和演练。脚本不会覆盖在用库，账号配置和服务商密钥单独保管。

本机两个测试账号已启用[真实 DeepSeek 文字对话](./DeepSeek真实对话与双账号验收.md)，登录后可在顶栏确认 `DeepSeek · deepseek-flash`。普通对话和[记忆复核](./第三阶段本机运行与验收.md)分别开关、分别计量。新安装默认关闭外发。请只用合成数据试用。

**Agent 4.3 多智能体协作**　试试“甲13盒，乙7盒，甲13盒，丙23盒，按数量降序，查重并生成表格”。复杂清单自动分工，点“查看执行记录”可看进度。输入“多智能体协作：为青松书社策划一场读书分享会”可让方案和风险角色并行工作，再得到一份综合答复。各角色独立计量。详见[协作使用与双账号验收](./Agent四期协作验收.md)。

**Agent 4.1 与 4.2**　在同一会话中筛选后追加商品会沿用条件。清单去重遇到一组同名异量时，可在澄清后直接说“保留第一条”。断网后可在原消息重新查询。识图、换底和生图按当前请求分配工具。详见[第四期本机验收](./Agent四期本机验收.md)。

**多轮任务**　在同一会话逐条发送“甲17盒，乙29盒”“再加丙8盒”“乙改成27盒”“按我的习惯整理”“再给我生成一个表格”。Agent 会核对合计 52 盒，支持按需查询偏好、比较、查重、排序和筛选。执行记录可折叠，断流恢复时可以在原消息停止任务。详见[第三期本机验收](./Agent三期本机验收.md)。

**个人偏好与任务恢复**　普通文字任务中，DeepSeek 可自行查询本人当前生效的相关偏好，按列表序号核对详情，再继续作答。说“这次不用记忆”即可跳过。中断后从原消息核实尚未发出的步骤，已经发出且结果不明的请求不会自动重发。相邻订单追问可在 30 分钟内沿用已核实的清单，明确说“只看本条消息”会跳过前文。工作区重启后的恢复答复保存在原消息下。详见[第二期本机验收](./Agent二期本机验收.md)和[第一期本机验收](./Agent一期本机验收.md)。

**Agent 管理**　在部署机器用独立账号 `admin` 登录[统一入口](http://127.0.0.1:18681/portal)，可查看七日脱敏统计并配置工具、记忆、执行预算和断点恢复期限。恢复期限默认 24 小时。管理账号不进入员工工作区。新安装默认停用管理账号，参见[启用与轮换](./Agent管理与恢复设置.md)。

**对话查图**　当前数据库 v16，延续 [v10 的逐步计量](./db/README.md#对话模型逐步计量)。更新网关和工作区后，可在原会话问“我刚才那张图为什么还没出来？”。DeepSeek 能查询本人当前会话最近两条生图记录，根据列表决定是否继续查详情。查询工具只读，不能提交或重试生图。新版工作区的可恢复任务默认最多请求模型 8 次，按次计量。[查看工具范围和验证结果](./DeepSeek真实对话与双账号验收.md#图片查询工具)

查图过程中，聊天消息逐步显示列表条数、实际核对的记录和工具调用总次数。只查过列表就只显示一次。结果未知时请核对原任务，避免重复生成。工具调用次数和模型请求次数分别统计。

可问“最近两张里较早那张的进度如何？”或“最近两张只列状态，有失败的再查原因”。模型先调用列表，网关只开放符合条件的详情序号。拿到指定详情就按原记录答复，无需再请求模型复述。结果未知不算失败。

核实一张图片后，可以紧接着问“它现在好了吗？”或“那另一张呢？”。网关会重新核对当前列表。原任务已不在最近两条中时，请到“生图”面板查看。

**两个员工账号共用 `http://127.0.0.1:18681/portal`。** 在登录页输入 `pilot-a` 或 `pilot-b` 和对应密码。双击[打开工作区.command](./打开工作区.command)只打开这一页。[查看测试账号.command](./查看测试账号.command)可在本机终端显示凭据，输入 A 或 B 后回车即可复制密码。

同一浏览器内点击“退出”后可换账号。要同时登录，使用两个独立的浏览器配置。退出后原会话和长连接失效。系统按账号分开保存草稿及最近会话。以前的生图回执若指向已下线的地址，可在“生图”面板查看对应成品。

只有统一入口对外发布端口。员工登录时由对应工作区校验密码和 PostgreSQL 员工绑定，验证通过后入口为会话登记路由。后续请求和 WebSocket 经各自的 Unix 套接字转发。每个工作区复查会话、授权版本和数据归属，各自挂载私有数据卷。

首次安装默认生成独立的随机密码。仅在本机试点中，可向 `node scripts/enterprise.ts set-test-password` 的标准输入提供一个共同测试密码，再用 `docker compose up -d --no-build --force-recreate --no-deps --wait entry-a entry-b portal` 重新加载。账号工具需要的受保护文件和根密钥只保留在本机，工作区各自挂载独立的带盐哈希。

## 局域网访问

默认只发布本机回环地址。内网试点可在同一台 Mac 上为 `portal` 增加一个指定的私有 IPv4 地址。以 `10.0.0.42` 为例，换成 Mac 当前的局域网 IP 后运行以下命令。

```sh
node scripts/enterprise.ts enable-lan 10.0.0.42
docker compose up -d --no-build --no-deps --force-recreate --wait portal
docker compose ps
```

内网设备访问 `http://10.0.0.42:18681/portal`，使用同一组账号登录。本机和内网地址分别校验来源，切换地址时需要重新登录。“生图”里的历史任务可以直接查看。对话中的图片和版本均通过当前登录入口读取。

当前为测试用 HTTP，账号密码和业务数据按明文传输。仅在可信测试网内使用。`portal` 单独监听配置的 IP 和本机回环。工作区、数据库和后台作业使用内部连接。启用或更新地址会重建入口，已有会话需要重新登录。

设置命令在本地 `.env` 写入 `PILOT_LAN_IP` 和 Compose 文件列表，由 [内网配置](./compose.lan.yaml)增加监听。IP 变化时用新地址重新执行上述命令。回到仅本机模式时，将本项目生成的 `.env` 移出仓库目录，再用默认 [Compose 配置](./compose.yaml)重建 `portal`。测试账号工具会列出当前配置的地址。

## 本机真实生图

A 和 B 共用工作区入口。DeepSeek 通过原生工具调用选择操作，独立的[生图 Agent](./apps/gateway/image-agent.ts)复核本人原话和选图权限。生成和改图使用 Grsai GPT Image 2.6，**明确要求出图就直接计费**，每次一张。新任务在对话中显示进度，完成后原位显示成品。回执不明时到“生图”面板核对原任务，避免重复发送。

| 在对话中输入 | 工作区行为 |
| --- | --- |
| 画一张蓝色帆船的水彩插画，浅米色背景 | `generate_image` 创建新作品，按本轮要求和适用偏好构造请求 |
| 识别上一张图的主体和颜色 | `analyze_image` 读取本人原图并用 DeepSeek 回答，独立计量，不向 Grsai 发单 |
| 把上一张图的背景改成淡粉色，保留帆船的颜色和构图 | `edit_image` 使用原图和修改要求创建新版本，保留旧版 |
| 把第一版改成夜景 | 从本会话最近作品的第一版另开分支。第几张按会话内成品顺序计算 |
| 上一张图完成了吗 | 只查任务状态，不会生成、重试或读取图片内容 |

在输入框用“＋ 参考图”、粘贴或拖入选择最多三张图片。支持 PNG、JPEG 和 WebP，每张源文件最多 16 MiB，浏览器转为长边不超过 2048 像素、体积不超过 2 MiB 的 PNG。默认首张是主图。也可以说“以图二为主，参考图一配色”，系统会同时调整主图、引用顺序和自动画幅。指定未选的图号或两个主图时会提示重新选择。选择[预设宽高比](./packages/contracts/image-options.ts)，或直接说“结合图一和图二画一张 4:3 插画”。每次只生成一张成品。未指定时新图默认方形，续改继承主图任务比例，上传图尽量匹配原始画幅。

点击聊天成品打开“对比版本”，可并排看两版。“继续编辑”只把选中版放进输入框。紧接成品说“只换成浅蓝背景”即可续改。多图指代不明确时，请直接选图。跨会话可以选本人素材或使用复制的参考编号。切换会话清除当前选图。

只改纯色背景时，选中一张简单纯色底图或透明底图，说“只把背景换成淡粉色，其他保持不变”。DeepSeek 判断编辑意图后，网关对支持的颜色或六位色号在本机换底，保留素材原尺寸并另存。无法可靠分离时停止，不自动转交 Grsai。含其他设计要求的创作、复杂场景和未识别为单色换底的改图仍可能走付费生成。可在回执查看执行方式。

识图和常规改图会把去除元数据的图片副本交给 DeepSeek，最长边 1024 像素。明确要求原样、不扩写时跳过视觉补充。使用服务商的改图会将原图和修改要求交给 Grsai。视觉结果不写入长期记忆。普通对话不转发附件。模型不能提供账号、路径或任意素材编号。生图与查单工具分开授权，任务列表和视觉回答均不能触发新订单。

[双账号真实验收记录](./DeepSeek真实对话与双账号验收.md#2026-12-28-纯色换底与图二主图验收)包含原尺寸换底、双图海报、逐单用量和跨账号核验结果。

成品先在聊天里显示。本地换底由网关根据原图复算。服务商成品由 DeepSeek 核对，遇到明确给出的标题和文案还会从图片回读文字，与原文逐项比较。质检只作提示，不自动重绘，图片不会作为长期记忆保存。请仅选用允许两家服务商处理的图片。打开“生图”查看本人今天、本月或累计用量。已知积分、人民币金额和缺失笔数分开统计。

先备份并按[数据库 v12 说明](./db/README.md#本地纯色换背景)升级，再更新网关与工作区并启用 DeepSeek 对话。独立离线演练使用 `sh scripts/test-image-runtime.sh`，可分别加 `--image-local`、`--image-agent`、`--image-versions`、`--image-quality` 或 `--image-quality-timeout`。

原来的两笔验收单各消耗 600 积分，保留原单与成品。自助生图按账号逐笔登记任务和服务商回执，本机对 A、B 均不设置每日、每月次数或金额上限。每条指令生成一张。Grsai 回执按积分记账，未提供的人民币实付金额留空，需以账单核对。

运维时先核对[数据库迁移和员工额度](./db/README.md)，再核对本机私有配置 `.local/enterprise/grsai.env`。启用自助生图需要有效密钥、`GRSAI_MODEL=gpt-image-2.6`、`GRSAI_SELF_SERVICE_ENABLED=true` 和 `GRSAI_SUBMIT_ENABLED=true`。仅升级不会自动放开员工额度。停发时将 `GRSAI_SUBMIT_ENABLED` 设为 `false`，核对两端面板均为模拟模式后再做停发演练。恢复前检查旧单和人员授权，勿重复执行历史付费验收脚本。

新任务可通过 `GRSAI_NODE` 选择国内节点 `grsai.dakka.com.cn` 或全球节点 `grsaiapi.com`，未配置时使用全球节点。查单和补归档使用原尝试登记的节点。握手前断开时显示未提交，握手后回执缺失时只核对原单。已拿到唯一原单且归档连续中断时，创建后 90 分钟内最多再恢复三次，每次只查单、下载和保存。

## 获取完整源码

全新克隆时执行以下命令。

```sh
git clone --recurse-submodules https://github.com/1138943712/deepseek-herness.git
cd deepseek-herness
```

已有仓库在根目录执行以下命令。先检查有无本人的未提交改动，保留它们。

```sh
git submodule update --init --recursive
git submodule status
git -C upstream/deepseek-harness rev-parse HEAD
```

| 想看的部分 | 本地路径 |
| --- | --- |
| Web 前端与对话组件 | `upstream/deepseek-harness/apps/web`、`upstream/deepseek-harness/packages/client` |
| 命令行、宿主和工具 | `upstream/deepseek-harness/apps/cli`、`upstream/deepseek-harness/packages` |
| 企业插件 | [本人输入与附件检查](./plugins/harness/phase-one.ts) |
| 普通对话 | [工作区路由](./apps/pilot/model.ts)、[对话授权与上下文](./apps/gateway/chat-service.ts)、[DeepSeek 适配器](./apps/gateway/deepseek-chat.ts)、[只读查询工具](./apps/gateway/chat-tools.ts) |
| 个人与生图记忆 | [会话插件](./plugins/harness/memory.ts)、[提取与召回](./packages/contracts/memory-rules.ts)、[版本与依据](./apps/gateway/memory-store.ts)、[整理队列](./apps/gateway/memory-review.ts) |
| 生图与归档 | [视觉理解](./apps/gateway/deepseek-vision.ts)、[版本查询](./apps/gateway/image-versions.ts)、[请求构造器](./apps/gateway/image-builder.ts)、[Grsai 适配器](./apps/gateway/grsai.ts)、[异步执行](./apps/gateway/image-runner.ts)、[私有归档](./apps/gateway/image-archive.ts) |
| 登录、素材和作业 | [统一入口](./apps/gateway/entry.ts)、[工作区服务](./apps/gateway/main.ts)、[文件授权](./apps/gateway/assets.ts)、[受限作业](./apps/worker/main.ts)、[数据库说明](./db/README.md) |
| 部署和验收 | [实施计划](./DeepSeek-Harness-企业版本地部署计划.md)、[第一阶段记录](./第一阶段本机运行与验收.md) |

上游目录独立保留 [MIT 许可](./upstream/deepseek-harness/LICENSE)、[第三方声明](./upstream/deepseek-harness/THIRD_PARTY_NOTICES.md)、原始锁文件和补丁。企业改动优先在父仓库的插件及服务中维护。需要修改核心时，在父仓库保存可复现的补丁或引用可访问的修改版提交，不能只在本机子模块留下未提交改动。升级时同步核对提交号、构建和浏览器回归。

## 在 Docker 里编译与运行

准备 Git、Node.js 24.22.3 和 Docker Desktop，启动 Docker 后在父仓库根目录执行 `npm run pilot:up`。构建脚本检查子模块与 Dockerfile 的提交号一致，上游目录必须干净。安装和生成文件留在容器里。父仓库不再安装 npm 发布版的 Harness。

构建阶段使用固定摘要的 Node.js 24.22.3、pnpm 11.28.5 和上游锁文件。依赖安装完成后断网串行编译原生模块、宿主、客户端和 Web，运行容器从 `/opt/dsh/apps/cli/lib/bin.js` 加载同一份源码生成的前端。首次运行需联网获取镜像和依赖，建议 Docker 分配至少 8 GiB 内存。后续源文件和锁文件不变时可复用 Docker 缓存。

运行 `npm run source:verify` 核对两套实例中实际运行的 CLI、前端解析路径和官方构建摘要。运行 `docker compose stop` 会保留现有数据卷。第一阶段文档中的镜像 ID、npm 审计结果仅适用于当时的预编译包版本。

开发前参阅 [AGENTS.md](./AGENTS.md)、[八份规范](./规范索引.md) 和[修改记录](./CHANGELOG.md)。
