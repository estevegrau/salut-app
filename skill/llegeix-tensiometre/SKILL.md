---
name: llegeix-tensiometre
description: Llegeix les fotos noves del tensiòmetre Omron M3 de la carpeta fotos de Salut app a Dropbox i n'afegeix les mesures (SYS, DIA, pols) a l'històric. Usa-la quan l'Esteve digui «llegeix les fotos de la pressió», «processa el tensiòmetre» o «actualitza les mesures».
---

# Llegeix les fotos del tensiòmetre (Salut app)

Llegeix cada foto nova de la pantalla del tensiòmetre, n'extreu la pressió sistòlica, la diastòlica i el pols, i deixa les lectures en un CSV que la web de Salut app incorpora a l'històric la propera vegada que s'obre. Les lectures dubtoses queden **pendents de confirmar** i l'Esteve les valida a la web, veient la foto.

Parla sempre en català.

## On són les dades

Carpeta d'aplicació de Dropbox **SalutApp**:

- Amb el connector de Dropbox: `/Apps/SalutApp/` (si no existeix, cerca la carpeta `SalutApp` amb l'eina de cerca).
- En local, si la carpeta de Dropbox està sincronitzada a l'ordinador: `Dropbox/Aplicacions/SalutApp/` o `Dropbox/Apps/SalutApp/`.

Dins:

| Ruta | Què és |
|---|---|
| `fotos/` | fotos del tensiòmetre (`AAAAMMDD_HHMMSS.jpg` si s'han pujat des de la web) |
| `mesures.csv` | històric. **No l'editis**: el gestiona la web |
| `entrades/` | aquí hi deixes el CSV amb les lectures noves |
| `entrades/processades/` | CSV d'entrades que la web ja ha incorporat |

## Passos

1. **Fotos ja processades.** Llegeix `mesures.csv` i tots els CSV de `entrades/` i `entrades/processades/`. Fes la llista de noms de la columna `foto`. Una foto és nova si el seu nom no hi surt.
2. Si no hi ha fotos noves, digues-ho en una línia i acaba.
3. **Llegeix cada foto nova** (mira-la tu mateix: obre la imatge amb l'eina de lectura de fitxers, o amb la vista prèvia del connector de Dropbox).
4. **Data i hora de la mesura**, per ordre de preferència:
   1. EXIF `DateTimeOriginal` de la foto, si el pots llegir.
   2. El nom del fitxer `AAAAMMDD_HHMMSS` (o similars, com `IMG_20261202_083012`).
   3. La data de modificació del fitxer a Dropbox (`client_modified`), en hora de Madrid.
   Format: `AAAA-MM-DDTHH:MM` en hora local.
5. **Escriu un sol CSV nou** a `entrades/lectures_AAAAMMDD-HHMMSS.csv` (data i hora d'ara) amb totes les lectures noves, separador `;`, UTF-8, amb aquesta capçalera exacta:

   ```
   id;data_hora;sistolica;diastolica;pols;foto;estat;comentari
   ```

   - `id`: `f` + el nom de la foto sense extensió (p. ex. `f20261202_083000`).
   - `foto`: el nom del fitxer, sense carpeta.
   - `estat`: `confirmat` o `pendent` (vegeu més avall).
   - `comentari`: curt; explica el dubte si és `pendent`, o indicadors de la pantalla (batec irregular, moviment).
   - Si un valor no es pot llegir, deixa'l buit i posa `pendent`.

   Amb el connector de Dropbox usa l'eina de crear fitxer (no pot sobreescriure, per això cada execució és un fitxer nou). En local, escriu el fitxer directament.
6. **Resum** a l'Esteve: quantes fotos, una línia per lectura (`02/12 08:30 · 126/89 · pols 101`), i quantes queden pendents de confirmar a la web.

## Com llegir l'Omron M3 Intellisense

La pantalla LCD té tres números, de dalt a baix, alineats amb les etiquetes de l'esquerra:

1. **SYS mmHg** (dalt, dígits grans): sistòlica.
2. **DIA mmHg** (mig, dígits grans): diastòlica.
3. **PULSE /min** (baix, dígits més petits): pols.

Exemple de referència: pantalla amb `126` / `89` / `101` → `126;89;101`.

Són dígits de 7 segments: vigila les confusions típiques 1↔7, 3↔8↔9, 5↔6, 0↔8 i els reflexos que amaguen un segment. La barra vertical de la dreta (nivells 85-135) és l'indicador de classificació, no un número. El LED de l'esquerra (verd «OK» o taronja) indica si el maneguet estava ben col·locat; si és taronja, apunta-ho al comentari («maneguet mal col·locat»). Si apareix el símbol de batec irregular (cor amb ona) o el de moviment del cos, apunta-ho al comentari.

## Quan és `pendent`

Marca `pendent` si passa qualsevol d'aquestes coses (si no, `confirmat`):

- Algun dígit no es veu clar (reflex, desenfocament, foto tallada, angle).
- Valors fora de rang plausible: SYS 70-250, DIA 40-150, pols 35-180.
- SYS no és clarament més gran que DIA (com a mínim 10 mmHg més).
- La pantalla no mostra una mesura (error `E`, mode memòria amb data o mitjana, pantalla apagada).
- La foto no és d'un tensiòmetre: posa els tres valors buits i comenta-ho.

No inventis mai un valor. Davant del dubte, `pendent`: l'Esteve el confirmarà a la web veient la foto.

## No facis

- No modifiquis `mesures.csv`, `ajustos.json` ni la carpeta `preses/`.
- No esborris ni moguis fotos.
- No donis consells mèdics; com a molt recorda que els llindars d'alerta es configuren a Ajustos de la web.
