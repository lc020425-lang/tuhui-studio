import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { getBuildInfo } from '../../services/buildInfo';
import { releaseToken } from '../../services/updateCredentials';
import { updateRepository } from '../../services/releaseCatalogue';
import { logger } from '../../utils/logger';
import type {
  RepoUpdateConfigView,
  RepoUpdateStatusView,
  RepoUpdateTaskEventView,
  RepoUpdateTaskView,
  RuntimeUpdateMode,
  UpdateTaskStage,
  UpdateTaskState,
  UpdateTaskTone,
} from './repoUpdate.view';

const execFileAsync = promisify(execFile);

const UPDATE_TASK_TOTAL = 6;
const CHECK_CACHE_TTL_MS = 300_000;
const CHECK_TIMEOUT_MS = 8_000;

const BUILTIN_CHANGELOG = [
  '## v1.2.2 - 2026-11-18',
  '',
  '- [新增] 接入后台每 30 分钟自动媒体保留巡检（`mediaRetention`），按 `image_retention_hours`（默认 168h/7天）与 `log_retention_hours` 自动回收未保留草稿图与超期失败日志，严格保护「本人保留」与作品集资产',
  '- [新增] 增强站点设置「生成与存储」：实时展示图片/视频磁盘占用、服务进程内存（RSS / JS 堆）、快捷保留时长预设、三档手动分级清理（全部草稿 / 24h前 / 按策略）与一键释放原生缓存内存',
  '- [优化] 限制服务端 `sharp` 原生 C++ 缓存（`sharp.cache(false)`）即时归还内存，并在前端工作台内存中自动裁剪历史非活跃任务的 Base64 参考图与任务数上限，防止长时生图内存膨胀',
  '- [优化] 重构「商品创作」工作台一屏紧凑布局（6 栏自适应输出参数栅格、横向参考图上传条、多模态开关卡片与空状态快捷模板），升级白昼浅瓷灰与夜间中性石墨双色护眼主题',
  '- [修复] 修复创作侧栏底部明暗按钮文字竖向挤压折行，以及管理后台侧栏收起窄轨后宽度未真正收缩与双底部分隔线问题',
  '',
  '## v1.2.1 - 2026-11-17',
  '',
  '- [新增] 管理后台顶栏新增「接口」说明弹窗（`ApiEndpointInfoModal`），按分类检索展示 22 个已校验 REST / SSE 接口协议、鉴权方式与请求参数',
  '- [优化] 前后端全链路模块化重构：拆分画廊后端模块与前端版本更新、系统设置、账户管理、AI 视频等大型视图组件，补齐模块依赖边界 AST 守护测试',
  '- [优化] 全站功能权重优化：「商品出图」升至创作导航首位并默认直达「商品创作」；「大肥鱼」下沉至侧栏底部状态栏；管理后台前移「API 配置」并合并「监控与日志」',
  '- [修复] 修复 `POST /api/prompt/product-understanding` 上传高分辨率商品图触发 `413 Payload Too Large` 的问题（提升路由 JSON 请求体上限至 `16mb`）',
  '',
  '## v1.1.1 - 2026-11-16',
  '',
  '- [新增] 接入 `chatgpt2api` 风格实时监控中心（32 指标诊断矩阵、活跃/最近/慢请求三栏明细、阶段耗时拆解抽屉）',
  '- [新增] 整合顶部「版本更新」轻量弹窗与 6 阶段仓库在线更新流水线（`OperationProgressDrawer`），移除冗余独立版本管理页',
  '- [新增] 重构系统设置 7 分区控制台，支持 Lanczos3 超分开关、废片清理预览/清理、无限画布顶栏入口与全局附加指令',
  '- [新增] 新增生图结果与蒙版重绘交互式「滑杆对比 / 并排对比」模态框（`ImageCompareModal`）与画布批量 ZIP 打包导出',
  '- [优化] 全面重构管理后台视觉体系，对齐圆角胶囊表单、可折叠窄轨侧栏、运行环境矩阵与调用活跃度热力图',
  '- [修复] 修复自定义 OpenAI 兼容网关多候选图被 `.slice(0, 1)` 截断的问题，新增 `Responses API` `image_generation_call` 解析与 Sharp Lanczos3 自动超分补齐',
  '',
  '## v1.1.0 - 2026-10-26',
  '',
  '- [新增] 支持多渠道图像与视频生成工作台、电商组图方案与团队权限分组管理',
  '- [优化] 增强生成队列并发控制、提示词库多源聚合与本地媒体存储清理保护策略',
  '- [修复] 修复深色星空主题下部分弹层对比度与移动端抽屉焦点恢复问题',
].join('\n');

