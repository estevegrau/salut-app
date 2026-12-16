# Pressió arterial · registre a partir de fotos

App web d'ús personal (PWA: s'instal·la al mòbil des del navegador). Tries fotos de la galeria del mòbil, l'app detecta quines són de la pantalla del tensiòmetre i n'apunta al registre la pressió **alta** (sistòlica), la **baixa** (diastòlica), el **pols**, la **data** i l'**hora**.

## Com funciona

1. **Tria fotos del mòbil**: s'obre la galeria i pots marcar-ne moltes alhora.
2. Cada foto es redueix i s'envia a Claude (API d'Anthropic, model `claude-opus-5-5`), que respon si és un tensiòmetre i quins valors hi llegeix.
3. La **data i l'hora** surten de l'EXIF de la foto (`DateTimeOriginal`); si no n'hi ha, del nom del fitxer (`IMG_20261215_083107`) o de la data del fitxer.
4. Les fotos que no són del tensiòmetre s'ignoren, i les que ja s'han llegit abans se salten (no es paguen dues vegades).
5. Si Claude dubta d'algun dígit, la fila surt en **groc**: toca-la, mira la foto i corregeix-la.
6. **⬇ CSV** exporta el registre (separador `;`, s'obre directament amb Excel). A Ajustos es pot tornar a importar.

Tot es desa **només al mòbil** (IndexedDB del navegador), amb la foto reduïda de cada mesura. Exporta el CSV de tant en tant com a còpia.

## Posada en marxa

1. **Clau de l'API**: a <https://console.anthropic.com> → *API keys* → crea una clau. Cada foto costa menys d'un cèntim.
2. **GitHub Pages**: Settings → Pages → *Deploy from a branch* → `main` / `(root)`. L'adreça serà `https://estevegrau.github.io/salut-app/`.
3. Obre l'adreça al mòbil amb Chrome → menú ⋮ → *Afegeix a la pantalla d'inici*.
4. La primera vegada, enganxa la clau. Es desa només en aquest mòbil.

## Desenvolupament

Sense compilació. `vendor/anthropic-sdk.js` és el SDK oficial `@anthropic-ai/sdk` (v1.22.0) empaquetat per al navegador:

```
npm i @anthropic-ai/sdk esbuild
echo 'export { default } from "@anthropic-ai/sdk";' > entry.js
npx esbuild entry.js --bundle --format=esm --platform=browser --minify --outfile=vendor/anthropic-sdk.js
```

Per provar-la en local: `python3 -m http.server` i obrir `http://localhost:8000`.

*Eina de registre personal. No substitueix el criteri del metge.*
