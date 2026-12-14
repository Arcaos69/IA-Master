// Worker : convertit un fichier Office hors du fil principal, pour que le moteur puisse l'arrêter s'il met trop longtemps.
import { convertOfficeBytes } from './office-convert.ts';

type Request = { data: Uint8Array; ext: string };

self.onmessage = (e: MessageEvent<Request>) => {
  try {
    (self as unknown as Worker).postMessage({ ok: true, text: convertOfficeBytes(e.data.data, e.data.ext) });
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
