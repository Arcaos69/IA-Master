import { THEME_STORAGE_KEY } from '@ia-master/core';
import { ScrollViewStyleReset, useServerDocumentContext } from 'expo-router/html';
import type { PropsWithChildren } from 'react';

// Écran d'ouverture du web : en HTML et CSS purs, il est là dès la première image, avant le JavaScript et les polices.
// components/splash.web.tsx l'efface (classe « ia-fini ») quand l'app est prête. Même dessin et mêmes mesures que
// components/splash.tsx : motif de 120 px de large dans un cadre de 216 px centré.
// « ia-secours » : filet de sécurité sans JavaScript, il efface l'écran si l'app plante ou tarde trop.
// Le point est une image à part entière : son mouvement reste fluide pendant que le JavaScript démarre.
const OPENING_CSS = `
#ia-ouverture{position:fixed;inset:0;z-index:2147483647;background:#16140F;color:#F4EFE4;animation:ia-secours .25s ease 12s forwards}
#ia-ouverture svg{position:absolute;left:calc(50% - 108px);top:calc(50% - 108px);width:216px;height:216px}
#ia-ouverture .ia-point{animation:ia-mesure 1.1s infinite}
#ia-ouverture p{position:absolute;left:0;right:0;top:calc(50% + 84px);margin:0;text-align:center;font:600 22px/28px SpaceGrotesk_600SemiBold,ui-sans-serif,system-ui,sans-serif;font-synthesis:none}
#ia-ouverture.ia-fini{animation:none;opacity:0;visibility:hidden;pointer-events:none;transition:opacity .25s ease,visibility 0s .25s}
@keyframes ia-mesure{0%{transform:translateY(0);animation-timing-function:cubic-bezier(.33,1,.68,1)}45%{transform:translateY(-10px);animation-timing-function:cubic-bezier(.32,0,.67,0)}90%,100%{transform:translateY(0)}}
@keyframes ia-secours{to{opacity:0;visibility:hidden}}
@media (prefers-reduced-motion:reduce){#ia-ouverture .ia-point{animation:none}}
`;

// Thème : pose data-theme sur <html> AVANT le premier rendu (choix gardé dans le stockage local, sinon thème du navigateur),
// pour qu'une page claire ne s'ouvre pas en sombre, ni l'inverse. Même clé que hooks/use-color-scheme.tsx.
// Le CSP de l'application PC (script-src 'self' 'unsafe-inline') accepte ce script en ligne.
const THEME_SCRIPT = `(function(){try{var p=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});var d=p==='dark'||(p!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.setAttribute('data-theme',d?'dark':'light')}catch(e){document.documentElement.setAttribute('data-theme','light')}})()`;
// Fond de la page avant l'arrivée de global.css : celui du thème.
const PAGE_CSS = "html,body{background-color:#F4EFE4}html[data-theme='dark'],html[data-theme='dark'] body{background-color:#16140F}";

// Web uniquement : page HTML racine générée au rendu statique (Node, sans accès au DOM).
// Le manifeste rend l'app installable sur ordinateur et mobile (PWA).
export default function Root({ children }: PropsWithChildren) {
  const { headNodes, bodyNodes, htmlAttributes, bodyAttributes } = useServerDocumentContext();

  return (
    <html lang="fr" {...htmlAttributes}>
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no, viewport-fit=cover" />
        <meta name="theme-color" content="#16140F" />
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        {/* Fond du thème avant l'arrivée du reste (pas d'éclair de la mauvaise couleur) ; global.css prend ensuite le relais. */}
        <style dangerouslySetInnerHTML={{ __html: PAGE_CSS }} />
        <style dangerouslySetInnerHTML={{ __html: OPENING_CSS }} />
        {/* ?v= : à augmenter quand le manifeste change, pour contourner la copie gardée par le navigateur. */}
        <link rel="manifest" href="/manifest.json?v=3" />
        <link rel="apple-touch-icon" href="/icons/ia-master-m-apple-touch.png" />
        <ScrollViewStyleReset />
        {headNodes}
      </head>
      <body {...bodyAttributes}>
        {/* Hors de la racine React : décoratif, ignoré des lecteurs d'écran. */}
        <div id="ia-ouverture" aria-hidden="true">
          <svg viewBox="0 0 512 512">
            <polygon
              points="122,382 122,148 256,276 390,148 390,382 328,382 328,276.7 256,345.4 184,276.7 184,382"
              fill="#F4EFE4"
              stroke="#F4EFE4"
              strokeWidth="16"
              strokeLinejoin="round"
            />
          </svg>
          <svg className="ia-point" viewBox="0 0 512 512">
            <circle cx="256" cy="164" r="44" fill="#FF5A1F" />
          </svg>
          <p>IA Master</p>
        </div>
        {children}
        {bodyNodes}
      </body>
    </html>
  );
}
