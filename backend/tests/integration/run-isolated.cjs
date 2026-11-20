'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { verificationEnvironment } = require('./verification-environment.cjs');

const backend = path.resolve(__dirname, '../..');
function main() {
  const environment = verificationEnvironment();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tuhui-agent-integration-'));
  const source = process.env.AGENT_VERIFY_REPORT_DIR;
  const parent = source ? path.resolve(source) : root;
  if (!fs.statSync(parent).isDirectory()) throw new Error('集成报告父目录必须预先存在');
  const output = fs.mkdtempSync(path.join(parent, 'tuhui-agent-integration-report-'));
  environment.AGENT_VERIFY_REPORT = path.join(output, 'stage-c-integration.json');
  environment.CHAT_ATTACHMENT_DIR = path.join(root, 'attachments');
  environment.UPLOAD_DIR = path.join(root, 'uploads');
  environment.VIDEO_UPLOAD_DIR = path.join(root, 'videos');
  for (const name of ['attachments', 'uploads', 'videos']) fs.mkdirSync(path.join(root, name));
  for (const script of ['agent-runtime.cjs', 'agent-workflow.cjs', 'optimization-postgres.cjs', 'architecture-runtime.cjs']) {
    const target = path.join(__dirname, script);
    if (!fs.existsSync(target)) throw new Error(`缺少必需集成验收入口 ${script}`);
    const result = spawnSync(process.execPath, [target], { cwd: backend, env: environment, stdio: 'inherit' });
    if (result.error || result.status !== 0) throw new Error(`隔离集成 ${script} 失败，退出码 ${result.status}`);
    console.log(JSON.stringify({ script, exitCode: result.status }));
  }
  console.log('隔离 PostgreSQL/Redis/fixture 集成通过；报告及本次临时媒体保留于:', output, root);
}
if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
