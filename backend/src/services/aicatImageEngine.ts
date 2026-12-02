import { randomUUID } from 'crypto';
import { spawn } from 'child_process';
import { constants as fsConstants, promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { logger } from '../utils/logger';
import {
  GenerateOptions,
  GenerateResult,
  GenerationDiagnostics,
  ProviderCredentials,
  ProviderGenerationError,
} from './aiProviders/types';
import { applyImageStyle } from './aiProviders/imageStyles';
import { geminiImageConfig } from './aiProviders/gemini';
import { isGptImageModel, normalizeGptImageSize } from './aiProviders/customOpenAICompatible';
import { gptImageQuality } from './aiProviders/openai';

const REQUIRED_ENGINE_VERSION = '1.0.3';
const DEFAULT_BASE_URL = 'https://988665.xyz/v1';
const DEFAULT_TIMEOUT_SECONDS = 600;
const CAPTURE_LIMIT = 64 * 1024;

const PYTHON_BOOTSTRAP = [
  'import importlib.util,json,pathlib,sys',
  'module_path,input_path,result_path=sys.argv[1:4]',
  "spec=importlib.util.spec_from_file_location('__aicat_image_engine__',module_path)",
  'module=importlib.util.module_from_spec(spec)',
  'spec.loader.exec_module(module)',
  "payload=json.loads(pathlib.Path(input_path).read_text(encoding='utf-8-sig'))",
  'raw=module.main(payload)',
  'result=json.loads(raw) if isinstance(raw,str) else raw',
  'target=pathlib.Path(result_path)',
  "temporary=target.with_name(target.name+'.tmp')",
  "temporary.write_text(json.dumps(result,ensure_ascii=False,separators=(',',':')),encoding='utf-8')",
  'temporary.replace(target)',
].join('\n');

export interface PythonCommand {
  executable: string;
  prefixArgs: string[];
}

export interface AicatRuntime {
  python: PythonCommand;
  scriptPath: string;
}

export interface ProcessOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface ProcessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted?: boolean;
}

export type ProcessRunner = (
  executable: string,
  args: string[],
  options: ProcessOptions,
) => Promise<ProcessResult>;

export interface AicatImageEngineDependencies {
  jobRoot: string;
  processRunner: ProcessRunner;
  resolveRuntime: () => Promise<AicatRuntime>;
}

type EngineResult = Record<string, unknown>;

function appendCaptured(current: string, chunk: Buffer): string {
  const combined = current + chunk.toString('utf8');
  return combined.length <= CAPTURE_LIMIT ? combined : combined.slice(-CAPTURE_LIMIT);
}

const AICAT_ALLOWED_ENV_KEYS = [
  'PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'COMSPEC', 'ComSpec', 'WINDIR',
  'TMP', 'TEMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
  'PYTHONIOENCODING', 'PYTHONUTF8', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE', 'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
] as const;

/** Forward only safe runtime/network variables so host secrets never enter the Python subprocess. */
export function buildAicatProcessEnv(apiKey: string, sourceEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of AICAT_ALLOWED_ENV_KEYS) {
    const value = sourceEnv[key];
    if (value !== undefined) env[key] = value;
  }
  env.AICAT_API_KEY = apiKey;
  return env;
}

function terminateChildProcess(child: ReturnType<typeof spawn>): void {
  if (child.killed || child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    const killer = spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' });
    killer.unref();
    return;
  }
  try {
    child.kill('SIGTERM');
  } catch {
    return;
  }
  const forceKill = setTimeout(() => {
    if (!child.killed && child.exitCode === null) {
      try { child.kill('SIGKILL'); } catch { /* already exited */ }
    }
  }, 2_000);
  forceKill.unref();
}

