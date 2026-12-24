import { createHash } from 'node:crypto';
import type { BlobClient, ContainerClient } from '@azure/storage-blob';
import { AccessError } from './errors.js';
import { ensurePrivateBlobContainer } from './blob-container-access.js';
const uploadChunkBytes = 3 * 1024 * 1024;
interface BlobUploadPart {
  id: string;
  index: number;
  count: number;
  bytes: number;
}
export async function downloadExactBlob(blob: BlobClient, bytes: number) {
  const properties = await blob.getProperties();
  if (properties.contentLength !== bytes || !properties.etag)
    throw new AccessError(409, 'Stored file size changed.');
  const result = await blob.downloadToBuffer(0, bytes, {
    conditions: { ifMatch: properties.etag },
  });
  if (result.length !== bytes) throw new AccessError(409, 'Stored file size changed.');
  return result;
}

// Reads expose storage failures as unavailable content. Upload retries retain their conflict semantics.
export async function readStoredBlob(blob: BlobClient, bytes: number) {
  try {
    return await downloadExactBlob(blob, bytes);
  } catch (error) {
    if ((error as { statusCode?: number } | null)?.statusCode === 404)
      throw new AccessError(404, 'Stored file unavailable.');
    throw new AccessError(503, 'The complete stored file is unavailable.');
  }
}

export function existingBlobConflict(error: unknown) {
  const failure = error as { code?: string; statusCode?: number; details?: { errorCode?: string } };
  return (
    failure?.code === 'BlobAlreadyExists' ||
    failure?.details?.errorCode === 'BlobAlreadyExists' ||
    failure?.statusCode === 409 ||
    failure?.statusCode === 412
  );
}
/** Caller rechecks ownership, editable state and revision before every part and final commit. */
export async function assembleBlobUpload(
  container: ContainerClient,
  account: string,
  actor: string,
  target: string,
  revision: number,
  part: BlobUploadPart,
  data: Buffer,
  mime: string,
  name: string,
  maxBytes: number,
): Promise<Buffer | undefined> {
  if (
    part.bytes < 1 ||
    part.bytes > maxBytes ||
    part.count !== Math.ceil(part.bytes / uploadChunkBytes) ||
    !Number.isInteger(part.index) ||
    part.index < 0 ||
    part.index >= part.count ||
    data.length !== Math.min(uploadChunkBytes, part.bytes - part.index * uploadChunkBytes)
  )
    throw new AccessError(400, 'Invalid file size or incomplete upload part.');
  await ensurePrivateBlobContainer(container);
  const binding = createHash('sha256')
    .update(JSON.stringify([actor, target, revision, part.id, part.count, part.bytes, mime, name]))
    .digest('hex');
  const blob = container.getBlockBlobClient(`${account.toLowerCase()}/upload-parts/${binding}`);
  const blockId = (index: number) => Buffer.from(String(index).padStart(4, '0')).toString('base64');
  await blob.stageBlock(blockId(part.index), data, data.length);
  if (part.index !== part.count - 1) return;
  try {
    await blob.commitBlockList(
      Array.from({ length: part.count }, (_, i) => blockId(i)),
      {
        conditions: { ifNoneMatch: '*' },
        blobHTTPHeaders: {
          blobContentType: 'application/octet-stream',
          blobCacheControl: 'private, no-store',
        },
      },
    );
  } catch {
    const recovered = await downloadExactBlob(blob, part.bytes).catch(() => undefined);
    if (
      recovered?.length === part.bytes &&
      recovered.subarray(part.index * uploadChunkBytes).equals(data)
    )
      return recovered;
    throw new AccessError(
      409,
      'The complete upload was not confirmed. Start the file upload again.',
    );
  }
  const complete = await downloadExactBlob(blob, part.bytes);
  if (!complete.subarray(part.index * uploadChunkBytes).equals(data))
    throw new AccessError(409, 'The complete upload changed.');
  // Private staging objects are retained: cleanup remains dry-run only.
  return complete;
}
