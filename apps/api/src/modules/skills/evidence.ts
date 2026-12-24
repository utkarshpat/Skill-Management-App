import sql from 'mssql';
import sharp from 'sharp';
import { UnsupportedPdfContentError, validateCertificateDocument } from './certificate-document.js';
import { BlobServiceClient } from '@azure/storage-blob';
import { withRuntimeDatabase } from '../../shared/database.js';
import { AccessError } from '../../shared/errors.js';
import { assembleUpload, type UploadChunk } from './upload-chunks.js';
import {
  PrivateFileStorage,
  contentDigest,
  uploadReceiptId,
  privateStorageConfig,
  type PrivateStorageConfig,
} from '../../shared/private-files.js';
import {
  downloadExactBlob,
  existingBlobConflict,
  readStoredBlob,
} from '../../shared/blob-upload.js';
interface EvidenceItem {
  id: string;
  blobName: string;
  bytes: number;
  width?: number | null;
  height?: number | null;
  mimeType?: string;
  fileName?: string;
}
export interface EvidenceState {
  revision: number;
  canUpload: boolean;
  items: EvidenceItem[];
}
export interface EvidenceStore {
  read(actor: string, claim: string): Promise<EvidenceState>;
  upload(
    actor: string,
    claim: string,
    revision: number,
    data: Buffer,
    file?: { mimeType: string; fileName: string },
  ): Promise<EvidenceState>;
  image(actor: string, claim: string, id: string): Promise<Buffer>;
  uploadPart?(
    actor: string,
    claim: string,
    revision: number,
    data: Buffer,
    file: { mimeType: string; fileName: string },
    part: UploadChunk,
  ): Promise<EvidenceState | { pending: true }>;
  remove?(actor: string, claim: string, revision: number): Promise<EvidenceState>;
}
const skillWebpLimit = 1024 * 1024;

async function prepareImage(source: Buffer, maxBytes: number, expectedFormat?: string) {
  let result;
  try {
    const image = sharp(source, { limitInputPixels: 16000000, animated: false, failOn: 'warning' }),
      metadata = await image.metadata();
    if (
      !['jpeg', 'png', 'webp'].includes(metadata.format ?? '') ||
      (expectedFormat && metadata.format !== expectedFormat) ||
      (metadata.pages ?? 1) > 1
    )
      throw Error();
    const encode = (size: number, quality: number, alphaQuality = 100) =>
      image
        .clone()
        .rotate()
        .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
        .webp({ quality, alphaQuality, effort: 4 })
        .toBuffer({ resolveWithObject: true });
    result = await encode(1920, 80);
    if (result.data.length > maxBytes) result = await encode(1920, 65, 85);
    if (result.data.length > maxBytes) result = await encode(1440, 65, 85);
  } catch {
    throw new AccessError(400, 'Choose a valid, single-frame JPEG, PNG or WebP image.');
  }
  if (result.data.length > maxBytes)
    throw new AccessError(
      413,
      `The compressed image exceeds ${maxBytes / 1024 / 1024} MB. Choose a smaller image.`,
    );
  return { data: result.data, width: result.info.width, height: result.info.height };
}

export async function compressEvidence(data: Buffer) {
  if (!data.length || data.length > skillWebpLimit)
    throw new AccessError(413, 'Compressed image must be under 1 MB.');
  return prepareImage(data, skillWebpLimit);
}

const certificateTypes: Record<string, { extension: string; image: boolean }> = {
  'image/jpeg': { extension: 'jpg', image: true },
  'image/png': { extension: 'png', image: true },
  'image/webp': { extension: 'webp', image: true },
  'application/pdf': { extension: 'pdf', image: false },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    extension: 'docx',
    image: false,
  },
  'text/plain': { extension: 'txt', image: false },
};

function safeCertificateName(value: string, extension: string) {
  const clean = value
    .normalize('NFKC')
    .replace(/[\\/\u0000-\u001f\u007f]/g, '_')
    .replace(/[^\p{L}\p{N} ._()-]/gu, '_')
    .trim()
    .slice(0, 240);
  const stem = clean.replace(/\.[^.]*$/, '').trim() || 'certificate';
  return `${stem}.${extension}`;
}