async function runProcess(
  executable: string,
  args: string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  if (options.signal?.aborted) {
    return { exitCode: null, stdout: '', stderr: '', timedOut: false, aborted: true };
  }
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const cleanup = () => {
      clearTimeout(timeout);
      options.signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      aborted = true;
      terminateChildProcess(child);
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const timeout = setTimeout(() => {
      timedOut = true;
      terminateChildProcess(child);
    }, options.timeoutMs);
    timeout.unref();

    child.stdout.on('data', chunk => {
      stdout = appendCaptured(stdout, Buffer.from(chunk));
    });
    child.stderr.on('data', chunk => {
      stderr = appendCaptured(stderr, Buffer.from(chunk));
    });
    child.once('error', error => {
      if (settled) return;
      settled = true;
      cleanup();
      terminateChildProcess(child);
      reject(error);
    });
    child.once('close', exitCode => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ exitCode, stdout, stderr, timedOut, aborted });
    });
  });
}

async function isFile(candidate: string): Promise<boolean> {
  try {
    await fs.access(candidate, fsConstants.F_OK);
    return (await fs.stat(candidate)).isFile();
  } catch {
    return false;
  }
}

function uniquePaths(values: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  return values.flatMap(value => {
    if (!value?.trim()) return [];
    const resolved = path.resolve(value.trim());
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) return [];
    seen.add(key);
    return [resolved];
  });
}

async function resolveScriptPath(): Promise<string> {
  const candidates = uniquePaths([
    process.env.AICAT_IMAGE_SCRIPT_PATH,
    path.resolve(__dirname, '../../python/image_to_image_dual_988665.py'),
    path.resolve(process.cwd(), 'python/image_to_image_dual_988665.py'),
    path.resolve(process.cwd(), 'backend/python/image_to_image_dual_988665.py'),
  ]);
  for (const candidate of candidates) {
    if (await isFile(candidate)) return candidate;
  }
  throw new Error(
    `AICAT image engine ${REQUIRED_ENGINE_VERSION} was not found; set AICAT_IMAGE_SCRIPT_PATH`,
  );
}

function pathPythonCandidates(): PythonCommand[] {
  const directoryNames = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const executableNames = process.platform === 'win32'
    ? ['python.exe', 'python3.exe', 'py.exe']
    : ['python3', 'python'];
  return directoryNames.flatMap(directory => executableNames.map(name => ({
    executable: path.resolve(directory, name),
    prefixArgs: name.toLowerCase() === 'py.exe' ? ['-3'] : [],
  })));
}

async function resolvePython(scriptPath: string): Promise<PythonCommand> {
  const scriptDirectory = path.dirname(scriptPath);
  const backendRoot = path.resolve(__dirname, '../..');
  const explicitCandidates = uniquePaths([
    process.env.AICAT_PYTHON_EXECUTABLE,
    process.env.SHADOWBOT_PYTHON,
    process.env.PYTHON_EXECUTABLE,
    path.join(backendRoot, 'venv', 'Scripts', 'python.exe'),
    path.join(process.cwd(), 'venv', 'Scripts', 'python.exe'),
    path.resolve(scriptDirectory, '../venv/Scripts/python.exe'),
    path.resolve(scriptDirectory, '../../venv/Scripts/python.exe'),
  ]).map(executable => ({ executable, prefixArgs: [] }));

  for (const candidate of [...explicitCandidates, ...pathPythonCandidates()]) {
    if (await isFile(candidate.executable)) return candidate;
  }
  throw new Error(
    'No usable Python 3 interpreter was found; set AICAT_PYTHON_EXECUTABLE',
  );
}

async function resolveRuntime(): Promise<AicatRuntime> {
  const scriptPath = await resolveScriptPath();
  return { scriptPath, python: await resolvePython(scriptPath) };
}

function configuredJobRoot(): string {
  const configured = process.env.AICAT_JOB_ROOT?.trim();
  return path.resolve(configured || path.join(os.tmpdir(), 'ai-drawing-platform-aicat-jobs'));
}

function timeoutSeconds(): number {
  const parsed = Number(process.env.AICAT_IMAGE_TIMEOUT_SECONDS);
  return Number.isFinite(parsed) && parsed >= 30 && parsed <= 3600
    ? Math.floor(parsed)
    : DEFAULT_TIMEOUT_SECONDS;
}

function safeJobPrefix(jobId: string): string {
  const normalized = jobId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return `${normalized || 'job'}-`;
}

