'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const compiler = ['Framework64', 'Framework'].map(framework => path.join(
  process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', framework, 'v4.0.30319', 'csc.exe'
)).find(candidate => fs.existsSync(candidate));
assert.ok(compiler, 'Windows .NET Framework C# compiler required');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'unipus-quota-host-test-'));
const extensionId = 'a'.repeat(32);
const origin = 'chrome-extension://' + extensionId + '/';
const workspaceId = 'llm-demo';
const model = 'qwen-audio-3.1-tts-flash';
const request = { action: 'queryFreeQuota', model, regionId: 'cn-beijing', workspaceId };
const host = path.join(temp, 'BailianQuotaHost.exe');
const cli = path.join(temp, 'bl.exe');

function compile(output, source, references = []) {
  const result = spawnSync(compiler, ['/nologo', '/target:exe', '/out:' + output, ...references, source],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(result.status, 0, result.error || result.stdout + result.stderr);
}

function write(name, content) {
  fs.writeFileSync(path.join(temp, name), content);
}

function frame(json) {
  const payload = Buffer.from(json, 'utf8');
  const size = Buffer.alloc(4);
  size.writeUInt32LE(payload.length);
  return Buffer.concat([size, payload]);
}

function call(input = frame(JSON.stringify(request)), sender = origin) {
  const reply = spawnSync(host, [sender], {
    input, timeout: 10000, windowsHide: true,
    env: { ...process.env, BAILIAN_API_KEY: 'fixture-private', DASHSCOPE_API_KEY: 'fixture-private' }
  });
  assert.equal(reply.status, 0, reply.error || reply.stderr.toString());
  assert.equal(reply.stderr.length, 0);
  assert.ok(reply.stdout.length > 4);
  assert.equal(reply.stdout.readUInt32LE(0), reply.stdout.length - 4);
  assert.equal(reply.stdout.includes('fixture-private'), false);
  return JSON.parse(reply.stdout.subarray(4).toString('utf8'));
}

try {
  const stub = path.join(temp, 'Fixture.cs');
  const source = [
    'using System;',
    'using System.IO;',
    'public static class Fixture {',
    '  public static int Main(string[] args) {',
    '    Console.Error.WriteLine("fixture-private");',
    '    if (Environment.GetEnvironmentVariable("BAILIAN_API_KEY") != null ||',
    '        Environment.GetEnvironmentVariable("DASHSCOPE_API_KEY") != null) return 2;',
    '    string flags = " --config default --console-region cn-beijing --console-site domestic --output json";',
    '    string command = String.Join(" ", args);',
    '    if (File.Exists("require-login.txt")) return 3;',
    '    if (command == "workspace list" + flags) {',
    '      Console.Write(File.ReadAllText("workspace.json"));',
    '      return 0;',
    '    }',
    '    if (command == "usage free --all --model qwen-audio-3.1-tts-flash --workspace-id llm-demo" + flags ||',
    '        command == "usage free --all --model cosyvoice-v3.5-flash --workspace-id llm-demo" + flags) {',
    '      File.AppendAllText("queried.txt", "yes\\n");',
    '      Console.Write(File.ReadAllText("quota.json"));',
    '      return 0;',
    '    }',
    '    return 2;',
    '  }',
    '}'
  ].join('\n');
  fs.writeFileSync(stub, source);
  compile(cli, stub);
  compile(host, path.join(__dirname, 'BailianQuotaHost.cs'), ['/reference:System.Web.Extensions.dll']);
  write('settings.json', JSON.stringify({ extensionId, executable: cli, script: '', profile: 'default' }));
  write('workspace.json', JSON.stringify([{ workspaceId, name: 'Demo', default: true }]));
  write('quota.json', JSON.stringify([{
    model, type: 'Audio', remaining: 0, total: 1000000, expires: '2031-07-10', autoStop: true,
    other: 'fixture-private'
  }]));
  const zero = call();
  assert.deepEqual(zero.quota, { remaining: 0, total: 1000000, unit: 'tokens', expiresAt: '2031-07-10', autoStop: true });
  assert.ok(zero.ok && Math.abs(Date.now() - zero.checkedAt) < 5000);

  write('quota.json', JSON.stringify([{ model, remaining: 234, total: 1000, expires: '2031-07-10', remainingPercent: null }]));
  assert.deepEqual(call().quota, { remaining: 234, total: 1000, unit: 'tokens', expiresAt: '2031-07-10', autoStop: null, expired: true });
  write('quota.json', JSON.stringify([{ model, remaining: 0, total: 1000, expires: '2031-07-10', remainingPercent: 0 }]));
  assert.equal(call().quota.expired, undefined);

  const cosy = 'cosyvoice-v3.5-flash';
  write('quota.json', JSON.stringify([{ model: cosy, remaining: 27, total: 10000, expires: null, autoStop: 'unsupported' }]));
  const characters = call(frame(JSON.stringify({ ...request, model: cosy })));
  assert.deepEqual(characters.quota, { remaining: 27, total: 10000, unit: 'characters', expiresAt: null, autoStop: null });
  assert.equal(call().quota, null);
  write('quota.json', JSON.stringify([{ model, remaining: null, total: null, expires: null }]));
  assert.equal(call().quota, null);
  write('quota.json', JSON.stringify([{ model, remaining: '0', total: 1000, expires: '2031-07-10' }]));
  assert.deepEqual(call(), { ok: false, code: 'QUOTA_UNAVAILABLE' });
  write('quota.json', JSON.stringify([{ model, remaining: 0, total: 1000, expires: '2031-02-30' }]));
  assert.deepEqual(call(), { ok: false, code: 'QUOTA_UNAVAILABLE' });
  write('quota.json', '{"notTheCliShape":1}');
  assert.deepEqual(call(), { ok: false, code: 'QUOTA_UNAVAILABLE' });

  const previousQueries = fs.readFileSync(path.join(temp, 'queried.txt'), 'utf8');
  write('workspace.json', JSON.stringify([{ workspaceId: 'llm-unrelated' }]));
  assert.deepEqual(call(), { ok: false, code: 'WORKSPACE_MISMATCH' });
  assert.deepEqual(call(frame(JSON.stringify({ ...request, action: 'usage freetier --off' }))), { ok: false, code: 'INVALID_REQUEST' });
  assert.deepEqual(call(frame(JSON.stringify({ ...request, model: 'qwen-audio-3.1-tts-flash --dry-run' }))), { ok: false, code: 'INVALID_REQUEST' });
  assert.deepEqual(call(frame(JSON.stringify({ ...request, regionId: 'ap-southeast-1' }))), { ok: false, code: 'UNSUPPORTED_REGION' });
  assert.deepEqual(call(frame(JSON.stringify(request)), 'chrome-extension://' + 'b'.repeat(32) + '/'), { ok: false, code: 'INVALID_REQUEST' });
  assert.deepEqual(call(frame('x'.repeat(4097))), { ok: false, code: 'INVALID_REQUEST' });
  assert.deepEqual(call(frame('{broken')), { ok: false, code: 'INVALID_REQUEST' });
  assert.equal(fs.readFileSync(path.join(temp, 'queried.txt'), 'utf8'), previousQueries);

  write('require-login.txt', '');
  assert.deepEqual(call(), { ok: false, code: 'CONSOLE_LOGIN_REQUIRED' });
  fs.unlinkSync(cli);
  assert.deepEqual(call(), { ok: false, code: 'CLI_NOT_FOUND' });
  process.stdout.write('Quota host: Windows IPC, trusted caller, fixed CLI commands, workspace checks, and quota units passed\n');
} finally {
  for (const child of fs.readdirSync(temp)) fs.unlinkSync(path.join(temp, child));
  fs.rmdirSync(temp);
}
