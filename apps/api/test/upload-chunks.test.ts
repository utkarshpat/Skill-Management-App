import test from 'node:test';
import assert from 'node:assert/strict';
import { AnonymousCredential, BlobClient, type ContainerClient } from '@azure/storage-blob';
import { Readable } from 'node:stream';
import { createServer } from 'node:http';
import { downloadExactBlob, readStoredBlob } from '../src/shared/blob-upload.js';
import {
  assembleUpload,
  uploadChunk,
  uploadChunkBytes,
} from '../src/modules/skills/upload-chunks.js';
const id = '11111111-1111-1111-1111-111111111111';
test('upload part parser bounds total size, exact count and complete headers', () => {
  assert.equal(uploadChunk({}), undefined);
  const h = {
    'x-upload-id': id,
    'x-upload-index': '0',
    'x-upload-count': '2',
    'x-upload-bytes': String(uploadChunkBytes + 10),
  };
  assert.equal(uploadChunk(h)?.count, 2);
  for (const bad of [
    { ...h, 'x-upload-bytes': '10485761' },
    { ...h, 'x-upload-count': '4' },
    { ...h, 'x-upload-index': '2' },
    { ...h, 'x-upload-id': 'foreign/path' },
    { 'x-upload-id': id },
  ])
    assert.throws(() => uploadChunk(bad));
});
test('private upload parts assemble exact bytes, isolate actors and reject incomplete or oversized parts', async () => {
  const keys: string[] = [],
    blocks = new Map<string, Buffer>();
  const container = {
    getProperties: async () => ({}),
    getBlockBlobClient: (key: string) => {
      keys.push(key);
      return {
        stageBlock: async (id: string, data: Buffer) => {
          blocks.set(id, data);
        },
        commitBlockList: async (ids: string[]) => {
          if (ids.some(id => !blocks.has(id))) throw Error();
        },
        getProperties: async () => ({
          contentLength: [...blocks.values()].reduce((n, b) => n + b.length, 0),
          etag: '"completed"',
        }),
        downloadToBuffer: async () => Buffer.concat([...blocks.entries()].sort().map(([, b]) => b)),
      };
    },
  } as unknown as ContainerClient;
  const bytes = uploadChunkBytes + 10,
    first = { id, index: 0, count: 2, bytes },
    last = { ...first, index: 1 };
  assert.equal(
    await assembleUpload(
      container,
      id,
      'owner',
      'claim',
      2,
      first,
      Buffer.alloc(uploadChunkBytes),
      'application/pdf',
      'proof.pdf',
      10485760,
    ),
    undefined,
  );
  const full = await assembleUpload(
    container,
    id,
    'owner',
    'claim',
    2,
    last,
    Buffer.alloc(10),
    'application/pdf',
    'proof.pdf',
    10485760,
  );
  assert.equal(full?.length, bytes);
  assert.equal(keys[0], keys[1]);
  await assembleUpload(
    container,
    id,
    'other',
    'claim',
    2,
    first,
    Buffer.alloc(uploadChunkBytes),
    'application/pdf',
    'proof.pdf',
    10485760,
  );
  assert.notEqual(keys[0], keys[2]);
  await assert.rejects(
    assembleUpload(
      container,
      id,
      'owner',
      'claim',
      2,
      last,
      Buffer.alloc(9),
      'application/pdf',
      'proof.pdf',
      10485760,
    ),
  );
  await assert.rejects(
    assembleUpload(
      container,
      id,
      'owner',
      'claim',
      2,
      first,
      Buffer.alloc(uploadChunkBytes),
      'application/pdf',
      'proof.pdf',
      100,
    ),
  );
  blocks.clear();
  await assert.rejects(
    assembleUpload(
      container,
      id,
      'owner',
      'claim',
      2,
      last,
      Buffer.alloc(10),
      'application/pdf',
      'proof.pdf',
      10485760,
    ),
    /complete upload/,
  );
  const publicContainer = {
    getProperties: async () => ({ blobPublicAccess: 'blob' }),
  } as unknown as ContainerClient;
  await assert.rejects(
    assembleUpload(
      publicContainer,
      id,
      'owner',
      'claim',
      2,
      first,
      Buffer.alloc(uploadChunkBytes),
      'application/pdf',
      'proof.pdf',
      10485760,
    ),
    /Private/,
  );
  let committedBlob: Buffer | undefined = Buffer.concat([
    Buffer.alloc(uploadChunkBytes, 7),
    Buffer.alloc(10, 9),
  ]);
  const retryContainer = {
    getProperties: async () => ({}),
    getBlockBlobClient: () => ({
      stageBlock: async () => {},
      commitBlockList: async () => {
        throw Error('InvalidBlockList');
      },
      getProperties: async () => ({ contentLength: committedBlob?.length, etag: '"completed"' }),
      downloadToBuffer: async () => {
        if (!committedBlob) throw Error('BlobNotFound');
        return committedBlob;
      },
    }),
  } as unknown as ContainerClient;
  const recovered = await assembleUpload(
    retryContainer,
    id,
    'owner',
    'claim',
    2,
    last,
    Buffer.alloc(10, 9),
    'application/pdf',
    'proof.pdf',
    10485760,
  );
  assert.deepEqual(recovered, committedBlob);
  await assert.rejects(
    assembleUpload(
      retryContainer,
      id,
      'owner',
      'claim',
      2,
      last,
      Buffer.alloc(10, 1),
      'application/pdf',
      'proof.pdf',
      10485760,
    ),
    { status: 409 },
  );
  await assert.rejects(
    assembleUpload(
      retryContainer,
      id,
      'owner',
      'claim',
      2,
      { id, index: 0, count: 9, bytes },
      Buffer.alloc(uploadChunkBytes),
      'application/pdf',
      'proof.pdf',
      10485760,
    ),
    { status: 400 },
  );
  committedBlob = undefined;
});

