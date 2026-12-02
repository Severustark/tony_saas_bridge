import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.join(import.meta.dirname, '..');
const BASE = 'http://localhost:3999';
const PRODUCTS = [
  ['trendyol', 'https://www.trendyol.com/philips/premium-airfryer-xxl-rapid-air-teknolojisi-7-2-lt-1-4-kg-fat-removal-teknolojisi-hd9650-90-p-14262809'],
  ['hepsiburada', 'https://www.hepsiburada.com/stanley-classic-termos-1-l-yesil-pm-HBC00006Q7YW3'],
  ['amazon', 'https://www.amazon.com.tr/Logitech-Performans-Kablosuz-Ergonomik-Bluetooth/dp/B07W5JKHFZ'],
];
const PII = [
  /\p{L}\*{2,}/u,
  /(?:^|[\s"'(])@[a-z0-9_.]{3,}/i,
  /[\w.+-]+@[\w-]+\.[a-z]{2,}/i,
  /"(?:author|reviewer|user_?name|nickname)"\s*:/i,
  /kullanıcı adı\s*:/i,
];

const list = (v) => (Array.isArray(v) ? v : []);

async function api(url, opts) {
  const res = await fetch(BASE + url, { signal: AbortSignal.timeout(120_000), ...opts });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${url.split('/').at(-1)} HTTP ${res.status}: ${body.error ?? ''}`);
  return body;
}

async function test([name, url], withFal) {
  let job = {}, live = {}, fatal = '';
  try {
    const { jobId } = await api('/api/kit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, fal: withFal }),
    });
    const end = Date.now() + 150_000;
    do {
      await sleep(2000);
      job = await api(`/api/kit/${jobId}`);
    } while (Date.now() < end && (job.status === 'running' || (withFal && job.status === 'done' && ['pending', 'running'].includes(job.video?.status))));
    if (job.status === 'done') live = await api(`/api/kit/${jobId}/live`);
  } catch (e) {
    fatal = e.message;
  }
  if (process.env.E2E_OUT) await writeFile(path.join(process.env.E2E_OUT, `${name}.json`), JSON.stringify({ job, live }, null, 1));

  const voice = job.voice ?? {};
  const json = JSON.stringify({ job, live });
  const check = {
    'status=done': job.status === 'done',
    'match:true>=2': list(job.market?.m).filter((r) => r.match === true).length >= 2,
    'voice.plus>=1': list(voice.plus).length >= 1,
    'voice src': [...list(voice.plus), ...list(voice.minus), ...list(voice.faq)].every((x) => /^https?:\/\//.test(x.src)),
    yorumlar: list(job.trace).some((t) => t.step === 'yorumlar' && t.status === 'ok'),
    'copy.title': !!job.copy?.title,
    'copy.check=yok': job.copy?.check === 'yok',
    ...(withFal && {
      image: !!job.image,
      video: job.video?.status === 'running' || (job.video?.status === 'done' && !!job.video.url),
    }),
    'live.signals>=1': list(live.signals).length >= 1,
    'live.actions>=1': list(live.actions).length >= 1,
    KVKK: !PII.some((re) => re.test(json)),
  };
  const failed = Object.keys(check).filter((k) => !check[k]);
  if (!failed.length) {
    console.log(`PASS ${name}`);
    return true;
  }
  const errors = [fatal, ...list(job.trace).filter((t) => t.status === 'error').map((t) => `${t.step}: ${t.error ?? ''}`)];
  console.log(`FAIL ${name} [${failed.join(', ')}] ${errors.filter(Boolean).join(' | ').replace(/\s+/g, ' ').slice(0, 200)}`);
  return false;
}

const server = spawn(process.execPath, ['server.js'], {
  cwd: ROOT, stdio: 'ignore', env: { ...process.env, PORT: '3999', FAL_ENABLED: 'true' },
});
let ok = true;
try {
  let ready = false;
  for (let i = 0; i < 60 && !ready && server.exitCode === null; i++) {
    await sleep(500);
    ready = await fetch(BASE).then((r) => r.ok, () => false);
  }
  if (!ready || server.exitCode !== null) {
    ok = false;
    console.log('FAIL sunucu başlamadı');
  } else {
    for (const [i, p] of PRODUCTS.entries()) ok = (await test(p, i === 0)) && ok;
  }
} finally {
  server.kill();
}
process.exitCode = ok ? 0 : 1;
