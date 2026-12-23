// Une occasion par question ouverte, uniquement après un silence dans le salon.
export function canJoin(text, cfg, now, last, pendingName) {
  if (!cfg.spontaneous || cfg.reply_mode !== 'name' || pendingName || now - last < cfg.spontaneous_delay * 1000) return false;
  return text.trim().split(/\s+/).length >= 4 &&
    /\b(?:vous (?:en pensez quoi|savez|croyez|feriez|connaissez|pensez)|quelqu.un (?:sait|connaît|connait|peut)|qui (?:sait|connaît|connait)|a votre avis|on se demande|anyone know)\b/iu.test(text.replace(/à votre avis/gi, 'a votre avis'));
}

export function wantsFrame(text) {
  if (/\b(?:ne regarde pas|regarde pas|ne lis pas|n.analyse pas|ignore)\b/i.test(text)) return false;
  return /(?:regarde|vois|lis|décris|analyse|que penses.tu|tu penses quoi|qu.est.ce qu.il y a).{0,30}(?:écran|ecran|screen|stream|partage|live)|(?:tu vois quoi|qu.est.ce que tu vois)/i.test(text);
}

export async function previewImage(voice) {
  const url = new URL(await voice.getPreview());
  if (url.protocol !== 'https:' || !/(^|\.)discord(?:app)?\.(?:net|com)$/.test(url.hostname)) return null;
  const response = await fetch(url, { signal: AbortSignal.timeout(2500), redirect: 'error' });
  if (!response.ok || Number(response.headers.get('content-length')) > 650000) return null;
  const type = response.headers.get('content-type')?.split(';')[0];
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) return null;
  const buf = Buffer.from(await response.arrayBuffer());
  return buf.length <= 650000 ? 'data:' + type + ';base64,' + buf.toString('base64') : null;
}

export function latency(timing, start) {
  const { end, queued, stt, say } = timing;
  return { wait: queued - end, stt: stt - queued, brain: say - stt, voice: start - say, total: start - end };
}
