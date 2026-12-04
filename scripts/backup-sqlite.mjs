import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_RETENTION_DAYS = 4;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const BACKUP_FILE_PATTERN = /^pairmyapp-.*\.db$/;

function parseArgs(argv) {
  const options = {
    dbPath: process.env.DB_PATH ?? './data/pairmyapp.db',
    outDir: process.env.BACKUP_DIR ?? './backups',
    retentionDays: Number(process.env.BACKUP_RETENTION_DAYS ?? DEFAULT_RETENTION_DAYS),
    pruneOnly: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--db' && argv[i + 1]) {
      options.dbPath = argv[i + 1];
      i += 1;
    } else if (arg === '--out' && argv[i + 1]) {
      options.outDir = argv[i + 1];
      i += 1;
    } else if (arg === '--retention-days' && argv[i + 1]) {
      options.retentionDays = Number(argv[i + 1]);
      i += 1;
    } else if (arg === '--prune-only') {
      options.pruneOnly = true;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }

  if (!Number.isFinite(options.retentionDays) || options.retentionDays < 1) {
    throw new Error(`Invalid retention-days value: ${options.retentionDays}`);
  }

  return options;
}

function formatTimestamp(date) {
  return date.toISOString().replace(/[:.]/g, '-');
}

function pruneOldBackups(outDir, retentionDays, keepFileName) {
  const cutoffMs = Date.now() - retentionDays * MS_PER_DAY;
  const pruned = [];

  for (const entry of fs.readdirSync(outDir, { withFileTypes: true })) {
    if (!entry.isFile() || !BACKUP_FILE_PATTERN.test(entry.name)) {
      continue;
    }
    if (keepFileName && entry.name === keepFileName) {
      continue;
    }

    const fullPath = path.join(outDir, entry.name);
    const stat = fs.statSync(fullPath);
    if (stat.mtimeMs < cutoffMs) {
      fs.unlinkSync(fullPath);
      pruned.push(entry.name);
    }
  }

  return pruned;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  fs.mkdirSync(options.outDir, { recursive: true });

  if (options.pruneOnly) {
    const pruned = pruneOldBackups(options.outDir, options.retentionDays, undefined);
    console.log(JSON.stringify({ event: 'backup_pruned', pruned }));
    return;
  }

  if (!fs.existsSync(options.dbPath)) {
    throw new Error(`Source SQLite database not found: ${options.dbPath}`);
  }

  const baseName = `pairmyapp-${formatTimestamp(new Date())}`;
  let fileName = `${baseName}.db`;
  if (fs.existsSync(path.join(options.outDir, fileName))) {
    fileName = `${baseName}-${process.pid}.db`;
  }
  const finalPath = path.join(options.outDir, fileName);
  const tempPath = `${finalPath}.tmp-${process.pid}`;

  const { default: Database } = await import('better-sqlite3');
  const db = new Database(options.dbPath, { fileMustExist: true });
  try {
    await db.backup(tempPath);
  } catch (error) {
    if (fs.existsSync(tempPath)) {
      fs.rmSync(tempPath, { force: true });
    }
    throw error;
  } finally {
    db.close();
  }

  fs.renameSync(tempPath, finalPath);

  const pruned = pruneOldBackups(options.outDir, options.retentionDays, fileName);
  console.log(
    JSON.stringify({
      event: 'backup_completed',
      backupFile: finalPath,
      retentionDays: options.retentionDays,
      pruned,
    }),
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
