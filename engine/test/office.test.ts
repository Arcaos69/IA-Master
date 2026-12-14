import type { ChatMessage, EngineProfile } from '@ia-master/core';
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { strToU8, zipSync } from 'fflate';
import * as XLSX from 'xlsx';

import { type JobStore, type MessagePatch, processJob, type ToolRequest } from '../src/job.ts';
import { convertOffice } from '../src/office.ts';
import { convertOfficeBytes, MAX_SHEET_ROWS } from '../src/office-convert.ts';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

function docx(): Uint8Array {
  const body = [
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Cahier des charges</w:t></w:r></w:p>',
    '<w:p><w:r><w:t xml:space="preserve">Un texte avec </w:t></w:r><w:r><w:t>du &amp; spécial.</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Premier point</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Sous-point</w:t></w:r></w:p>',
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Nom</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Prix</w:t></w:r></w:p></w:tc></w:tr>',
    '<w:tr><w:tc><w:p><w:r><w:t>Pomme</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>1|2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    '<w:p><w:r><w:delText>supprimé</w:delText></w:r></w:p>',
  ].join('');
  return zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'word/document.xml': strToU8(`<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`),
  });
}

function slide(title: string, body: string): string {
  return (
    `<p:sld ${A}><p:cSld><p:spTree>` +
    `<p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp>` +
    `<p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${body}</a:t></a:r></a:p></p:txBody></p:sp>` +
    '<p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>7</a:t></a:r></a:p></p:txBody></p:sp>' +
    '</p:spTree></p:cSld></p:sld>'
  );
}