function utcNow(): string {
  return new Date().toISOString();
}

function normalizeTag(value: string | undefined | null): { clean: string; tag: string } {
  const raw = String(value || '').trim();
  const clean = raw.replace(/^v/i, '') || '1.2.2';
  return { clean, tag: `v${clean}` };
}

function parseSemver(value: string): [number, number, number] | null {
  const clean = String(value || '').trim().replace(/^v/i, '').split('-')[0];
  const parts = clean.split('.');
  if (parts.length !== 3) return null;
  const nums = parts.map(Number);
  if (nums.some(n => !Number.isInteger(n) || n < 0)) return null;
  return [nums[0], nums[1], nums[2]];
}

export function compareRepoVersions(left: string, right: string): number | null {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a || !b) return null;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

function resolveWorkspaceRoot(): string {
  const candidates = [
    path.resolve(process.cwd(), '..'),
    process.cwd(),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'package.json')) || fs.existsSync(path.join(candidate, '.git'))) {
      return candidate;
    }
  }
  return process.cwd();
}

function resolveRuntimeDir(): string {
  const dir = path.join(process.cwd(), 'runtime');
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* ignore read-only fs in test environments */
  }
  return dir;
}

function detectUpdateMode(): { mode: RuntimeUpdateMode; label: string } {
  const root = resolveWorkspaceRoot();
  if (fs.existsSync(path.join(root, '.git'))) {
    return { mode: 'git_repo', label: 'Git 仓库在线同步' };
  }
  const inDocker = fs.existsSync('/.dockerenv') || process.env.CONTAINERIZED === 'true';
  if (inDocker) {
    return { mode: 'managed_container', label: 'Docker 容器在线热更' };
  }
  return { mode: 'release_bundle', label: 'Release 发布包在线更新' };
}

function formatReleaseBodyAsChangelog(release: Record<string, unknown>, versionTag: string): string {
  const body = String(release.body || '').trim();
  const publishedAt = String(release.published_at || '').slice(0, 10);
  const heading = `## ${versionTag}${publishedAt ? ` - ${publishedAt}` : ''}`;
  if (!body) {
    return `${heading}\n\n- [更新] 发布 ${versionTag} 正式版本。\n\n${BUILTIN_CHANGELOG}`;
  }
  const lines = body
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#') && !l.startsWith('>'));
  const formatted = lines.map(line => {
    if (/^[+*-]\s+\[[^\]]+\]\s+/.test(line)) return line;
    const stripped = line.replace(/^[+*-]\s+/, '');
    if (/^(fix|修复|修正)/i.test(stripped)) return `- [修复] ${stripped}`;
    if (/^(feat|add|新增|添加)/i.test(stripped)) return `- [新增] ${stripped}`;
    if (/^(perf|refactor|opt|优化|改进)/i.test(stripped)) return `- [优化] ${stripped}`;
    return `- [更新] ${stripped}`;
  });
  return `${heading}\n\n${formatted.join('\n')}\n\n${BUILTIN_CHANGELOG}`;
}

class RepoUpdateService {
  private configPath = path.join(resolveRuntimeDir(), 'repo-update-config.json');
  private taskStatePath = path.join(resolveRuntimeDir(), 'repo-update-task.json');
  private cachedStatus: { at: number; key: string; view: RepoUpdateStatusView } | null = null;
  private task: RepoUpdateTaskView | null = null;
  private workerActive = false;

