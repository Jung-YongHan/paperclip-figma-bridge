import { randomBytes } from 'node:crypto';
import { accessSync, constants, existsSync, lstatSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { canonicalUrl } from './files.mjs';
import { queueLimits } from './queue.mjs';

const configFile = new URL('./local.config.json', import.meta.url);

function printToken() {
  const stat = lstatSync(configFile);
  if (!stat.isFile() || (process.platform !== 'win32' && ((stat.mode & 0o077) || stat.uid !== process.getuid())))
    throw Error('Check ownership and set chmod 600 local.config.json.');
  const { token } = JSON.parse(readFileSync(configFile, 'utf8'));
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw Error('Invalid token.');
  process.stdout.write(token);
}

async function setup() {
  if (process.argv.length === 3 && process.argv[2] === 'token') return printToken();
  const empty=process.argv.length===3&&process.argv[2]==='--empty';
  if (process.argv.length !== 2&&!empty) throw Error('Usage: node setup.mjs [token | --empty]');
  if (existsSync(configFile)) {
    console.log('Keeping the existing local configuration.');
    return;
  }

  const agyPath = process.env.AGY_PATH ?? join(homedir(), '.local', 'bin', 'agy');
  const port = process.env.BRIDGE_PORT ?? '8849';
  const model = process.env.AGY_MODEL || null;
  if (!/^\d{4,5}$/.test(port) || Number(port) < 1024 || Number(port) > 65535)
    throw Error('BRIDGE_PORT must be an integer from 1024 to 65535.');
  if (model && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(model))
    throw Error('Invalid AGY_MODEL. Use a model ID or omit it to use the CLI default.');
  try {
    if (!isAbsolute(agyPath) || !statSync(agyPath).isFile()) throw Error();
    accessSync(agyPath, constants.X_OK);
  } catch {
    throw Error('Antigravity CLI not found. Set AGY_PATH to the absolute path of the agy executable.');
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const fileUrl = empty?null:canonicalUrl((await rl.question('Dedicated test Figma Design file URL: ')).trim());
    const config = {
      version: 1, port: Number(port), token: randomBytes(32).toString('hex'),
      fileUrl, agyPath, model, ...queueLimits()
    };
    writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('Created local.config.json. Keep the token private. To copy it on macOS, run node setup.mjs token | pbcopy');
  } finally {
    rl.close();
  }
}

try {
  await setup();
} catch (error) {
  console.error(error instanceof SyntaxError || error.code ? 'Check local.config.json and its permissions.' : error.message);
  process.exitCode = 1;
}