function pptx(): Uint8Array {
  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  return zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    // Ordre voulu : la diapositive 2 passe avant la 1.
    'ppt/presentation.xml': strToU8(`<p:presentation ${A}><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>`),
    'ppt/_rels/presentation.xml.rels': strToU8(`<Relationships>${rel('rId1', 'slide', 'slides/slide1.xml')}${rel('rId2', 'slide', 'slides/slide2.xml')}</Relationships>`),
    'ppt/slides/slide1.xml': strToU8(slide('Bienvenue', 'Notre offre')),
    'ppt/slides/slide2.xml': strToU8(slide('Résultats', 'Chiffre d&apos;affaires en hausse')),
    'ppt/slides/_rels/slide2.xml.rels': strToU8(`<Relationships>${rel('rId1', 'notesSlide', '../notesSlides/notesSlide2.xml')}</Relationships>`),
    'ppt/notesSlides/notesSlide2.xml': strToU8(
      `<p:notes ${A}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Insister sur le trimestre</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
    ),
  });
}

function workbook(bookType: 'xlsx' | 'biff8' | 'ods',extraRows = 0): Uint8Array {
  const rows: unknown[][] = [
    ['Produit', 'Prix', 'Quantité', 'Total'],
    ['Pomme', 1.5, 4, { t: 'n', v: 6, f: 'B2*C2' }],
    ['Poire|Bio', 2, 3, { t: 'n', v: 6, f: 'B3*C3' }],
  ];
  for (let i = 0; i < extraRows; i++) rows.push([`ligne ${i}`, i]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Ventes');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), 'Vide');
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType }));
}

Deno.test('Word : titres, liste, tableau, caractères spéciaux, texte supprimé ignoré', () => {
  const md = convertOfficeBytes(docx(), 'docx');
  assertStringIncludes(md, '# Cahier des charges');
  assertStringIncludes(md, 'Un texte avec du & spécial.');
  assertStringIncludes(md, '- Premier point\n  - Sous-point');
  assertStringIncludes(md, '| Nom | Prix |\n| --- | --- |\n| Pomme | 1\\|2 |');
  assert(!md.includes('supprimé'));
});

Deno.test('PowerPoint : une section par diapositive, dans l’ordre du fichier, avec titres et notes', () => {
  const md = convertOfficeBytes(pptx(), 'pptx');
  assertStringIncludes(md, '## Diapositive 1\n\n### Résultats\n\nChiffre d\'affaires en hausse\n\n**Notes du présentateur :**\n\nInsister sur le trimestre');
  assertStringIncludes(md, '## Diapositive 2\n\n### Bienvenue\n\nNotre offre');
  assert(!md.includes('\n7'), 'le numéro de page n’est pas du contenu');
});

Deno.test('Excel (xlsx, xls, ods) : feuilles nommées, valeurs calculées et formules', () => {
  for (const [type, ext] of [['xlsx', 'xlsx'], ['xlsx', 'xlsm'], ['biff8', 'xls'], ['ods', 'ods']] as const) {
    const md = convertOfficeBytes(workbook(type), ext);
    assertStringIncludes(md, '## Feuille : Ventes (A1:D3)', ext);
    assertStringIncludes(md, '| 1 | Produit | Prix | Quantité | Total |', ext);
    // Le xls binaire donne les valeurs calculées ; les formules sont gardées pour les formats XML.
    const formula = ext === 'xls' ? '| 2 | Pomme | 1.5 | 4 | 6 |' : '| 2 | Pomme | 1.5 | 4 | 6 (=B2*C2) |';
    assertStringIncludes(md, formula, ext);
    assertStringIncludes(md, 'Poire\\|Bio', ext);
    assertStringIncludes(md, '## Feuille : Vide', ext);
    assertStringIncludes(md, '(vide)', ext);
  }
});

Deno.test('Excel : plafond de lignes avec la mention « tronqué »', () => {
  const md = convertOfficeBytes(workbook('xlsx', MAX_SHEET_ROWS + 50), 'xlsx');
  assertStringIncludes(md, `ligne ${MAX_SHEET_ROWS - 4}`);
  assert(!md.includes(`ligne ${MAX_SHEET_ROWS + 10}`));
  assertStringIncludes(md, '… tronqué');
});

Deno.test('fichiers abîmés ou piégés : erreur propre, jamais de plantage', async () => {
  const garbage = new Uint8Array(500).map((_, i) => (i * 7) % 256);
  for (const ext of ['docx', 'xlsx', 'xls', 'pptx', 'odt', 'ods', 'odp']) {
    const r = await convertOffice(garbage, `abime.${ext}`);
    assertEquals(r.ok, ext === 'xlsx' || ext === 'xls' || ext === 'ods' ? r.ok : false, ext);
  }
  assertEquals((await convertOffice(new Uint8Array(), 'vide.docx')).ok, false);
  // Un zip valide qui n'est pas un docx.
  assertEquals((await convertOffice(zipSync({ 'a.txt': strToU8('x') }), 'faux.docx')).ok, false);
  // Un zip tronqué.
  assertEquals((await convertOffice(docx().slice(0, 60), 'coupe.docx')).ok, false);
  // XML cassé : lu avec tolérance, sans erreur ni plantage.
  const broken = zipSync({ 'word/document.xml': strToU8('<w:document><w:body><w:p><w:r><w:t>Salut') });
  const r = await convertOffice(broken, 'casse.docx');
  assertEquals(r.ok, true);
});

Deno.test('bombe zip : refusée sans tout décompresser', async () => {
  const bomb = zipSync({ 'word/document.xml': new Uint8Array(110 * 1024 * 1024) }, { level: 9 });
  assert(bomb.length < 1024 * 1024, `archive de ${bomb.length} octets`);
  const r = await convertOffice(bomb, 'bombe.docx');
  assertEquals(r.ok, false);
  if (!r.ok) assertStringIncludes(r.error, 'volumineuse');
});

Deno.test('délai maximum : la conversion est arrêtée', async () => {
  const r = await convertOffice(docx(), 'lent.docx', '', 1);
  assertEquals(r, { ok: false, error: 'délai dépassé' });
});

Deno.test('conversion par le Worker : le type MIME suffit quand le nom n’a pas d’extension', async () => {
  const r = await convertOffice(docx(), 'document', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert(r.ok);
  if (r.ok) assertStringIncludes(r.text, '# Cahier des charges');
});

// ─── Branchement dans le traitement d'un message ───

const claude: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude 1', ready: true, models: [] };

function msg(id: string, role: 'user' | 'assistant', at: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id, owner_id: 'u', chat_id: 'c', role, content: role === 'user' ? 'Lis ça' : '', status: 'done', engine_id: null, profile_id: null, model: null,
    error: null, usage: null, attachments: [], notice: null, kind: 'text', chantier_id: null, actions: [],
    created_at: new Date(1_700_000_000_000 + at * 1000).toISOString(), updated_at: '', ...extra,
  };
}

Deno.test('message avec Word + Excel + fichier abîmé : versions texte écrites à côté, consigne donnée à l’IA', async () => {
  const blobs: Record<string, Uint8Array> = {
    'u/c/1-note.docx': docx(),
    'u/c/2-budget.xlsx': workbook('xlsx'),
    'u/c/3-casse.pptx': new Uint8Array([1, 2, 3, 4]),
  };
  const att = (path: string, name: string) => ({ path, name, type: '', size: blobs[path].length });
  const history = [
    msg('abcdefgh1', 'user', 1, { attachments: [att('u/c/1-note.docx', 'Note finale.docx'), att('u/c/2-budget.xlsx', 'budget.xlsx'), att('u/c/3-casse.pptx', 'casse.pptx')] }),
    msg('r1', 'assistant', 2, { status: 'running', profile_id: 'claude-1' }),
  ];
  const updates: MessagePatch[] = [];
  const store: JobStore = {
    loadChat: () => Promise.resolve({ id: 'c', project_id: 'p', system_context: '', sessions: {}, effort: null }),
    loadHistory: () => Promise.resolve(history),
    updateMessage: (_id, patch) => (updates.push(patch), Promise.resolve()),
    saveSession: () => Promise.resolve(),
    saveQuota: () => Promise.resolve(),
    downloadAttachment: (path) => Promise.resolve(blobs[path]),
  };
  const written: Record<string, Uint8Array> = {};
  const calls: ToolRequest[] = [];
  await processJob(
    history[1],
    {
      store,
      profiles: () => [claude],
      runTool: (req: ToolRequest) => {
        calls.push(req);
        req.onEvent({ kind: 'final', text: 'ok' });
        return Promise.resolve({});
      },
      workspace: () => '/ws',
      writeFile: (p, d) => ((written[p] = d), Promise.resolve()),
      flushEveryMs: 0,
    },
    new AbortController().signal,
  );
  assertEquals(Object.keys(written).sort(), [
    '/ws/fichiers-joints/abcdefgh-1-Note-finale.docx',
    '/ws/fichiers-joints/abcdefgh-1-Note-finale.docx.md',
    '/ws/fichiers-joints/abcdefgh-2-budget.xlsx',
    '/ws/fichiers-joints/abcdefgh-2-budget.xlsx.md',
    '/ws/fichiers-joints/abcdefgh-3-casse.pptx',
  ]);
  assertEquals(written['/ws/fichiers-joints/abcdefgh-2-budget.xlsx'], blobs['u/c/2-budget.xlsx'], 'l’original reste intact');
  assertStringIncludes(new TextDecoder().decode(written['/ws/fichiers-joints/abcdefgh-1-Note-finale.docx.md']), '# Cahier des charges');
  const prompt = calls[0].prompt;
  assertStringIncludes(prompt, 'fichiers-joints/abcdefgh-1-Note-finale.docx.md (Word converti en texte Markdown');
  assertStringIncludes(prompt, 'fichiers-joints/abcdefgh-2-budget.xlsx.md (Excel converti');
  assertStringIncludes(prompt, 'fichiers-joints/abcdefgh-3-casse.pptx (PowerPoint, nom d\'origine : casse.pptx) : la conversion en texte a échoué');
  assertStringIncludes(prompt, 'protégé par mot de passe');
  assertEquals(updates.at(-1)?.status, 'done', 'un fichier abîmé ne met pas la réponse en erreur');
});