function decodeSourceImage(dataUri: string): { buffer: Buffer; extension: string } {
  const match = /^data:image\/(png|jpeg|webp|gif);base64,([a-z0-9+/=\r\n]+)$/i.exec(dataUri);
  if (!match) throw new Error('AICAT source image must be a PNG, JPEG, WebP, or GIF data URI');
  const extension = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  return { buffer: Buffer.from(match[2], 'base64'), extension };
}

function resultNumber(result: EngineResult, key: string): number | null | undefined {
  const value = result[key];
  if (value === null) return null;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function resultString(result: EngineResult, key: string): string | null | undefined {
  const value = result[key];
  if (value === null) return null;
  return typeof value === 'string' && value ? value : undefined;
}

function diagnosticsFromResult(result: EngineResult, fallbackJobId: string): GenerationDiagnostics {
  return {
    job_id: resultString(result, 'job_id') || fallbackJobId,
    error_type: resultString(result, 'error_type'),
    message: resultString(result, 'message'),
    status_code: resultNumber(result, 'status_code'),
    retryable: typeof result.retryable === 'boolean' ? result.retryable : undefined,
    request_id: resultString(result, 'request_id'),
    cf_ray: resultString(result, 'cf_ray'),
    child_process_id: resultNumber(result, 'child_process_id'),
    child_python_executable: resultString(result, 'child_python_executable'),
    elapsed_seconds: resultNumber(result, 'elapsed_seconds')
      ?? resultNumber(result, 'standalone_elapsed_seconds'),
    module_version: resultString(result, 'module_version'),
    protocol: resultString(result, 'protocol'),
    reference_count: resultNumber(result, 'reference_count'),
    process_isolated: typeof result.process_isolated === 'boolean' ? result.process_isolated : undefined,
    isolation_bootstrap: resultString(result, 'isolation_bootstrap'),
    isolation_result_source: resultString(result, 'isolation_result_source'),
  };
}

function outputMimeType(filePath: string, buffer: Buffer): string {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg';
  if (extension === '.webp') return 'image/webp';
  if (extension === '.gif') return 'image/gif';
  if (extension === '.png') return 'image/png';
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  throw new Error('AICAT returned an unsupported image format');
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function readEngineResult(resultPath: string, processResult: ProcessResult): Promise<EngineResult> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(resultPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as EngineResult;
    }
  } catch {
    // The structured result file is authoritative; stdout is diagnostic only.
  }
  const reason = processResult.aborted
    ? 'AICAT Python bootstrap was aborted'
    : processResult.timedOut
      ? 'AICAT Python bootstrap timed out'
      : `AICAT Python bootstrap returned no result file (exit ${processResult.exitCode ?? 'unknown'})`;
  throw new Error(reason);
}

async function validateSuccessfulResult(
  result: EngineResult,
  diagnostics: GenerationDiagnostics,
  outputDirectory: string,
): Promise<string> {
  if (diagnostics.module_version !== REQUIRED_ENGINE_VERSION) {
    throw new ProviderGenerationError(
      `AICAT image engine ${REQUIRED_ENGINE_VERSION} is required`,
      diagnostics,
    );
  }
  if (
    diagnostics.process_isolated !== true
    || diagnostics.isolation_bootstrap !== 'explicit_cli_main'
    || diagnostics.isolation_result_source !== 'result_file'
  ) {
    throw new ProviderGenerationError('AICAT image process isolation could not be verified', diagnostics);
  }
  const childPython = diagnostics.child_python_executable;
  if (!childPython || !(await isFile(childPython))) {
    throw new ProviderGenerationError('AICAT child Python executable could not be verified', diagnostics);
  }
  const filePath = resultString(result, 'file_path');
  if (!filePath) throw new ProviderGenerationError('AICAT returned no generated file path', diagnostics);
  const resolvedFilePath = path.resolve(filePath);
  if (!isWithin(outputDirectory, resolvedFilePath) || !(await isFile(resolvedFilePath))) {
    throw new ProviderGenerationError('AICAT returned an invalid generated file path', diagnostics);
  }
  return resolvedFilePath;
}