async function prepareFile(
  source: Buffer,
  mimeType: string,
  fileName: string,
  maxBytes: number,
  maxImageBytes = maxBytes,
) {
  const kind = certificateTypes[mimeType];
  if (!kind || !source.length || source.length > maxBytes)
    throw new AccessError(400, `Choose a supported file up to ${maxBytes / 1024 / 1024} MB.`);
  let data = source,
    storedType = mimeType,
    storedName = safeCertificateName(fileName, kind.extension),
    width: number | null = null,
    height: number | null = null;
  if (kind.image) {
    ({ data, width, height } = await prepareImage(source, maxImageBytes, mimeType.slice(6)));
    storedType = 'image/webp';
    storedName = safeCertificateName(fileName, 'webp');
  } else if (mimeType === 'application/pdf') {
    try {
      await validateCertificateDocument(source, mimeType);
    } catch (error) {
      if (error instanceof UnsupportedPdfContentError) throw new AccessError(400, error.message);
      if (error instanceof AccessError) throw error;
      throw new AccessError(400, 'This file is not a valid, readable PDF.');
    }
  } else if (mimeType === 'text/plain') {
    try {
      if (source.includes(0)) throw Error();
      new TextDecoder('utf-8', { fatal: true }).decode(source);
    } catch {
      throw new AccessError(400, 'Text certificates must be valid UTF-8.');
    }
  } else {
    try {
      await validateCertificateDocument(source, mimeType);
    } catch (error) {
      if (error instanceof AccessError) throw error;
      throw new AccessError(400, 'This file is not a valid DOCX document.');
    }
  }
  return { data, mimeType: storedType, fileName: storedName, width, height };
}
export const prepareCertificateFile = (source: Buffer, mimeType: string, fileName: string) =>
  prepareFile(source, mimeType, fileName, 5 * 1024 * 1024);
export async function prepareSkillEvidence(source: Buffer, mimeType: string, fileName: string) {
  if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(mimeType))
    throw new AccessError(400, 'Choose PDF, JPEG, PNG or WebP evidence up to 10 MB.');
  // SkillEvidence enforces a separate 1 MB limit for stored WebP images.
  return prepareFile(source, mimeType, fileName, 10 * 1024 * 1024, skillWebpLimit);
}
async function prepareEvidenceAttachment(
  kind: 'skill' | 'certification',
  data: Buffer,
  file?: { mimeType: string; fileName: string },
) {
  if (kind === 'certification')
    return prepareCertificateFile(data, file?.mimeType ?? '', file?.fileName ?? 'certificate');
  if (file) return prepareSkillEvidence(data, file.mimeType, file.fileName);
  return { ...(await compressEvidence(data)), mimeType: 'image/webp', fileName: 'evidence.webp' };
}

