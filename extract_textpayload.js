#!/usr/bin/env node
/*
  Extrae `timestamp` y `textPayload` de logs exportados de Google (JSON array o NDJSON).
  Modo archivo/STDIN: imprime a stdout: "<timestamp><SEP><textPayload>" por línea.
  Modo carpeta: procesa todos los *.json/*.ndjson y escribe <basename>.tsv en la carpeta (o en --out-dir).
*/

const fs = require('fs');
const path = require('path');

const ANSI_RE = /\x1B\[[0-?]*[ -\/]*[@-~]/g;

function unescapeSep(s) {
  return s
    .replace(/\\t/g, '\t')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r');
}

function parseArgs(argv) {
  const args = {
    input: '-',
    timestampField: 'timestamp',
    fallbackTimestamp: 'receiveTimestamp',
    stripAnsi: false,
    escapeNewlines: true,
    sep: '\t',
    outDir: null,
    toStdout: false,
  };

  const positionals = [];
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      args.help = true;
      continue;
    }
    if (a === '--strip-ansi') { args.stripAnsi = true; continue; }
    if (a === '--no-escape-newlines') { args.escapeNewlines = false; continue; }
    if (a === '--timestamp-field') { args.timestampField = argv[++i] ?? args.timestampField; continue; }
    if (a === '--fallback-timestamp') { args.fallbackTimestamp = argv[++i] ?? args.fallbackTimestamp; continue; }
    if (a === '--sep') { args.sep = unescapeSep(argv[++i] ?? args.sep); continue; }
    if (a.startsWith('--sep=')) { args.sep = unescapeSep(a.slice(6)); continue; }
    if (a.startsWith('--timestamp-field=')) { args.timestampField = a.split('=')[1]; continue; }
    if (a.startsWith('--fallback-timestamp=')) { args.fallbackTimestamp = a.split('=')[1]; continue; }
    if (a === '--out-dir') { args.outDir = argv[++i] ?? null; continue; }
    if (a.startsWith('--out-dir=')) { args.outDir = a.split('=')[1]; continue; }
    if (a === '--stdout') { args.toStdout = true; continue; }
    if (a.startsWith('-')) { continue; }
    positionals.push(a);
  }
  if (positionals.length > 0) args.input = positionals[0];
  return args;
}

function usage() {
  console.error(`Uso: node ${path.basename(process.argv[1])} [archivo|carpeta|-]
  --timestamp-field <campo>        Campo principal de tiempo (default: timestamp)
  --fallback-timestamp <campo>     Campo de respaldo si falta (default: receiveTimestamp)
  --strip-ansi                     Quita códigos ANSI del textPayload
  --no-escape-newlines             No escapa \n/\r en el textPayload
  --sep <S>                        Separador (default: TAB). Acepta \\t, \\n, \\r
  --out-dir <dir>                  (Modo carpeta) Directorio de salida para .tsv (default: la misma carpeta)
  --stdout                         (Modo carpeta) Imprime todo a stdout en lugar de generar archivos
`);
}

function sanitizeText(text, { stripAnsi, escapeNewlines }) {
  if (typeof text !== 'string') text = String(text ?? '');
  if (stripAnsi) text = text.replace(ANSI_RE, '');
  if (escapeNewlines) text = text.replace(/\n/g, '\\n').replace(/\r/g, '\\r');
  return text;
}

function processEntries(entries, opts) {
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    if (!Object.prototype.hasOwnProperty.call(entry, 'textPayload')) continue;
    const ts = entry[opts.timestampField] || entry[opts.fallbackTimestamp] || '';
    const text = sanitizeText(entry.textPayload, opts);
    process.stdout.write(`${ts}${opts.sep}${text}\n`);
  }
}

function isLikelyJSONArray(text) {
  // Check first non-whitespace char
  const m = /\S/.exec(text);
  return m && text[m.index] === '[';
}

async function readAll(stream) {
  return new Promise((resolve, reject) => {
    let data = '';
    stream.setEncoding('utf8');
    stream.on('data', chunk => { data += chunk; });
    stream.on('end', () => resolve(data));
    stream.on('error', reject);
  });
}

async function main() {
  const opts = parseArgs(process.argv);
  if (opts.help) {
    usage();
    return 0;
  }

  // If input is a directory, batch process
  if (opts.input !== '-' && fs.existsSync(opts.input) && fs.statSync(opts.input).isDirectory()) {
    const dir = opts.input;
    const outDir = opts.outDir ? opts.outDir : dir;
    if (!opts.toStdout && !fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (ext !== '.json' && ext !== '.ndjson') continue;
      const inPath = path.join(dir, ent.name);

      const inputStream = fs.createReadStream(inPath, 'utf8');
      const content = await readAll(inputStream);
      const chunks = [];
      const collect = (line) => chunks.push(line);
      const oldWrite = process.stdout.write;
      try {
        // Temporarily capture output for per-file writing
        process.stdout.write = (str) => { collect(str); return true; };

        if (!content.trim()) continue;
        let handled = false;
        try {
          if (isLikelyJSONArray(content)) {
            const arr = JSON.parse(content);
            if (Array.isArray(arr)) { processEntries(arr, opts); handled = true; }
          }
        } catch (_) { /* fallthrough */ }
        if (!handled) {
          const lines = content.split(/\r?\n/);
          for (const line of lines) {
            if (!line.trim()) continue;
            try { processEntries([JSON.parse(line)], opts); } catch (_) { /* ignore */ }
          }
        }
      } finally {
        process.stdout.write = oldWrite;
      }

      if (opts.toStdout) {
        // When printing to stdout in dir mode, prefix file name for clarity
        if (chunks.length) {
          process.stdout.write(`# ${ent.name}\n`);
          for (const c of chunks) process.stdout.write(c);
        }
      } else {
        const base = path.basename(ent.name, path.extname(ent.name));
        const outPath = path.join(outDir, `${base}.tsv`);
        fs.writeFileSync(outPath, chunks.join(''));
      }
    }
    return 0;
  }

  // Single file or stdin mode
  const inputStream = opts.input === '-' ? process.stdin : fs.createReadStream(opts.input, 'utf8');
  const content = await readAll(inputStream);
  if (!content.trim()) return 0;
  try {
    if (isLikelyJSONArray(content)) {
      const arr = JSON.parse(content);
      if (Array.isArray(arr)) processEntries(arr, opts);
      return 0;
    }
  } catch (_) { /* NDJSON fallback */ }
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) continue;
    try { processEntries([JSON.parse(line)], opts); } catch (_) { /* ignore */ }
  }
  return 0;
}

main().catch(err => {
  console.error('Error:', err && err.message ? err.message : err);
  process.exit(1);
});
