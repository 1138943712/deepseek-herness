# 企业 Web 工作区 · 基于 DeepSeek Harness

本仓库包含企业扩展和部署配置。官方核心及 Web 前端在 Git 子模块 [upstream/deepseek-harness](./upstream/deepseek-harness/README.zh.md)，固定为 [dsh-v0.3.0-rc.4 · 22a53e1](https://github.com/deepseek-ai/deepseek-harness/tree/22a53e17f6b4c38096bfa655da76c46f2f9887b3)。GitHub 目录旁的提交号指向该版本。下载父仓库 ZIP 不会包含子模块文件。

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
| 部署和验收 | [实施计划](./DeepSeek-Harness-企业版本地部署计划.md)、[第一阶段记录](./第一阶段本机运行与验收.md) |

上游目录独立保留 [MIT 许可](./upstream/deepseek-harness/LICENSE)、[第三方声明](./upstream/deepseek-harness/THIRD_PARTY_NOTICES.md)、原始锁文件和补丁。企业改动优先在父仓库的插件及服务中维护。需要修改核心时，在父仓库保存可复现的补丁或引用可访问的修改版提交，不能只在本机子模块留下未提交改动。升级时同步核对提交号、构建和浏览器回归。

开发前参阅 [AGENTS.md](./AGENTS.md)、[八份规范](./规范索引.md) 和[修改记录](./CHANGELOG.md)。
