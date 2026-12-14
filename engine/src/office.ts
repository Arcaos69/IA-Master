// Pièces jointes Word / Excel / PowerPoint : conversion en texte Markdown avant de les donner à l'IA.
// La conversion tourne dans un Worker : un fichier piégé ou énorme ne bloque jamais le moteur (délai maximum, puis arrêt).
import { officeFamily } from '@ia-master/core';

/** Délai maximum d'une conversion. */
export const OFFICE_TIMEOUT_MS = 30_000;

export type OfficeResult = { ok: true; text: string } | { ok: false; error: string };

/** Extension en minuscules d'un nom de fichier, ou '' . */
export function fileExtension(name: string): string {
  return /\.([A-Za-z0-9]+)$/.exec(name)?.[1].toLowerCase() ?? '';
}

/** Ce fichier est-il à convertir (Word, Excel, PowerPoint, OpenDocument) ? */
export function isOfficeFile(name: string, type = ''): boolean {
  return officeFamily(name, type) !== null;
}

/** Extension utilisée pour choisir le convertisseur : celle du nom, sinon celle déduite du type MIME. */
function converterExt(name: string, type: string): string {
  const ext = fileExtension(name);
  if (['docx', 'odt', 'xlsx', 'xlsm', 'xls', 'ods', 'pptx', 'odp'].includes(ext)) return ext;
  const t = type.toLowerCase();
  if (t.includes('wordprocessingml')) return 'docx';
  if (t.includes('spreadsheetml')) return 'xlsx';
  if (t.includes('presentationml')) return 'pptx';
  if (t === 'application/vnd.oasis.opendocument.text') return 'odt';
  if (t === 'application/vnd.oasis.opendocument.spreadsheet') return 'ods';
  if (t === 'application/vnd.oasis.opendocument.presentation') return 'odp';
  if (t === 'application/vnd.ms-excel') return 'xls';
  if (t.startsWith('application/vnd.ms-excel.sheet')) return 'xlsm';
  return ext;
}

/** Convertit un fichier Office en texte. Ne lève jamais d'erreur : un échec est rendu dans le résultat. */
export function convertOffice(data: Uint8Array, name: string, type = '', timeoutMs = OFFICE_TIMEOUT_MS): Promise<OfficeResult> {
  return new Promise((resolve) => {
    let worker: Worker | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (r: OfficeResult) => {
      if (timer !== undefined) clearTimeout(timer);
      try {
        worker?.terminate();
      } catch {
        // Déjà arrêté.
      }
      worker = null;
      resolve(r);
    };
    try {
      worker = new Worker(new URL('./office-worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e: MessageEvent<{ ok: boolean; text?: string; error?: string }>) =>
        done(e.data.ok ? { ok: true, text: e.data.text ?? '' } : { ok: false, error: e.data.error ?? 'conversion impossible' });
      worker.onerror = (e) => {
        e.preventDefault();
        done({ ok: false, error: e.message || 'conversion impossible' });
      };
      worker.onmessageerror = () => done({ ok: false, error: 'réponse illisible' });
      timer = setTimeout(() => done({ ok: false, error: 'délai dépassé' }), timeoutMs);
      // Copie : l'original reste intact pour l'écriture sur disque.
      worker.postMessage({ data: data.slice(), ext: converterExt(name, type) });
    } catch (e) {
      done({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });
}
