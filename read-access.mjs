// The bridge never accepts credentials over MCP. This CLI is for the local operator.
import { constants, closeSync, fstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const location = root => join(root, 'local.figma-read-token');
const valid = token => /^[!-~]{8,1024}$/.test(token);
export function readAccess(root) {
  let fd;
  try {
    fd = openSync(location(root), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const s = fstatSync(fd);
    if (!s.isFile() || s.size > 1025 || s.nlink !== 1 || (s.mode & 0o077) ||
        (process.getuid && s.uid !== process.getuid())) throw Error();
    const value = readFileSync(fd, 'utf8').trim();
    if (!valid(value)) throw Error();
    return value;
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw Error('Check permissions and contents of the private read token file.');
  } finally { if (fd !== undefined) closeSync(fd); }
}

export async function manage(root, argv, input) {
  const [cmd] = argv;
  if (argv.length !== 1 || !['status','set','clear'].includes(cmd))
    throw Error('Use node read-access.mjs status | set | clear. Pipe the token on stdin only.');
  const path = location(root);
  if (cmd === 'status') return readAccess(root) ? 'REST reads configured. Access not tested.' : 'MCP only.';
  if (cmd === 'clear') {
    try { unlinkSync(path); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    return 'MCP only. Revoke the token separately in Figma.';
  }
  if (input.isTTY) throw Error('Use a hidden prompt and pipe the token on stdin.');
  let value = '';
  for await (const chunk of input) {
    if (chunk.length + value.length > 1026) throw Error('Invalid token length.');
    value += chunk;
  }
  value = value.trim();
  if (!valid(value)) throw Error('Invalid token.');
  const tmp = path + '.' + randomUUID();
  try {
    writeFileSync(tmp, value + '\n', {flag:'wx', mode:0o600});
    renameSync(tmp, path);
  } finally { try { unlinkSync(tmp); } catch {} }
  return 'REST reads configured for registered targets. Access not tested.';
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { console.log(await manage(dirname(process.argv[1]),process.argv.slice(2),process.stdin)); }
  catch (e) { console.error(e.code ? 'Could not manage private read token.' : e.message); process.exitCode = 1; }
}