function aicatImageParameters(options: GenerateOptions): {
  aspect_ratio?: string;
  image_size?: string;
  size?: string;
  quality?: string;
} {
  const hasDimensions = typeof options.width === 'number' && typeof options.height === 'number'
    && Number.isFinite(options.width) && Number.isFinite(options.height)
    && options.width > 0 && options.height > 0;
  const hasExplicitRatio = Boolean(options.aspectRatio?.trim());
  const hasExplicitScale = Boolean(options.imageSize || options.resolution);

  const geminiConfig = hasDimensions || hasExplicitRatio || hasExplicitScale
    ? geminiImageConfig({ ...options, model: 'gemini-3-pro-image' })
    : null;

  let size: string | undefined;
  if (hasDimensions || hasExplicitRatio) {
    let width = options.width;
    let height = options.height;
    if (!hasDimensions && options.aspectRatio) {
      const parsed = /^(\d{1,4}):(\d{1,4})$/.exec(options.aspectRatio.trim());
      if (parsed) {
        width = Number(parsed[1]);
        height = Number(parsed[2]);
      }
    }
    if (isGptImageModel(options.model)) {
      size = normalizeGptImageSize(width, height);
    } else if (hasDimensions) {
      size = `${Math.round(options.width!)}x${Math.round(options.height!)}`;
    }
  }

  let quality: string | undefined;
  if (typeof options.quality === 'string' && options.quality.trim()) {
    quality = isGptImageModel(options.model)
      ? gptImageQuality(options.quality, options.model)
      : options.quality.trim().toLowerCase();
  }

  return {
    ...(geminiConfig && (hasDimensions || hasExplicitRatio) ? { aspect_ratio: geminiConfig.aspectRatio } : {}),
    ...(geminiConfig?.imageSize && (hasDimensions || hasExplicitScale) ? { image_size: geminiConfig.imageSize } : {}),
    ...(size ? { size } : {}),
    ...(quality ? { quality } : {}),
  };
}

export class AicatImageEngine {
  private readonly dependencies: AicatImageEngineDependencies;

  constructor(dependencies: Partial<AicatImageEngineDependencies> = {}) {
    this.dependencies = {
      jobRoot: dependencies.jobRoot || configuredJobRoot(),
      processRunner: dependencies.processRunner || runProcess,
      resolveRuntime: dependencies.resolveRuntime || resolveRuntime,
    };
  }

  async probe(credentials: ProviderCredentials): Promise<GenerationDiagnostics> {
    const jobId = `probe-${randomUUID()}`;
    const result = await this.runBootstrap(jobId, { job_id: jobId, prompt: 'runtime probe' }, credentials, 30);
    const diagnostics = diagnosticsFromResult(result, jobId);
    if (
      diagnostics.module_version !== REQUIRED_ENGINE_VERSION
      || diagnostics.process_isolated !== true
      || diagnostics.isolation_bootstrap !== 'explicit_cli_main'
      || diagnostics.isolation_result_source !== 'result_file'
    ) {
      throw new ProviderGenerationError('AICAT image engine runtime probe failed', diagnostics);
    }
    if (!diagnostics.child_python_executable || !(await isFile(diagnostics.child_python_executable))) {
      throw new ProviderGenerationError('AICAT child Python executable could not be verified', diagnostics);
    }
    return diagnostics;
  }

