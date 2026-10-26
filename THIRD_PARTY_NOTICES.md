# 第三方代码与素材声明

图绘 TUHUI 尚未指定覆盖自身全部代码的统一开源许可证。本文件整理原声明，不重新授权第三方内容，不替项目作者选择 MIT 等许可证。

| 内容 | 原有许可材料 | 说明 |
| --- | --- | --- |
| Infinite Canvas 衍生实现 | [资源声明](frontend/public/THIRD_PARTY_NOTICES.txt)、[模块声明](frontend/src/infinite-canvas/INFINITE_CANVAS_NOTICE.txt) | 保留来源、MIT 及版权；当前主路由未启用独立画布 |
| 大肥鱼参考代码 | [upstream-MIT.txt](frontend/public/dafeiyu/licenses/upstream-MIT.txt)、[完整声明](frontend/public/dafeiyu/licenses/upstream-THIRD_PARTY_NOTICES.md) | 代码许可不覆盖动画商业使用权 |
| 角色动画与海报 | [ASSETS.md](frontend/public/dafeiyu/licenses/ASSETS.md) | 上游声明仅限个人非商业使用，须保留署名来源，未明确 CC 版本 |
| Noto Serif SC 字体 | [OFL 声明](frontend/public/dafeiyu/licenses/NotoSerifSC-OFL.txt) | 遵守 SIL OFL 1.1 |
| npm 等依赖 | 前后端清单、锁文件与依赖自身许可 | 按实际安装版本核对 |
| Semgrep Community Edition 检查引擎 | [上游项目](https://github.com/semgrep/semgrep)、LGPL-2.1-or-later | CI 固定使用 `1.182.1`；作为检查工具运行，不改变本项目自身代码许可 |
| Semgrep 官方安全规则 | [固定上游提交](https://github.com/semgrep/semgrep-rules/tree/16b9e6d45f10649f6a531ec4838ed9924372c3bc)、[Semgrep Rules License v1.0](https://semgrep.dev/legal/rules-license/) | 仅下载到临时目录进行自身内部扫描，保留上游 `LICENSE`；不提交或随项目重新分发规则 |

角色资源实际位于 `frontend/public/dafeiyu/pet/`，包括 WebM 与 `poster.png`。**商业或盈利场景部署前需获权利人许可，或替换成已获商业授权的动画与海报。** 上游文档旧路径以实际目录为准。

来源固定提交、作者和原始链接保留在上述文件。更换素材时同步声明、宿主适配说明和发布包。

## CI 安全规则的许可边界

Semgrep 引擎的 LGPL-2.1-or-later 许可与官方规则的 Semgrep Rules License v1.0 是两份不同许可，不能把官方规则统称为 MIT 或宽松开源规则。当前规则许可限定自身内部业务使用，不授予规则再分发或对外规则服务的权利；复制时需保留许可与版权通知，修改时还需标明修改。

CI 使用 `semgrep/semgrep-rules` 的固定提交 `16b9e6d45f10649f6a531ec4838ed9924372c3bc`，下载归档 SHA-256 为 `098703252fbff4c04186e7b6dd06f9a6a03fb548778341056a945e099ec2a824`，从其中选择 JS/TS/Python 安全规则。归档及规则不纳入本仓库源码分发，下载时保留上游 `LICENSE`。更换来源或用途时重新核对相应许可。

仓库中的 `security/reviewed-findings.json` 是本项目的逐项代码审查记录，不包含上游规则实现；原始发现另保留在扫描报告中，不能将审查记录解释为全局关闭规则或第三方对项目安全性的认可。

具体执行方式、Python 3.12 / Semgrep CE 固定版本、精确审查流程、7 天 artifact 与能力边界见[安全检查](docs/SECURITY_CHECKS.md)。
