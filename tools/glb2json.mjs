// After `npm run build`: writes dist/models/<name>.glb.json next to each .glb, for hosts that
// can't serve .glb files (see src/core/loadModel.js). Usage: node tools/glb2json.mjs
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
const dir = 'dist/models';
for (const f of readdirSync(dir).filter((n) => n.endsWith('.glb'))) {
  writeFileSync(`${dir}/${f}.json`, JSON.stringify({ glb: readFileSync(`${dir}/${f}`).toString('base64') }));
  console.log(`${dir}/${f}.json`);
}
