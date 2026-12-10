import { ScrollViewStyleReset, useServerDocumentContext } from 'expo-router/html';
import type { PropsWithChildren } from 'react';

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
        {/* Fond sombre avant l'arrivée du reste (pas d'éclair blanc) ; global.css prend ensuite le relais sur body. */}
        <style dangerouslySetInnerHTML={{ __html: 'html,body{background-color:#16140F}' }} />
        {/* ?v= : à augmenter quand le manifeste change, pour contourner la copie gardée par le navigateur. */}
        <link rel="manifest" href="/manifest.json?v=2" />
        <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />
        <ScrollViewStyleReset />
        {headNodes}
      </head>
      <body {...bodyAttributes}>
        {children}
        {bodyNodes}
      </body>
    </html>
  );
}
