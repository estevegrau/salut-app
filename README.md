# Salut app · pressió arterial i medicació

App web d'ús personal (PWA, s'instal·la al mòbil des del navegador) per portar l'històric de la pressió arterial i controlar la presa de medicació. No té servidor: el codi és a GitHub Pages i **totes les dades són al Dropbox de l'usuari**, a la carpeta d'aplicació `Apps/SalutApp`. El repositori no conté cap dada de salut.

Aparell de referència: **Omron M3 Intellisense** (SYS a dalt, DIA al mig, pols a baix).

## Què fa

- **Avui**: última mesura, medicació del dia amb botons Sí/No, lectures pendents de confirmar, mesura a mà i pujada de foto del tensiòmetre.
- **Gràfiques**: evolució de SYS/DIA/pols amb els llindars, mitjanes (matí, tarda/vespre), percentatge per sobre del llindar i compliment de la medicació.
- **Historial**: taula de mesures (editable) i de preses; exportació CSV i **informe per al metge** imprimible o desable en PDF.
- **Ajustos** (tot es desa a `ajustos.json` de Dropbox): medicaments, dosis i horaris; marge per considerar una presa a temps; interval entre recordatoris; nombre màxim de recordatoris abans de marcar-la «oblidada»; llindars d'alerta (pressió alta, molt alta, baixa, pols, màxim de mesures per dia i per hora).
- **Alertes**: última mesura alta o molt alta, pressió baixa, pols fora de rang, mitjana de 7 dies alta, massa mesures en un dia o en una hora, preses oblidades.
- **Avisos**: amb la web oberta, notificacions del navegador. Amb l'app tancada, **Home Assistant** (vegeu més avall).

## Fitxers a Dropbox (`Apps/SalutApp`)

| Ruta | Contingut |
|---|---|
| `mesures.csv` | `id;data_hora;sistolica;diastolica;pols;foto;estat;comentari` (separador `;`, s'obre directament amb Excel). `estat` = `confirmat` o `pendent` |
| `ajustos.json` | ajustos de l'app, inclosa la pauta compacta per a Home Assistant (`ha_pauta`) |
| `fotos/` | fotos del tensiòmetre |
| `entrades/` | CSV de lectures noves escrits per la skill de Claude; la web els incorpora a `mesures.csv` i els mou a `entrades/processades/` |
| `preses/AAAA-MM-DD/` | un fitxer per resposta: `<data>_<hhmm>_<medicament>__<presa|no_presa|oblidada>__<hhmm resposta>__<web|ha>.json` |

La web escriu `mesures.csv` amb control de revisió de Dropbox, de manera que no trepitja canvis fets alhora des d'un altre lloc.

## Posada en marxa

### 1. GitHub Pages
Settings → Pages → *Deploy from a branch* → `main` / `(root)`. L'adreça serà `https://estevegrau.github.io/salut-app/`. (Amb el compte gratuït de GitHub, Pages només funciona si el repositori és públic; el codi no conté dades personals.)

### 2. App de Dropbox (un sol cop)
1. https://www.dropbox.com/developers/apps → **Create app** → *Scoped access* → **App folder** → nom `SalutApp`.
2. Pestanya **Permissions**: marca `files.metadata.read`, `files.content.read`, `files.content.write` → *Submit*.
3. Pestanya **Settings** → *OAuth 2 / Redirect URIs*: afegeix `https://estevegrau.github.io/salut-app/`.
4. Copia l'**App key** (no cal l'App secret: s'usa OAuth PKCE).
5. A la web: Ajustos → enganxa l'App key → **Connecta amb Dropbox**.

### 3. Instal·lar-la al mòbil
Obre l'adreça amb Chrome → menú ⋮ → *Afegeix a la pantalla d'inici*.

### 4. Skill de Claude per llegir les fotos
`skill/llegeix-tensiometre/SKILL.md`. Es llança a mà («llegeix les fotos de la pressió»). Llegeix les fotos noves de `fotos/`, escriu un CSV a `entrades/` i marca com a `pendent` els valors dubtosos, que es confirmen a la web veient la foto.

### 5. Home Assistant (avisos amb l'app tancada)
`home-assistant/salut_app.yaml` és un *package*:

1. A `configuration.yaml`, dins de `homeassistant:`, afegir `packages: !include_dir_named packages`.
2. Copiar `salut_app.yaml` a `/config/packages/`.
3. A `secrets.yaml`: `salut_dropbox_token_payload: "grant_type=refresh_token&refresh_token=<TOKEN>&client_id=<APP_KEY>"` (la web mostra el token a Ajustos → Home Assistant).
4. Reiniciar Home Assistant.
5. A la web, activar «Avisos amb l'app tancada via Home Assistant» i desar.

Funcionament: HA baixa la pauta de `ajustos.json` cada hora; a l'hora de cada presa envia una notificació al mòbil amb botons **Sí, presa / No**; si no hi ha resposta, repeteix cada *interval* minuts fins al màxim de recordatoris i després la registra com a «oblidada». Les respostes (de HA o de la web) són fitxers a `preses/`, i HA deixa de recordar quan veu que ja s'ha respost des de qualsevol lloc.

## Desenvolupament
Sense dependències ni compilació. Per provar-la en local: `python3 -m http.server` i obrir `http://localhost:8000` (cal afegir aquesta adreça com a Redirect URI a l'app de Dropbox).

*Aquesta app és una eina de registre personal. No substitueix el criteri del metge.*
