# PDF QuickEdit

Editor rápido 100% client-side para remover ou substituir carimbos, cabeçalhos, rodapés e textos repetidos em PDFs diretamente no navegador, preservando o conteúdo sobreposto, hyperlinks (`/Annots`) e bookmarks (`/Outlines`).

**Privacidade:** sem upload, sem backend, sem telemetria, sem coleta de dados, sem cookies e sem rastreamento. Todo o processamento ocorre localmente na memória do navegador (`ArrayBuffer` / `Blob`).

## Rodar localmente

```bash
npm install
npm run dev
```

## Publicar no GitHub Pages

Como todo o processamento acontece no navegador (`ArrayBuffer` / `Blob`) e o `vite.config.ts` já usa `base: './'`, basta gerar o build estático:

```bash
npm run build
```

E publicar a pasta `dist/` no GitHub Pages (via `gh-pages` ou GitHub Actions `actions/upload-pages-artifact` + `actions/deploy-pages`).

## Subir no ZimaOS (Docker)

```bash
docker compose up -d --build
```

Acesse em `http://192.168.3.100:8088` (ou aponte um proxy no Nginx Proxy Manager para a porta `8088`).
