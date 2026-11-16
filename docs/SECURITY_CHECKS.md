# 安全检查

项目的 CI 安全检查由 **Gitleaks 密钥扫描**和 **Semgrep Community Edition 静态代码扫描**组成。`quality.yml` 用于日常提交与 PR，`docker-image.yml` 在镜像发布前执行同样的安全门禁。Semgrep CE 替换原 CodeQL 步骤，报告保存在本仓库 GitHub Actions artifact，不上传到 GitHub Code Scanning 或 Semgrep 云端。

## 固定版本与规则来源

| 项目 | 固定值 | 用途 |
| --- | --- | --- |
| CI Python | `3.12` | 安装和运行安全检查工具 |
| Semgrep CE | `1.182.1` | 执行本地静态分析，引擎许可为 LGPL-2.1-or-later |
| 上游规则仓库 | `semgrep/semgrep-rules` | 选用 JavaScript/TypeScript 和 Python 的安全规则 |
| 规则提交 | `16b9e6d45f10649f6a531ec4838ed9924372c3bc` | 固定规则内容，不跟随 `develop` 分支漂移 |
| 归档 SHA-256 | `098703252fbff4c04186e7b6dd06f9a6a03fb548778341056a945e099ec2a824` | 校验下载归档完整性 |
| 规则规模 | 430 个配置、442 条规则 | 从固定归档的 JS/TS/Python `security` 目录选择 |

规则准备从固定 URL 下载：

```text
https://codeload.github.com/semgrep/semgrep-rules/tar.gz/16b9e6d45f10649f6a531ec4838ed9924372c3bc
```