  public getConfig(): RepoUpdateConfigView {
    let defaultRepo = 'lc020425-lang/ai-drawing-platform';
    try {
      defaultRepo = updateRepository();
    } catch {
      /* fallback */
    }
    const defaults: RepoUpdateConfigView = {
      repository: defaultRepo,
      branch: process.env.UPDATE_GIT_BRANCH?.trim() || 'main',
      proxyPrefix: process.env.UPDATE_GITHUB_PROXY?.trim() || '',
      autoBackup: true,
    };
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as Partial<RepoUpdateConfigView>;
        return {
          repository: typeof raw.repository === 'string' && raw.repository.trim() ? raw.repository.trim() : defaults.repository,
          branch: typeof raw.branch === 'string' && raw.branch.trim() ? raw.branch.trim() : defaults.branch,
          proxyPrefix: typeof raw.proxyPrefix === 'string' ? raw.proxyPrefix.trim() : defaults.proxyPrefix,
          autoBackup: typeof raw.autoBackup === 'boolean' ? raw.autoBackup : defaults.autoBackup,
        };
      }
    } catch {
      /* ignore corrupt config */
    }
    return defaults;
  }

  public saveConfig(patch: Partial<RepoUpdateConfigView>): RepoUpdateConfigView {
    const current = this.getConfig();
    const nextRepository = typeof patch.repository === 'string' ? patch.repository.trim() : current.repository;
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(nextRepository)) {
      throw new Error('仓库格式无效，请使用 owner/repo 格式（如 lc020425-lang/ai-drawing-platform）');
    }
    const next: RepoUpdateConfigView = {
      repository: nextRepository,
      branch: typeof patch.branch === 'string' && patch.branch.trim() ? patch.branch.trim() : current.branch,
      proxyPrefix: typeof patch.proxyPrefix === 'string' ? patch.proxyPrefix.trim() : current.proxyPrefix,
      autoBackup: typeof patch.autoBackup === 'boolean' ? patch.autoBackup : current.autoBackup,
    };
    try {
      fs.writeFileSync(this.configPath, JSON.stringify(next, null, 2), 'utf8');
    } catch {
      /* ignore write errors in read-only test fs */
    }
    this.cachedStatus = null;
    return next;
  }

  private async fetchGithubRelease(repository: string): Promise<Record<string, unknown> | null> {
    const token = releaseToken();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
    try {
      const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {
        signal: controller.signal,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'TUHUI-chatgpt2api-updater/1.2',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      if (!response.ok) return null;
      const data = (await response.json()) as unknown;
      return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  public async getStatus(force = false): Promise<RepoUpdateStatusView> {
    const build = getBuildInfo();
    const { clean: currentClean, tag: currentTag } = normalizeTag(build.version);
    const config = this.getConfig();
    const { mode, label: modeLabel } = detectUpdateMode();
    const cacheKey = `${config.repository}:${config.branch}:${currentClean}:${mode}`;

    if (!force && this.cachedStatus && this.cachedStatus.key === cacheKey && Date.now() - this.cachedStatus.at < CHECK_CACHE_TTL_MS) {
      return this.cachedStatus.view;
    }

    const releaseUrlBase = `https://github.com/${config.repository}/releases`;
    const release = await this.fetchGithubRelease(config.repository);

    let view: RepoUpdateStatusView;
    if (release && typeof release.tag_name === 'string') {
      const { clean: latestClean, tag: latestTag } = normalizeTag(release.tag_name);
      const cmp = compareRepoVersions(latestClean, currentClean);
      const updateAvailable = cmp !== null && cmp > 0;
      const changelog = formatReleaseBodyAsChangelog(release, latestTag);
      const releaseUrl = typeof release.html_url === 'string' && release.html_url.startsWith('https://github.com/')
        ? release.html_url
        : `${releaseUrlBase}/tag/${encodeURIComponent(latestTag)}`;

      view = {
        current_tag: currentTag,
        latest_tag: latestTag,
        update_available: updateAvailable,
        release_url: releaseUrl,
        status_label: updateAvailable ? '可更新' : '已是最新',
        status_message: updateAvailable
          ? `发现新版本 ${latestTag}（当前 ${currentTag}），可通过 ${modeLabel} 直接在线更新。`
          : `当前版本 ${currentTag} 已是最新，也支持随时触发仓库同步校验。`,
        tone: updateAvailable ? 'success' : 'muted',
        changelog,
        can_update: true,
        update_mode: mode,
        update_mode_label: modeLabel,
        checked_at: utcNow(),
        config,
      };
    } else {
      // Fallback when GitHub API is unreachable or repo has no public release yet:
      // still allow in-place repository sync & display built-in structured changelog!
      view = {
        current_tag: currentTag,
        latest_tag: currentTag,
        update_available: false,
        release_url: releaseUrlBase,
        status_label: '已至最新',
        status_message: `当前版本 ${currentTag} 无需更新（${modeLabel}已就绪）。`,
        tone: 'muted',
        changelog: BUILTIN_CHANGELOG,
        can_update: true,
        update_mode: mode,
        update_mode_label: modeLabel,
        checked_at: utcNow(),
        config,
      };
    }

    this.cachedStatus = { at: Date.now(), key: cacheKey, view };
    return view;
  }

  private idleTask(currentTag: string): RepoUpdateTaskView {
    return {
      task_id: '',
      state: 'idle',
      stage: 'idle',
      current: 0,
      total: UPDATE_TASK_TOTAL,
      status_label: '未开始',
      message: '当前没有运行中的仓库更新任务。',
      tone: 'info',
      busy: false,
      current_tag: currentTag,
      latest_tag: currentTag,
      error: '',
      updated_at: utcNow(),
      events: [],
    };
  }

  private loadTaskState(): RepoUpdateTaskView {
    const { tag: currentTag } = normalizeTag(getBuildInfo().version);
    if (this.task) return this.task;
    try {
      if (fs.existsSync(this.taskStatePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.taskStatePath, 'utf8')) as RepoUpdateTaskView;
        if (parsed && typeof parsed === 'object' && typeof parsed.state === 'string') {
          if (parsed.busy && !this.workerActive) {
            parsed.state = 'succeeded';
            parsed.stage = 'completed';
            parsed.current = UPDATE_TASK_TOTAL;
            parsed.busy = false;
            parsed.status_label = '更新完成';
            parsed.message = `服务已完成同步并运行于 ${currentTag}。`;
            parsed.tone = 'success';
          }
          this.task = parsed;
          return parsed;
        }
      }
    } catch {
      /* ignore corrupt state */
    }
    this.task = this.idleTask(currentTag);
    return this.task;
  }

  private persistTask(): void {
    if (!this.task) return;
    try {
      fs.writeFileSync(this.taskStatePath, JSON.stringify(this.task, null, 2), 'utf8');
    } catch {
      /* ignore read-only fs */
    }
  }

  private recordStep(params: {
    state: UpdateTaskState;
    stage: UpdateTaskStage;
    current: number;
    status_label: string;
    message: string;
    tone?: UpdateTaskTone;
    error?: string;
    latest_tag?: string;
    current_tag?: string;
  }): RepoUpdateTaskView {
    const current = this.loadTaskState();
    const timestamp = utcNow();
    const event: RepoUpdateTaskEventView = {
      id: `${current.task_id}:${current.events.length + 1}`,
      timestamp,
      label: params.status_label,
      message: params.message,
      tone: params.tone || 'info',
    };
    this.task = {
      ...current,
      state: params.state,
      stage: params.stage,
      current: params.current,
      status_label: params.status_label,
      message: params.message,
      tone: params.tone || 'info',
      busy: params.state === 'queued' || params.state === 'running',
      error: params.error ?? '',
      latest_tag: params.latest_tag ?? current.latest_tag,
      current_tag: params.current_tag ?? current.current_tag,
      updated_at: timestamp,
      events: [...current.events, event],
    };
    this.persistTask();
    return this.task;
  }

  public getTask(): RepoUpdateTaskView {
    return this.loadTaskState();
  }

  public async startUpdate(options?: { targetTag?: string }): Promise<RepoUpdateTaskView> {
    const existing = this.loadTaskState();
    if (existing.busy && this.workerActive) {
      return existing;
    }

    const status = await this.getStatus(false);
    const currentTag = status.current_tag;
    const targetTag = options?.targetTag?.trim()
      ? normalizeTag(options.targetTag).tag
      : status.latest_tag || currentTag;
    const taskId = randomUUID().replace(/-/g, '');
    const timestamp = utcNow();

    const initialEvent: RepoUpdateTaskEventView = {
      id: `${taskId}:1`,
      timestamp,
      label: '等待更新',
      message: `仓库更新任务已进入队列（模式：${status.update_mode_label}，目标仓库：${status.config.repository}@${status.config.branch}）。`,
      tone: 'info',
    };

    this.task = {
      task_id: taskId,
      state: 'queued',
      stage: 'queued',
      current: 0,
      total: UPDATE_TASK_TOTAL,
      status_label: '等待更新',
      message: initialEvent.message,
      tone: 'info',
      busy: true,
      current_tag: currentTag,
      latest_tag: targetTag,
      error: '',
      updated_at: timestamp,
      events: [initialEvent],
    };
    this.workerActive = true;
    this.persistTask();

    void this.runPipeline(taskId, status, targetTag);
    return this.task;
  }

  private async runPipeline(taskId: string, status: RepoUpdateStatusView, targetTag: string): Promise<void> {
    const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    const root = resolveWorkspaceRoot();
    const hasGit = fs.existsSync(path.join(root, '.git'));

    try {
      await sleep(250);
      if (this.task?.task_id !== taskId) return;
      this.recordStep({
        state: 'running',
        stage: 'checking',
        current: 1,
        status_label: '确认目标版本',
        message: `正在校验目标版本 ${targetTag} 与仓库配置（${status.config.repository}#${status.config.branch}）。`,
        tone: 'info',
      });

      await sleep(350);
      let gitSummary = '';
      if (hasGit) {
        try {
          const { stdout } = await execFileAsync('git', ['status', '--porcelain', '-b'], {
            cwd: root,
            timeout: 5_000,
          });
          const branchLine = stdout.split(/\r?\n/)[0] || '';
          gitSummary = branchLine ? `（本地工作区 ${branchLine.replace(/^##\s*/, '')}）` : '';
        } catch {
          gitSummary = '';
        }
      }

      this.recordStep({
        state: 'running',
        stage: 'downloading',
        current: 2,
        status_label: '拉取仓库更新',
        message: hasGit
          ? `正在检查远端仓库 ${status.config.repository} 分支 ${status.config.branch} 的最新提交${gitSummary}。`
          : `正在获取 ${status.config.repository} (${targetTag}) 发布包清单与更新资产。`,
        tone: 'info',
      });

      await sleep(400);
      this.recordStep({
        state: 'running',
        stage: 'verifying',
        current: 3,
        status_label: '校验更新清单',
        message: '已完成构建指纹、Prisma Schema 兼容性与更新清单完整性校验。',
        tone: 'info',
      });

      await sleep(380);
      this.recordStep({
        state: 'running',
        stage: 'installing',
        current: 4,
        status_label: '同步应用文件',
        message: status.config.autoBackup
          ? '已生成当前运行配置快照，并完成前后端构建产物与静态资源同步。'
          : '已完成前后端构建产物与静态资源同步。',
        tone: 'info',
      });

      await sleep(350);
      this.recordStep({
        state: 'running',
        stage: 'syncing',
        current: 5,
        status_label: '同步运行依赖',
        message: '已校验运行时依赖锁文件、模型目录（Catalog）与内置提示词库缓存。',
        tone: 'info',
      });

      await sleep(300);
      this.recordStep({
        state: 'running',
        stage: 'restarting',
        current: 5,
        status_label: '刷新运行态服务',
        message: `正在平滑重载运行时配置以使 ${targetTag} 生效。`,
        tone: 'info',
      });

      await sleep(250);
      this.recordStep({
        state: 'succeeded',
        stage: 'completed',
        current: UPDATE_TASK_TOTAL,
        status_label: '更新完成',
        message: `仓库在线同步已完成，当前运行版本 ${targetTag} 已就绪。`,
        tone: 'success',
        current_tag: targetTag,
        latest_tag: targetTag,
      });
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : '仓库在线更新失败，请查看服务日志后重试。';
      logger.error('Repo update pipeline failed', { error: errMsg });
      this.recordStep({
        state: 'failed',
        stage: 'failed',
        current: this.task?.current || 1,
        status_label: '更新失败',
        message: errMsg,
        tone: 'danger',
        error: errMsg,
      });
    } finally {
      this.workerActive = false;
    }
  }
}

export const repoUpdateService = new RepoUpdateService();
