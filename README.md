# Milaap

Joins your songs into one DJ-style mix. Created by Happy Arora.

## Turn on automatic updates (one time)

1. On GitHub, make a new **public** repository, for example `milaap`. Updates do not work from a private one.
2. Open **Settings > Actions > General > Workflow permissions**, choose **Read and write permissions**, and save.
3. Install [GitHub Desktop](https://desktop.github.com), clone the empty repository, copy everything in this folder into it (including the `.github` folder), then commit to `main` and push.
4. Open the **Actions** tab and wait for the green tick. The new installer appears under **Releases**.
5. Install Milaap from that release. Only copies installed from a GitHub release update themselves.

## Send an update

Change the code, commit to `main` and push. GitHub tests it, builds it and releases it with a higher version number. Milaap looks for updates when it opens and every 4 hours, downloads them quietly, and shows an "Update is ready" button.

If a test fails, nothing is released, so a broken version cannot reach your users that way.

## Run it from the code

Install [Node.js 22 or newer](https://nodejs.org), then:

```
npm install
npm start
```

`npm test` checks the audio engine. `npm run dist` builds the installer into `dist`.

## The "unknown publisher" warning

Windows shows this for apps without a paid code-signing certificate. Choose **More info > Run anyway**. If you buy a certificate, add it to the repository secrets as `CSC_LINK` and `CSC_KEY_PASSWORD`, and the next release is signed.

## Where things are

| File | What it does |
|---|---|
| `src/engine.js` | Finds the beat and key, plans the blends, makes the mix |
| `src/app.js`, `src/index.html`, `src/styles.css` | The window |
| `main.js` | Files, export, updates |
| `encoder.js` | MP3 export |
| `.github/workflows/release.yml` | Builds and releases on every push |

Uses LAME for JavaScript (LGPL, `src/vendor`), and the Onest and Unbounded fonts (OFL, `src/fonts`).