  async generate(options: GenerateOptions, credentials: ProviderCredentials): Promise<GenerateResult> {
    const jobId = options.jobId?.trim() || randomUUID();
    const started = Date.now();
    const timeout = timeoutSeconds();
    let jobDirectory = '';

    if (!credentials.apiKey.trim()) {
      throw new ProviderGenerationError('AICAT_API_KEY is not configured', {
        job_id: jobId,
        error_type: 'missing_api_key',
        retryable: false,
      });
    }

    try {
      await fs.mkdir(this.dependencies.jobRoot, { recursive: true });
      jobDirectory = await fs.mkdtemp(path.join(this.dependencies.jobRoot, safeJobPrefix(jobId)));
      const inputDirectory = path.join(jobDirectory, 'input');
      const outputDirectory = path.join(jobDirectory, 'output');
      await Promise.all([
        fs.mkdir(inputDirectory, { recursive: true }),
        fs.mkdir(outputDirectory, { recursive: true }),
      ]);

      const referenceImagePaths: string[] = [];
      if (options.sourceImage) {
        const source = decodeSourceImage(options.sourceImage);
        const referencePath = path.join(inputDirectory, `reference_01.${source.extension}`);
        await fs.writeFile(referencePath, source.buffer, { flag: 'wx' });
        referenceImagePaths.push(path.resolve(referencePath));
      }

      const payload = {
        job_id: jobId,
        reference_image_paths: referenceImagePaths,
        prompt: applyImageStyle(options.prompt, options.style, options.negPrompt),
        save_dir: path.resolve(outputDirectory),
        output_name: 'generated.png',
        base_url: credentials.baseUrl?.trim() || DEFAULT_BASE_URL,
        model: options.model,
        transport: 'auto',
        timeout,
        retries: 0,
        ...aicatImageParameters(options),
        ...(options.seed !== undefined ? { seed: options.seed } : {}),
        optimize_references: true,
        max_reference_side: 2048,
        reference_quality: 90,
        overwrite: false,
      };
      options.onPhase?.('generate');
      const result = await this.runBootstrap(jobId, payload, credentials, timeout + 30, jobDirectory, options.signal);
      const diagnostics = diagnosticsFromResult(result, jobId);
      if (result.success !== true) {
        throw new ProviderGenerationError(
          diagnostics.message || 'AICAT image generation failed',
          diagnostics,
        );
      }

      const filePath = await validateSuccessfulResult(result, diagnostics, outputDirectory);
      const image = await fs.readFile(filePath);
      const mimeType = outputMimeType(filePath, image);
      return {
        imageUrl: `data:${mimeType};base64,${image.toString('base64')}`,
        mimeType,
        duration: Math.max(0, Math.round((diagnostics.elapsed_seconds ?? ((Date.now() - started) / 1000)) * 1000)),
        diagnostics,
      };
    } catch (error) {
      if (error instanceof ProviderGenerationError) throw error;
      throw new ProviderGenerationError(
        error instanceof Error ? error.message : 'AICAT image generation failed',
        {
          job_id: jobId,
          error_type: 'aicat_bridge_error',
          retryable: false,
          elapsed_seconds: (Date.now() - started) / 1000,
        },
      );
    } finally {
      if (jobDirectory) {
        await fs.rm(jobDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
          .catch(error => {
            logger.warn(`Failed to clean up AICAT job directory ${jobDirectory}:`, error);
          });
      }
    }
  }

  private async runBootstrap(
    jobId: string,
    payload: Record<string, unknown>,
    credentials: ProviderCredentials,
    timeout: number,
    existingJobDirectory?: string,
    signal?: AbortSignal,
  ): Promise<EngineResult> {
    const runtime = await this.dependencies.resolveRuntime();
    let jobDirectory = existingJobDirectory || '';
    const ownsDirectory = !jobDirectory;
    try {
      if (!jobDirectory) {
        await fs.mkdir(this.dependencies.jobRoot, { recursive: true });
        jobDirectory = await fs.mkdtemp(path.join(this.dependencies.jobRoot, safeJobPrefix(jobId)));
      }
      const inputPath = path.join(jobDirectory, 'job.json');
      const resultPath = path.join(jobDirectory, 'result.json');
      await fs.writeFile(inputPath, JSON.stringify(payload), { encoding: 'utf8', flag: 'wx' });
      const processResult = await this.dependencies.processRunner(
        runtime.python.executable,
        [
          ...runtime.python.prefixArgs,
          '-c',
          PYTHON_BOOTSTRAP,
          runtime.scriptPath,
          inputPath,
          resultPath,
        ],
        {
          cwd: path.dirname(runtime.scriptPath),
          env: buildAicatProcessEnv(credentials.apiKey),
          timeoutMs: timeout * 1000,
          signal,
        },
      );
      return await readEngineResult(resultPath, processResult);
    } finally {
      if (ownsDirectory && jobDirectory) {
        await fs.rm(jobDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
          .catch(error => {
            logger.warn(`Failed to clean up AICAT bootstrap job directory ${jobDirectory}:`, error);
          });
      }
    }
  }
}

export const aicatImageEngine = new AicatImageEngine();
