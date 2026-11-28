import { checkBackup, requireSystemBackup, systemBackupPath } from './backup-store.js';
import { backupReader, copyVerified } from './storage.js';
export async function updateBackup(
  reader,
  root,
  current,
  onProgress = () => {},
  { systemBackupSource } = {},
) {
  if (!root) throw Error('Select the authorised backup folder to continue.');
  if (current && !current.skipped) {
    const checked = await checkBackup(reader, current, { onProgress });
    if (checked.usable) {
      if (systemBackupSource)
        await retainSystemBackup(reader, systemBackupSource, current, onProgress);
      return current;
    }
  }
  if (current?.skipped) throw Error('A full backup is required for this trial.');
  const next = await backupReader(reader, root, onProgress, {
    previous: current,
  });
  if (systemBackupSource) {
    await retainSystemBackup(reader, systemBackupSource, next, onProgress);
  } else if (current) {
    let expected;
    try {
      expected = await requireSystemBackup(reader, current);
    } catch {}
    if (expected) {
      await copyVerified(
        current.directory,
        next.directory,
        'privileged/' + (await systemBackupPath(reader)),
        onProgress,
      );
      next.systemHash = await requireSystemBackup(reader, next);
    }
  }
  return next;
}

async function retainSystemBackup(reader, source, target, onProgress) {
  try {
    target.systemHash = await requireSystemBackup(reader, target);
    return;
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
  }
  // The source is a previous backup whose signed installation matched this reader.
  // Check the acknowledged archive again immediately before copying it.
  await requireSystemBackup(reader, source);
  await copyVerified(
    source.directory,
    target.directory,
    'privileged/' + (await systemBackupPath(reader)),
    onProgress,
  );
  target.systemHash = await requireSystemBackup(reader, target);
}
