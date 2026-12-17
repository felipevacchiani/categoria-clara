// Hook PreToolUse de Claude Code para Categoría Clara.
// - git commit / git push: bloquea si lo staged contiene algo que parezca un secreto.
// - git push: corre `npm test` y bloquea si falla (push a main = producción).
// Para bloquear sale con código 2; el motivo va por stderr y Claude lo lee.
import { execSync } from 'node:child_process';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const cmd = (() => { try { return JSON.parse(raw)?.tool_input?.command ?? ''; } catch { return ''; } })();

const isCommit = /\bgit\s+commit\b/.test(cmd);
const isPush = /\bgit\s+push\b/.test(cmd);
if (!isCommit && !isPush) process.exit(0);

const block = (msg) => { process.stderr.write(msg + '\n'); process.exit(2); };
const sh = (c) => execSync(c, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// 1. Secretos en el repo público
const forbiddenFiles = /(^|\/)(\.env|release\.json)$|\.sqlite(-wal|-shm)?$/;
const secretPattern = /APP_USR-[0-9a-f-]{10,}|TEST-[0-9]{10,}-|\bre_[A-Za-z0-9_]{20,}|DATA_KEY=[0-9a-f]{32,}|MP_ACCESS_TOKEN=\S+|MP_WEBHOOK_SECRET=\S+|RESEND_KEY=\S+/;
const range = isPush ? '@{upstream}..HEAD' : '--cached';
const scope = "-- . ':(exclude).claude/hooks'"; // el propio hook contiene los patrones
let files = '', diff = '';
try {
  files = sh(`git diff ${range} --name-only`);
  diff = sh(`git diff ${range} -U0 ${scope}`);
} catch {
  // Rama sin upstream: revisa el último commit
  try { files = sh('git diff HEAD~1..HEAD --name-only'); diff = sh(`git diff HEAD~1..HEAD -U0 ${scope}`); } catch {}
}
const badFile = files.split('\n').find((f) => forbiddenFiles.test(f.trim()));
if (badFile) block(`Bloqueado: ${badFile} no puede subirse (el repo es público). Sacalo con git restore --staged.`);
const addedLines = diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++'));
if (addedLines.some((l) => secretPattern.test(l))) {
  block('Bloqueado: el cambio contiene algo que parece una clave o un token. El repo es público: sacalo y usá variables de entorno.');
}

// 2. Tests antes de push
if (isPush) {
  try { sh('npm test'); }
  catch (e) { block('Bloqueado: npm test falla. El servidor tampoco publicaría. Salida:\n' + String(e.stdout ?? '').slice(-3000)); }
}
process.exit(0);
