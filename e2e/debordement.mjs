// Contrôle « téléphone » : rien ne doit dépasser en largeur.

/**
 * Échoue en nommant la page si elle défile en largeur ou si un texte, un champ ou un bouton sort de l'écran.
 * La largeur du document ne suffit pas : les zones défilantes de l'app coupent ce qui dépasse sans élargir la page.
 * Les tableaux et les rangées qui défilent exprès dans leur cadre sont ignorés.
 */
export async function verifierLargeur(page, nom) {
  const attendue = page.viewportSize().width;
  const { document: largeur, fenetre, dehors } = await page.evaluate(() => {
    const defileDansSonCadre = (el) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(p);
        if (/auto|scroll/.test(overflowX) && !/auto|scroll/.test(overflowY)) return true;
      }
      return false;
    };
    const dehors = [];
    for (const el of document.body.querySelectorAll('*')) {
      const utile =
        el.matches('input, textarea, img, [role="button"], [role="link"], [role="radio"], [role="tab"], [role="switch"], a') ||
        [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
      if (!utile || !el.checkVisibility({ checkVisibilityCSS: true })) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || (r.left >= -1 && r.right <= window.innerWidth + 1)) continue;
      if (defileDansSonCadre(el)) continue;
      const texte = (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 60);
      dehors.push(`« ${texte} » (de ${Math.round(r.left)} à ${Math.round(r.right)} px)`);
    }
    return { document: document.documentElement.scrollWidth, fenetre: window.innerWidth, dehors };
  });
  if (largeur > fenetre + 1 || fenetre > attendue + 1) {
    throw new Error(`Page « ${nom} » : défilement horizontal (${Math.max(largeur, fenetre)} px pour un écran de ${attendue} px).`);
  }
  if (dehors.length) {
    throw new Error(`Page « ${nom} » : ${dehors.length} élément(s) hors de l’écran de ${attendue} px : ${dehors.slice(0, 5).join(', ')}`);
  }
}
