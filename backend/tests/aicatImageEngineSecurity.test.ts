import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/utils/logger', () => ({ logger: { warn: vi.fn() } }));
import { AicatImageEngine, ProcessRunner } from '../src/services/aicatImageEngine';
import { GenerateOptions } from '../src/services/aiProviders/types';

let root: string;
let script: string;
const options: GenerateOptions = { prompt: '测试图像', model: 'gpt-image-2' };
const credentials = { apiKey: 'aicat-test-fixture', baseUrl: 'https://provider.example/v1' };
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function success(filePath: string) {
  return {
    success: true, file_path: filePath, module_version: '1.0.3', process_isolated: true,
    isolation_bootstrap: 'explicit_cli_main', isolation_result_source: 'result_file',
    child_python_executable: process.execPath,
  };
}

function engineWith(runner: ProcessRunner) {
  return new AicatImageEngine({
    jobRoot: root,
    resolveRuntime: async () => ({ python: { executable: process.execPath, prefixArgs: [] }, scriptPath: script }),
    processRunner: runner,
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'drawing-aicat-security-'));
  script = path.join(root, 'trusted-script.py');
  await writeFile(script, '# 仅供路径校验的测试文件');
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('AICAT本机运行时与临时目录的信任边界', () => {
  it('恶意任务ID仍留在mkdtemp目录，提示词只作为JSON数据而不进入固定bootstrap参数', async () => {
    const maliciousPrompt = '"; touch injected; $(arbitrary) & echo unsafe';
    const runner = vi.fn<ProcessRunner>(async (executable, args, processOptions) => {
      expect(executable).toBe(process.execPath);
      expect(args[0]).toBe('-c');
      expect(args[1]).not.toContain(maliciousPrompt);
      expect(args[2]).toBe(script);
      expect(processOptions.cwd).toBe(path.dirname(script));
      const inputPath = args[3];
      const resultPath = args[4];
      const job = path.dirname(inputPath);
      expect(path.dirname(job)).toBe(root);
      expect(path.basename(job)).toMatch(/^[a-zA-Z0-9_-]+$/);
      expect(path.basename(inputPath)).toBe('job.json');
      expect(path.dirname(resultPath)).toBe(job);
      const payload = JSON.parse(await readFile(inputPath, 'utf8'));
      expect(payload.prompt).toContain(maliciousPrompt);
      expect(path.relative(job, payload.save_dir)).toBe('output');
      expect(payload.output_name).toBe('generated.png');
      expect(payload.reference_image_paths).toHaveLength(1);
      expect(path.relative(job, payload.reference_image_paths[0])).toBe(path.join('input', 'reference_01.png'));
      expect(await readFile(payload.reference_image_paths[0])).toEqual(png);
      const output = path.join(payload.save_dir, payload.output_name);
      await writeFile(output, png);
      await writeFile(resultPath, JSON.stringify(success(output)));
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false };
    });
    const result = await engineWith(runner).generate({ ...options, jobId: '../../..\\outside;|', prompt: maliciousPrompt, sourceImage: `data:image/png;base64,${png.toString('base64')}` }, credentials);
    expect(result.imageUrl).toBe(`data:image/png;base64,${png.toString('base64')}`);
    expect(runner).toHaveBeenCalledOnce();
    expect(await readdir(root)).toEqual(['trusted-script.py']);
  });

  it('不接受输出目录外或同前缀旁路的文件，并清理失败任务的私有目录', async () => {
    const outside = path.join(root, 'outside.png');
    await writeFile(outside, png);
    for (const samePrefix of [false, true]) {
      const runner = vi.fn<ProcessRunner>(async (_executable, args) => {
        const payload = JSON.parse(await readFile(args[3], 'utf8'));
        const candidate = samePrefix ? `${payload.save_dir}-outside.png` : outside;
        if (samePrefix) await writeFile(candidate, png);
        await writeFile(args[4], JSON.stringify(success(candidate)));
        return { exitCode: 0, stdout: '', stderr: '', timedOut: false };
      });
      await expect(engineWith(runner).generate(options, credentials)).rejects.toThrow('invalid generated file path');
    }
    expect(await readFile(outside)).toEqual(png);
    expect((await readdir(root)).sort()).toEqual(['outside.png', 'trusted-script.py']);
  });

  it('拒绝将可疑data URI类型或路径拼入参考图文件名', async () => {
    const runner = vi.fn<ProcessRunner>();
    for (const sourceImage of ['data:image/../../escape;base64,YQ==', 'file:///private/image.png', 'data:text/html;base64,YQ==']) {
      await expect(engineWith(runner).generate({ ...options, sourceImage }, credentials)).rejects.toThrow('PNG, JPEG, WebP, or GIF data URI');
    }
    expect(runner).not.toHaveBeenCalled();
    expect(await readdir(root)).toEqual(['trusted-script.py']);
  });

  it('stdout不能替代权威结果文件，也不会留下临时JSON文件', async () => {
    const runner = vi.fn<ProcessRunner>(async () => ({ exitCode: 0, stdout: JSON.stringify(success(path.join(root, 'outside.png'))), stderr: '', timedOut: false }));
    await expect(engineWith(runner).generate(options, credentials)).rejects.toThrow('returned no result file');
    expect(await readdir(root)).toEqual(['trusted-script.py']);
  });

  it('forwards aspect_ratio, image_size, size, and quality to the Python job payload', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const runner = vi.fn<ProcessRunner>(async (_executable, args) => {
      const payload = JSON.parse(await readFile(args[3], 'utf8')) as Record<string, unknown>;
      seen.push(payload);
      const output = path.join(String(payload.save_dir), String(payload.output_name));
      await writeFile(output, png);
      await writeFile(args[4], JSON.stringify(success(output)));
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false };
    });

    await engineWith(runner).generate({
      prompt: '海报主图',
      model: 'nana-banana-2',
      width: 1536,
      height: 2048,
      aspectRatio: '3:4',
      resolution: '2k',
      quality: 'high',
    }, credentials);

    await engineWith(runner).generate({
      prompt: '海报主图',
      model: 'gpt-image-2',
      width: 1536,
      height: 2048,
      quality: 'hd',
    }, credentials);

    await engineWith(runner).generate({ prompt: '竖版海报', model: 'gpt-image-2', aspectRatio: '4:5' }, credentials);
    expect(seen[2]).toMatchObject({ size: '1024x1280', aspect_ratio: '4:5' });
    expect(seen[0]).toMatchObject({
      model: 'nana-banana-2',
      aspect_ratio: '3:4',
      image_size: '2K',
      size: '1536x2048',
      quality: 'high',
    });
    expect(seen[1]).toMatchObject({
      model: 'gpt-image-2',
      aspect_ratio: '3:4',
      image_size: '2K',
      size: '1536x2048',
      quality: 'high',
    });
  });
});
