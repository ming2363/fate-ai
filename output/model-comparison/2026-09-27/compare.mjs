import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.dirname(fileURLToPath(import.meta.url));
const prompt = await readFile(path.join(dir, 'prompt.txt'), 'utf8');
const key = process.env.MAAS_IMAGE_API_KEY;
if (!key) throw new Error('MAAS_IMAGE_API_KEY missing');
const endpoint = 'https://maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation';
const parameters = { size: '1024*1536', n: 1, watermark: false };
const records = [];
for (const model of ['qwen-image-3.0-pro', 'wan2.7-image', 'wan2.7-image-pro']) {
  const started = Date.now();
  const record = { model, parameters, promptSha256: createHash('sha256').update(prompt).digest('hex'), startedAt: new Date().toISOString() };
  console.log('Generating ' + model);
  try {
    const response = await fetch(endpoint, {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: { messages: [{ role: 'user', content: [{ text: prompt }] }] }, parameters }),
      signal: AbortSignal.timeout(300_000),
    });
    record.generationSeconds = (Date.now() - started) / 1000;
    const data = await response.json();
    record.httpStatus = response.status;
    record.requestId = data.request_id;
    record.usage = data.usage;
    record.rewriteStatus = data.output?.rewrite_status;
    if (!response.ok) throw new Error(String(data.code || 'HTTP_' + response.status));
    const imageUrl = data.output?.choices?.flatMap(c => c.message?.content || []).find(c => c.image)?.image;
    if (!imageUrl) throw new Error('IMAGE_MISSING');
    const url = new URL(imageUrl);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.aliyuncs.com')) throw new Error('IMAGE_HOST_INVALID');
    const image = await fetch(url, { signal: AbortSignal.timeout(60_000), redirect: 'error' });
    const mime = image.headers.get('content-type')?.split(';')[0];
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[mime];
    if (!image.ok || !ext) throw new Error('IMAGE_DOWNLOAD_FAILED');
    const bytes = Buffer.from(await image.arrayBuffer());
    if (bytes.length > 20 * 1024 * 1024) throw new Error('IMAGE_TOO_LARGE');
    record.file = `${model}.${ext}`;
    await writeFile(path.join(dir, record.file), bytes);
    record.totalSeconds = (Date.now() - started) / 1000;
    record.status = 'success';
  } catch (error) {
    record.status = 'failed';
    record.error = error.name === 'TimeoutError' ? 'TIMEOUT' : error.message;
  }
  records.push(record);
  await writeFile(path.join(dir, 'results.json'), JSON.stringify(records, null, 2));
  console.log(JSON.stringify(record));
}
if (records.some(r => r.status !== 'success')) process.exitCode = 1;
