import net from 'node:net';
import { env } from '../../config/env.js';

export type ScanResult = 'clean' | 'infected' | 'skipped';

/**
 * Analyse antivirus via le démon ClamAV (protocole INSTREAM).
 * Sans CLAMAV_HOST (développement, tests), l'analyse est marquée « skipped ».
 * En production la variable est obligatoire (voir config/env.ts).
 */
export async function scanBuffer(buffer: Buffer): Promise<ScanResult> {
  if (!env.CLAMAV_HOST) return 'skipped';
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: env.CLAMAV_HOST, port: env.CLAMAV_PORT });
    let response = '';
    socket.setTimeout(30_000, () => socket.destroy(new Error('ClamAV : délai dépassé')));
    socket.on('connect', () => {
      socket.write('zINSTREAM\0');
      const chunkSize = 64 * 1024;
      for (let i = 0; i < buffer.length; i += chunkSize) {
        const chunk = buffer.subarray(i, i + chunkSize);
        const size = Buffer.alloc(4);
        size.writeUInt32BE(chunk.length);
        socket.write(size);
        socket.write(chunk);
      }
      socket.write(Buffer.alloc(4)); // fin du flux
    });
    socket.on('data', (d) => (response += d.toString()));
    socket.on('end', () => {
      if (response.includes('FOUND')) resolve('infected');
      else if (response.includes('OK')) resolve('clean');
      else reject(new Error(`ClamAV : réponse inattendue (${response.trim()})`));
    });
    socket.on('error', reject);
  });
}