export class SqlBlobEvidenceStore implements EvidenceStore {
  private container;
  constructor(
    private account: string,
    connection?: string,
    container?: string,
    private kind: 'skill' | 'certification' = 'skill',
  ) {
    this.container =
      connection && container
        ? BlobServiceClient.fromConnectionString(connection).getContainerClient(container)
        : undefined!;
  }
  protected async run(
    actor: string,
    claim: string,
    operation = 'READ',
    revision?: number,
    item?: EvidenceItem,
  ): Promise<EvidenceState> {
    try {
      return await withRuntimeDatabase(async pool => {
        const request = pool
          .request()
          .input('account_id', sql.UniqueIdentifier, this.account)
          .input('actor_id', sql.UniqueIdentifier, actor)
          .input('claim_id', sql.UniqueIdentifier, claim)
          .input('operation', sql.VarChar(8), operation)
          .input('expected_revision', sql.Int, revision ?? null)
          .input('evidence_id', sql.UniqueIdentifier, item?.id ?? null)
          .input('blob_name', sql.VarChar(160), item?.blobName ?? null)
          .input('bytes', sql.Int, item?.bytes ?? null)
          .input('width', sql.Int, item?.width ?? null)
          .input('height', sql.Int, item?.height ?? null);
        if (this.kind === 'certification' || item?.mimeType)
          request
            .input('mime_type', sql.VarChar(100), item?.mimeType ?? null)
            .input('file_name', sql.NVarChar(255), item?.fileName ?? null);
        const result = await request.execute(
          this.kind === 'certification' ? 'dbo.CertificationImage' : 'dbo.SkillEvidence',
        );
        const sets = result.recordsets as unknown as [
          sql.IRecordSet<{ revision: number; canUpload: boolean }>,
          sql.IRecordSet<EvidenceItem>,
        ];
        return { ...sets[0][0], items: sets[1].map(i => ({ ...i, id: i.id.toLowerCase() })) };
      });
    } catch (e) {
      const number = (e as { number?: number }).number;
      if ([2812, 208, 207, 8144, 201].includes(number ?? 0))
        throw new AccessError(
          503,
          'Evidence storage schema is unavailable. Apply the required migration.',
        );
      if (number === 51003) throw new AccessError(403, 'Evidence access is unavailable.');
      if (number === 51009) throw new AccessError(409, 'Claim changed. Refresh before uploading.');
      if (number === 51004) throw new AccessError(404, 'Evidence unavailable.');
      if (number === 51000 || number === 547)
        throw new AccessError(400, 'File limit reached or invalid evidence.');
      throw e;
    }
  }
  read(actor: string, claim: string) {
    return this.run(actor, claim);
  }
  protected async checkUpload(actor: string, claim: string, revision: number, receipt?: string) {
    try {
      await this.run(actor, claim, 'CHECK', revision);
    } catch (error) {
      if (receipt && error instanceof AccessError && error.status === 409) {
        const current = await this.read(actor, claim);
        if (current.items.some(item => item.id === receipt)) return current;
      }
      throw error;
    }
  }
  async uploadPart(
    actor: string,
    claim: string,
    revision: number,
    data: Buffer,
    file: { mimeType: string; fileName: string },
    part: UploadChunk,
  ) {
    const receipt = uploadReceiptId(
      [this.account.toLowerCase(), this.kind, actor, claim, revision],
      part,
      data,
      file.mimeType,
      file.fileName,
    );
    const recovered = await this.checkUpload(
      actor,
      claim,
      revision,
      part.index === part.count - 1 ? receipt : undefined,
    );
    if (recovered) return recovered;
    const allowed =
      this.kind === 'skill'
        ? ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
        : Object.keys(certificateTypes);
    if (!allowed.includes(file.mimeType)) throw new AccessError(400, 'Choose a supported file.');
    const source = await assembleUpload(
      this.container,
      this.account,
      actor,
      `${this.kind}/${claim}`,
      revision,
      part,
      data,
      file.mimeType,
      file.fileName,
      (this.kind === 'skill' ? 10 : 5) * 1024 * 1024,
    );
    if (!source) return { pending: true as const };
    return this.upload(actor, claim, revision, source, file, receipt);
  }
  async upload(
    actor: string,
    claim: string,
    revision: number,
    data: Buffer,
    file?: { mimeType: string; fileName: string },
    uploadId?: string,
  ) {
    const recovered = await this.checkUpload(actor, claim, revision, uploadId);
    if (recovered) return recovered;
    const attachment = await prepareEvidenceAttachment(this.kind, data, file);
    const id = uploadId ?? crypto.randomUUID(),
      extension =
        this.kind === 'certification'
          ? ''
          : attachment.mimeType === 'application/pdf'
            ? '.pdf'
            : '.webp',
      blobName = `${this.account.toLowerCase()}/${this.kind === 'certification' ? 'certifications/' : ''}${claim.toLowerCase()}/${id}${extension}`,
      blob = this.container.getBlockBlobClient(blobName);
    const properties = await this.container.getProperties();
    if (properties.blobPublicAccess)
      throw new AccessError(503, 'Evidence storage must be private.');
    try {
      await blob.uploadData(attachment.data, {
        blobHTTPHeaders: {
          blobContentType: attachment.mimeType,
          blobCacheControl: 'private, no-store',
        },
        conditions: { ifNoneMatch: '*' },
      });
    } catch (error) {
      if (!existingBlobConflict(error)) throw error;
      const existing = await downloadExactBlob(blob, attachment.data.length);
      if (
        existing.length !== attachment.data.length ||
        !contentDigest(existing).equals(contentDigest(attachment.data))
      )
        throw new AccessError(409, 'Claim changed. Refresh before uploading.');
    }
    try {
      return await this.run(actor, claim, 'ADD', revision, {
        id,
        blobName,
        bytes: attachment.data.length,
        width: attachment.width,
        height: attachment.height,
        mimeType: attachment.mimeType,
        fileName: attachment.fileName,
      });
    } catch (e) {
      const current = await this.read(actor, claim).catch(() => undefined);
      if (current?.items.some(item => item.id === id && item.blobName === blobName)) return current;
      // A deterministic key may be shared with a concurrent successful request.
      if (!uploadId && e instanceof AccessError && [400, 403, 404, 409].includes(e.status)) {
        await blob.deleteIfExists().catch(() => undefined);
      }
      throw e;
    }
  }
  async image(actor: string, claim: string, id: string) {
    const state = await this.read(actor, claim),
      item = state.items.find(i => i.id === id.toLowerCase());
    if (!item) throw new AccessError(404, 'Evidence unavailable.');
    const buffer = await readStoredBlob(
      this.container.getBlockBlobClient(item.blobName),
      item.bytes,
    );
    const current = await this.read(actor, claim);
    if (buffer.length !== item.bytes)
      throw new AccessError(503, 'The complete evidence file is unavailable.');
    if (!current.items.some(i => i.id === item.id && i.blobName === item.blobName))
      throw new AccessError(404, 'Evidence unavailable.');
    return buffer;
  }
  remove(actor: string, claim: string, revision: number) {
    if (this.kind !== 'certification') throw new AccessError(400, 'Removal unavailable.');
    return this.run(actor, claim, 'REMOVE', revision);
  }
}
export class ManagedEvidenceStore extends SqlBlobEvidenceStore {
  private files: PrivateFileStorage;
  constructor(
    storageAccount: string,
    config: PrivateStorageConfig,
    private fileKind: 'skill' | 'certification' = 'skill',
  ) {
    super(storageAccount, undefined, undefined, fileKind);
    this.files = new PrivateFileStorage(storageAccount, config);
  }
  override async upload(
    actor: string,
    claim: string,
    revision: number,
    data: Buffer,
    file?: { mimeType: string; fileName: string },
    uploadId?: string,
  ) {
    const recovered = await this.checkUpload(actor, claim, revision, uploadId);
    if (recovered) return recovered;
    const prepared = await prepareEvidenceAttachment(this.fileKind, data, file);
    const id = uploadId ?? crypto.randomUUID();
    try {
      await this.files.save(
        { actor, context: this.fileKind, record: claim },
        { ...prepared, id, revision, fileName: file?.fileName ?? prepared.fileName },
      );
    } catch (error) {
      const current = await this.read(actor, claim).catch(() => undefined);
      if (current?.items.some(i => i.id === id)) return current;
      throw error;
    }
    return this.read(actor, claim);
  }
  override async uploadPart(
    actor: string,
    claim: string,
    revision: number,
    data: Buffer,
    file: { mimeType: string; fileName: string },
    part: UploadChunk,
  ) {
    const receipt = uploadReceiptId(
      [this.fileKind, actor, claim, revision],
      part,
      data,
      file.mimeType,
      file.fileName,
    );
    const recovered = await this.checkUpload(
      actor,
      claim,
      revision,
      part.index === part.count - 1 ? receipt : undefined,
    );
    if (recovered) return recovered;
    const complete = await this.files.assemble(
      actor,
      `${this.fileKind}/${claim}`,
      revision,
      part,
      data,
      file.mimeType,
      file.fileName,
      (this.fileKind === 'skill' ? 10 : 5) * 1024 * 1024,
    );
    if (!complete) return { pending: true as const };
    return this.upload(actor, claim, revision, complete, file, receipt);
  }
  override async image(actor: string, claim: string, id: string) {
    const before = await this.read(actor, claim),
      item = before.items.find(i => i.id === id.toLowerCase());
    if (!item) throw new AccessError(404, 'Evidence unavailable.');
    const data = await this.files.read({ actor, context: this.fileKind, record: claim }, item.id);
    const after = await this.read(actor, claim);
    if (
      !after.items.some(
        i => i.id === item.id && i.blobName === item.blobName && i.bytes === data.length,
      )
    )
      throw new AccessError(409, 'File changed during download.');
    return data;
  }
}
export function configuredEvidence(
  env: NodeJS.ProcessEnv,
  kind: 'skill' | 'certification' = 'skill',
) {
  if (
    env.ACCESS_ACCOUNT_ID &&
    (env.STORAGE_IS_SQL !== undefined || env.EVIDENCE_STORAGE_PROVIDER)
  ) {
    const config = privateStorageConfig(env);
    return config ? new ManagedEvidenceStore(env.ACCESS_ACCOUNT_ID, config, kind) : undefined;
  }
  return env.ACCESS_ACCOUNT_ID &&
    env.EVIDENCE_STORAGE_CONNECTION_STRING &&
    env.EVIDENCE_STORAGE_CONTAINER
    ? new SqlBlobEvidenceStore(
        env.ACCESS_ACCOUNT_ID,
        env.EVIDENCE_STORAGE_CONNECTION_STRING,
        env.EVIDENCE_STORAGE_CONTAINER,
        kind,
      )
    : undefined;
}