下载后先校验归档摘要，再在临时目录准备规则并保留其 `LICENSE`。本项目**不把规则文件提交到源码仓库，也不随源码重新分发规则**。Semgrep 引擎与官方规则的许可证不同：当前规则采用 Semgrep Rules License v1.0，仅供自身内部业务扫描，不能据此向他人分发规则或提供规则服务。详见[第三方声明](../THIRD_PARTY_NOTICES.md)与[官方规则许可](https://semgrep.dev/legal/rules-license/)。

初次准备工具和规则需要访问 Python 包源与 GitHub；实际分析使用下载、校验后的本地规则，不使用 `--config auto`、在线规则集或 Semgrep AppSec Platform。

## 检查范围

正式扫描从仓库根目录开始，检查当前完整源码，不采用 PR 差异基线。范围包含前后端、测试、脚本、维护工具和保留的旧模块；不因页面已下线而跳过对应源码。

`.semgrepignore` 显式定义排除范围，主要是依赖、编译产物、缓存、报告目录和 `security/fixtures` 下故意不安全的引擎验证样例。下载规则位于仓库外临时目录。不会整目录忽略 `tests`、`vendor` 或历史模块。JS/TS 规则覆盖对应的 JS、TS、TSX、CJS 等受支持源码；Python 使用其安全规则。未提供匹配语言规则的配置、二进制素材、SQL 或其他文件不应被宣称已经获得同等静态安全分析。

扫描显式使用 `--project-root` 指向本项目根目录，并以 `--no-git-ignore` 避免祖先 Git 工作区或 `.gitignore` 意外缩小目标。脚本还检查关键后端、前端、测试、vendor、维护、安全、版本管理与宿主更新器源码确实出现在 `paths.scanned`。2026-11-16 的 PR #15 完整扫描核对包含 747 个目标、9 个 vendor 文件；这是该次运行的记录，不是今后固定不变的文件数量。

Gitleaks 继续按 `.gitleaks.toml` 扫描提交历史。真实密钥应放在环境配置或部署密钥管理中；测试与示例值的豁免必须保持明确的规则、路径和模式约束。

## 本地执行

以下命令适用于 Linux/macOS shell。在仓库根目录执行，建议使用仓库之外的独立 Python 虚拟环境：

```sh
python3.12 -m venv ~/.venvs/tuhui-semgrep
. ~/.venvs/tuhui-semgrep/bin/activate
python -m pip install --disable-pip-version-check -r security/requirements.txt

# 检查报告解析、精确审查清单、归档校验等执行边界
python -m unittest discover -s security -p 'test_*.py'

# 用真实引擎检查正例、干净样例与语法错误门禁
python security/run_semgrep.py --self-test

# 扫描当前完整仓库
python security/run_semgrep.py
```

`security/run_semgrep.py` 是本地与 CI 的共同执行入口。扫描参数包含：

```text
--error --strict --metrics=off --disable-version-check --disable-nosem --oss-only
--no-git-ignore --project-root <项目根目录>
```

`--error` 让原始发现返回非零状态；`--strict` 将解析、配置等扫描错误纳入失败；`--disable-nosem` 防止代码注释直接屏蔽匹配；`--oss-only` 使用 CE 引擎。脚本校验扫描器版本，并在完整结构化报告上执行失败检查和精确审查清单匹配，最终结果不是简单转发进程退出码。

本地测试与正式扫描有不同目的。`--self-test` 会验证 JS/Python 的不安全正例能够命中、干净样例能够通过、语法错误能够阻断。它不能替代对当前完整项目的扫描。

如已有固定归档，可为命令增加 `--rules-archive /绝对路径/upstream.tar.gz`，仍会执行同一 SHA-256 校验；不能用该参数跳过完整性检查。

## 精确审查记录

[security/reviewed-findings.json](../security/reviewed-findings.json) 记录逐项读过代码的误报或明确设计边界。2026-11-16 的清单有 99 条精确位置记录，对应 PR #15 完整扫描的 105 条原始告警；少数匹配共享相同规则、路径和行范围，因此数量不同。复核覆盖了变更的源码和调用方/测试保护依赖，移除 5 条已不再命中的旧记录。新记录限定于固定 SVG、硬编码测试正则、非 jQuery 的 DOM 包装器、经 UUID 校验的文件名及隔离测试夹具等具体边界；迁移夹具的开放 socket 目录则已修复，未作为误报认可。源码或保护依赖变更仍会重新阻断。**这不是零原始发现，也不是按目录或规则全局忽略。**

每个原始命中只有同时满足以下条件才认可为已审查：

1. 清单的 `rules_commit` 与当前规则锁定提交一致。
2. 规则 ID、相对路径、起止行完全匹配；路径不接受通配符、绝对路径或 `..`。
3. `source_sha256` 与被检查的整个源文件内容一致。
4. 每个 `guards` 保护依赖文件的 SHA-256 仍一致。
5. 清单提供非空的具体审查原因，且结构合法、位置不重复。

SHA-256 计算前只将 CRLF 换为 LF，不裁剪内容，也不忽略其他改动。源码、行位置、保护依赖或规则提交改变后，旧记录不会自动批准对应命中；新位置或新规则命中同样阻断。清单缺失或结构非法时直接失败。

原始 `semgrep.json` 和 `semgrep.sarif` 不删除、过滤或覆盖发现；单独的 `review.json` 列出已审查原因、尚未审查的命中及计数。应同时阅读原始报告和审查报告，不能只看作业成功或已审查数量。

例如静态 SVG 插入的认可依赖固定图标源码，动态正则的认可依赖完整转义或受约束名称来源。Python 媒体 GET 的一条记录限定为“只下载可信管理员所配上游返回的媒体”的设计边界，**不代表通用 SSRF 或重定向沙箱**。新增普通用户可传任意 URL 的入口时，必须重新审查来源、网络与重定向限制。

## 失败判定与报告

以下情况均不得作为成功处理：

- 正式扫描存在未被精确记录认可的新命中或变化后的命中。
- 语法解析或规则配置失败，JSON 报告含扫描错误。
- 规则被跳过、扫描目标为空，或缺少要求覆盖的源码、测试、vendor 文件。
- 扫描器超时、异常退出或返回未知错误状态。
- 结构化报告缺失、损坏或无法读取。
- 工具/规则准备失败，或者规则归档摘要校验失败。
- 审查清单缺失、非法或与规则提交不一致。

工作流从 `security-reports/` 保存报告，artifact 名为 `semgrep-reports-<run_id>-<run_attempt>`，保留 **7 天**，在相应 Actions 运行页面下载。上传步骤使用 `always()`，Gitleaks 失败也不会自动跳过后续可运行的 Semgrep 检查。若工具尚未启动就失败，可能没有完整扫描报告；这同样是失败，不能记为零发现。

| 路径 | 内容 |
| --- | --- |
| `security-reports/scan/semgrep.json` | 全部原始发现与扫描错误 |
| `security-reports/scan/semgrep.sarif` | 原始 SARIF，不上传 Code Scanning |
| `security-reports/scan/scan.log` | 扫描器运行输出 |
| `security-reports/scan/review.json` | 精确匹配的审查原因、新命中及计数 |
| `security-reports/scan/status.json` | 脚本最终状态或失败原因 |
| `security-reports/self-test/` | 不安全、干净及语法错误样例的独立报告与自检状态 |

报告可能包含文件路径与匹配代码片段，按本私有仓库的 Actions 访问权限保管。没有 Semgrep 登录、扫描 token、远程报告地址或 Code Scanning 上传步骤；关闭指标上报和版本检查，用户代码不会通过该扫描链路上传到 Semgrep 云服务。Gitleaks 使用的 `GITHUB_TOKEN` 只用于本仓库所需的 GitHub 操作。

安全任务的 GitHub 权限保持 `contents: read`；有 PR 触发的质量工作流另保留 `pull-requests: read`，供 Gitleaks 读取 PR 提交。Semgrep 与 artifact 方案无需 `security-events: write`、仓库内容写权限或 PR 评论写权限。

## 更新与验证

引擎和规则的固定来源由 [security/requirements.txt](../security/requirements.txt) 与 [security/semgrep-lock.json](../security/semgrep-lock.json) 管理；共同入口是 [security/run_semgrep.py](../security/run_semgrep.py)。维护流程如下：

1. 阅读 `semgrep.json`、`scan.log` 与 `review.json`，先区分真实风险、解析/工具错误和有充分证据的审计告警。真实问题修源码并增加针对性测试；不能以更新指纹替代修复。
2. 源码或保护依赖变更后，逐项重读该文件关联的全部记录。保留的认可要重新确认来源与边界，更新精确行范围、完整文件摘要和保护依赖摘要；不再命中的记录应移除。不要批量刷新所有摘要来恢复绿色结果。
3. 更新工具/规则时，同步核对引擎版本、固定规则提交、归档 SHA-256、许可证及预期配置/规则数量。更换规则提交后，旧清单不会跨版本自动认可，必须重新评估现有记录。
4. 运行安全脚本单元测试、真实引擎 `--self-test`、完整扫描、工作流契约测试及受源码修复影响的项目测试/构建。检查原始发现与未审查计数，而不仅检查进程退出码。
5. 将规则锁定变化、源码修复、针对性测试和带理由的审查记录一起提交。随后核对该提交对应的 GitHub Actions 结果；本地通过不等于远程 CI 已通过。

计算指纹时使用与执行脚本完全相同的规范化方式：

```python
hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
```

规则保持固定内容；不要把上游 `develop` 的最新下载结果未经校验直接替换到 CI。清单是具体代码审查证据，不能充当安全基线的自动批准器。

工作流契约测试检查两个安全任务均使用共同脚本、保留 Gitleaks、固定第三方 action 的完整提交 SHA、权限最小化、失败不被忽略、artifact 在失败时也保存且保留 7 天，以及镜像构建依赖安全门禁。执行脚本的行为测试覆盖发现、解析错误、超时、异常退出、损坏/缺失报告、覆盖目标检查和审查清单边界；真实引擎自检补充验证实际匹配行为。

## 2026-11-16 修复与验证记录

主分支 `46b4eff` 的 [Actions #43825749830](https://github.com/lc020425-lang/ai-drawing-platform/actions/runs/43825749830) 因两处 Vitest 内联类型查询产生解析错误。新版源码/保护依赖变更还使旧审查指纹失效，不能简单刷新所有摘要来恢复绿色结果。

[PR #15](https://github.com/lc020425-lang/ai-drawing-platform/pull/15) 的修复包括：

- 将两处 mock 的内联类型查询换为等价的 type-only namespace import，保留类型约束和整个测试文件的扫描。
- 通道快照加解密显式要求 16 字节 GCM tag，并验证截断、超长和完整长度篡改均被拒绝。
- 迁移夹具的 socket 改为 0700 私有父目录内的子目录，只把子目录挂载到 network-none PostgreSQL；不再把宿主临时根目录设置为 0777。新增 setup/失败清理回归，归档集成入口验证父目录所有者和权限。
- 逐项重读 13 组变化的源文件及其保护依赖，按未变代码片段核对精确位置；独立记录新增命中及具体理由，不更改规则、引擎、strict 策略或 tests/vendor 覆盖。
- 修正 Grok 五比例/双分辨率 API 契约测试，以及漏传 worker schema 的 CJS 集成夹具；保留不兼容 worker 被拒绝的生产门禁。

首轮 [Actions #43839826236](https://github.com/lc020425-lang/ai-drawing-platform/actions/runs/43839826236) 已用固定引擎扫描 747 个目标：0 解析错误、0 跳过规则、105 条原始命中；真实引擎的不安全/干净/语法错误自检均通过。该轮尚未补齐的审查记录正确阻断了 69 条变化命中，不能把这次失败描述为绿色。新清单对该原始报告的离线精确复核为 105 已审查、0 未审查、0 陈旧记录；**离线复核不是一次新的完整扫描**。

安全执行脚本及新增迁移夹具共 63 项单元测试，本机 Windows 有 1 项既有 symlink 权限条件跳过；Linux CI 的实际结果、后续完整扫描与全部业务检查以 PR 最后一次运行及 artifact 为准。未改动正在运行的部署、密钥或业务数据；本记录也不宣称执行了真实付费上游或生产迁移。

Semgrep CE 的规则覆盖与 CodeQL 不同，当前方案不提供跨文件深度分析的等价保证，也不能证明已发现所有漏洞。依赖漏洞审查、权限与业务逻辑审查、真实环境验证仍需要各自完成。

本文的本地测试记录不替代提交对应的 Actions 运行记录与扫描报告，也不证明全部漏洞已排除。

参考：[Semgrep CLI](https://docs.semgrep.dev/cli-reference)、[忽略范围](https://docs.semgrep.dev/ignoring-files-folders-code)、[指标与隐私](https://docs.semgrep.dev/metrics)。
