import { fal } from '@fal-ai/client';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const IMAGE_STYLE = ' Professional e-commerce lifestyle product photography. The product is the hero: centered, sharp, occupying ~45% of the frame, exactly the same as the reference image (same shape, color, logo, proportions, no added parts or features). Minimal premium setting, soft natural window light, gentle shadows, shallow depth of field, muted neutral palette, editorial magazine look, photorealistic, high detail. No text, no watermark, no extra logos, no clutter, no people except optionally hands.';
const VIDEO_PROMPT = 'Slow cinematic push-in camera move toward the product, soft natural light, subtle light shift, premium commercial feel. The product stays completely unchanged: no morphing, no deformation, no new parts, no text.';

const enabled = () => process.env.FAL_ENABLED !== 'false';
const mocks = new Map();

function model(kind) {
  const name = kind === 'image' ? 'FAL_IMAGE_MODEL' : 'FAL_VIDEO_MODEL';
  const m = process.env[name];
  if (!m) throw new Error(`${name} tanımlı değil`);
  return m;
}

async function submit(kind, input, mockUrl, mock) {
  if (mock || !enabled()) {
    const id = `mock-${kind}-${crypto.randomUUID()}`;
    mocks.set(id, mockUrl);
    return id;
  }
  const { request_id } = await fal.queue.submit(model(kind), { input });
  return request_id;
}

export function startImage(imageUrl, scene, mock) {
  return submit('image', { image_urls: [imageUrl], prompt: (scene || '') + IMAGE_STYLE, num_images: 1, aspect_ratio: '4:5' }, imageUrl, mock);
}

export function startVideo(imageUrl, mock) {
  if (!mock && enabled() && !/^https:\/\//i.test(imageUrl)) throw new Error('fal video: https görsel URL gerekli');
  return submit('video', { image_url: imageUrl, prompt: VIDEO_PROMPT, duration: process.env.FAL_VIDEO_DURATION || '6' }, null, mock);
}

// → { status: 'queued' | 'running' | 'done', url, mock? }
export async function status(kind, requestId) {
  if (mocks.has(requestId)) {
    const url = mocks.get(requestId);
    mocks.delete(requestId);
    return { status: 'done', url, mock: true };
  }
  const m = model(kind);
  const s = await fal.queue.status(m, { requestId, logs: false });
  if (s.status !== 'COMPLETED') return { status: s.status === 'IN_QUEUE' ? 'queued' : 'running', url: null };
  const { data } = await fal.queue.result(m, { requestId }).catch((e) => {
    const d = e.body?.detail;
    const why = Array.isArray(d) ? d.map((x) => x.msg || x.type).join('; ') : d;
    throw Object.assign(new Error(`fal ${kind}: ${why || e.message}`), { final: true });
  });
  const url = kind === 'image' ? data?.images?.[0]?.url : data?.video?.url || data?.url;
  if (!url) throw new Error(`fal ${kind} çıktısı boş`);
  return { status: 'done', url };
}

export async function download(url, jobId, kind) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`medya indirilemedi: ${res.status}`);
  const ext = path.extname(new URL(url).pathname).match(/^\.(png|jpe?g|webp|mp4|webm)$/i)?.[0] || (kind === 'image' ? '.png' : '.mp4');
  const dir = path.join('media', jobId);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, kind + ext), Buffer.from(await res.arrayBuffer()));
  return `/media/${jobId}/${kind}${ext}`;
}
