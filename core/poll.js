// Lecture des votes d'un sondage WhatsApp, sans dépendance (même schéma que Baileys : HKDF-SHA256 puis AES-256-GCM).
// On déchiffre nous-mêmes : l'événement « messages.update » de Baileys dépend du getMessage du bot hôte.
import { createDecipheriv, createHash, hkdfSync } from 'node:crypto';

export const optionHash = (name) => createHash('sha256').update(name).digest('hex');

// PollVoteMessage : champ 1 répété (0x0a), empreintes SHA-256 de 32 octets.
function readHashes(buf) {
  const out = [];
  for (let i = 0; i + 34 <= buf.length && buf[i] === 0x0a && buf[i + 1] === 32; i += 34) out.push(buf.subarray(i + 2, i + 34).toString('hex'));
  return out;
}

/**
 * Empreintes des options choisies, ou null si le vote ne se déchiffre pas.
 * WhatsApp signe avec le numéro ou le @lid selon le groupe : on essaie chaque paire (une mauvaise paire échoue proprement).
 */
export function decryptVote({ vote, secret, pollId, creators, voters }) {
  const payload = Buffer.from(vote?.encPayload || []);
  const iv = Buffer.from(vote?.encIv || []);
  if (payload.length < 16 || iv.length !== 12) return null;
  for (const creator of creators) {
    for (const voter of voters) {
      try {
        const key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(32), Buffer.from(`${pollId}${creator}${voter}Poll Vote`), 32));
        const d = createDecipheriv('aes-256-gcm', key, iv);
        d.setAAD(Buffer.from(`${pollId}\u0000${voter}`));
        d.setAuthTag(payload.subarray(-16));
        return readHashes(Buffer.concat([d.update(payload.subarray(0, -16)), d.final()]));
      } catch {
        // mauvaise paire d'identifiants
      }
    }
  }
  return null;
}
