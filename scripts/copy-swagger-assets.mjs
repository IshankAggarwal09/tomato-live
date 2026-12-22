import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getAbsoluteFSPath } from 'swagger-ui-dist';

const distDir = getAbsoluteFSPath();
const outDir = path.resolve('public/swagger-assets');

mkdirSync(outDir, { recursive: true });

for (const file of ['swagger-ui.css', 'swagger-ui-bundle.js', 'swagger-ui-standalone-preset.js']) {
  copyFileSync(path.join(distDir, file), path.join(outDir, file));
}

const initScript = `window.addEventListener('load', function () {
  window.ui = SwaggerUIBundle({
    url: '/openapi.json',
    dom_id: '#swagger-ui',
    presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
    layout: 'StandaloneLayout',
    persistAuthorization: true,
    validatorUrl: null,
  });
});
`;

writeFileSync(path.join(outDir, 'swagger-init.js'), initScript, 'utf8');
console.log('Copied Swagger UI assets to public/swagger-assets');