test('exact-size read uses the real Azure SDK buffer implementation and pins the ETag', async () => {
  const payload = Buffer.from('valid attachment');
  let requested = 0;
  const blob = {
    getProperties: async () => ({ contentLength: payload.length, etag: '"version"' }),
    downloadToBuffer: BlobClient.prototype.downloadToBuffer,
    download: async (
      _offset: number,
      count: number,
      options: { conditions: { ifMatch: string } },
    ) => {
      requested = count;
      assert.equal(options.conditions.ifMatch, '"version"');
      return { readableStreamBody: Readable.from([payload]) };
    },
  } as unknown as BlobClient;
  assert.deepEqual(await downloadExactBlob(blob, payload.length), payload);
  assert.equal(requested, payload.length);
  await assert.rejects(downloadExactBlob(blob, payload.length - 1), { status: 409 });
  await assert.rejects(
    blob.downloadToBuffer(0, payload.length + 1, { conditions: { ifMatch: '"version"' } }),
    /Stream drains before getting enough data/,
  );
});

test('Azure SDK sends an exact conditional byte-range request over HTTP', async () => {
  const payload = Buffer.from('actual SDK transport test');
  const requests: { method?: string; range?: string | string[]; match?: string | string[] }[] = [];
  const server = createServer((req, res) => {
    if (req.url?.includes('/missing') || (req.url?.includes('/changed') && req.method === 'GET')) {
      res.writeHead(req.method === 'HEAD' ? 404 : 412);
      res.end();
      return;
    }
    requests.push({
      method: req.method,
      range: req.headers['x-ms-range'] ?? req.headers.range,
      match: req.headers['if-match'],
    });
    res.setHeader('ETag', '"committed"');
    res.setHeader('Content-Length', payload.length);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Last-Modified', new Date(0).toUTCString());
    res.setHeader('x-ms-blob-type', 'BlockBlob');
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.statusCode = 206;
    res.setHeader('Content-Range', 'bytes 0-' + (payload.length - 1) + '/' + payload.length);
    res.end(payload);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const blob = new BlobClient(
      'http://127.0.0.1:' + address.port + '/account/private/file',
      new AnonymousCredential(),
    );
    assert.deepEqual(await readStoredBlob(blob, payload.length), payload);
    assert.deepEqual(
      requests.map(request => request.method),
      ['HEAD', 'GET'],
    );
    assert.equal(requests[1].range, 'bytes=0-' + (payload.length - 1));
    assert.equal(requests[1].match, '"committed"');
    for (const expected of [payload.length - 1, payload.length + 1])
      await assert.rejects(readStoredBlob(blob, expected), { status: 503 });
    assert.equal(requests.filter(request => request.method === 'GET').length, 1);
    for (const [path, status] of [
      ['missing', 404],
      ['changed', 503],
    ] as const) {
      const client = new BlobClient(blob.url + '/' + path, new AnonymousCredential());
      await assert.rejects(readStoredBlob(client, payload.length), { status });
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve())),
    );
  }
});
