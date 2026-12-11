// Menus. La barre n'est jamais affichée : elle ne sert qu'à faire marcher les raccourcis clavier.

/** Raccourci supplémentaire (clavier français, pavé numérique) pour le même rôle. */
const alias = (role, accelerator) => ({ role, accelerator, visible: false, acceleratorWorksWhenHidden: true });

function applicationMenu() {
  return [
    {
      label: 'Édition',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'Affichage',
      submenu: [
        { role: 'reload' },
        alias('reload', 'F5'),
        { role: 'resetZoom' },
        alias('resetZoom', 'CommandOrControl+num0'),
        { role: 'zoomIn' },
        alias('zoomIn', 'CommandOrControl+='),
        alias('zoomIn', 'CommandOrControl+numadd'),
        { role: 'zoomOut' },
        alias('zoomOut', 'CommandOrControl+numsub'),
        { role: 'togglefullscreen' },
      ],
    },
  ];
}

/** Clic droit : dans un champ de saisie ou sur du texte sélectionné. Ailleurs, rien. */
function contextMenu({ isEditable, selectionText, editFlags = {} }) {
  const selectAll = { role: 'selectAll', label: 'Tout sélectionner' };
  if (isEditable) {
    return [
      { role: 'cut', label: 'Couper', enabled: editFlags.canCut === true },
      { role: 'copy', label: 'Copier', enabled: editFlags.canCopy === true },
      { role: 'paste', label: 'Coller', enabled: editFlags.canPaste === true },
      { type: 'separator' },
      selectAll,
    ];
  }
  if (selectionText?.trim()) return [{ role: 'copy', label: 'Copier' }, selectAll];
  return [];
}

module.exports = { applicationMenu, contextMenu };
