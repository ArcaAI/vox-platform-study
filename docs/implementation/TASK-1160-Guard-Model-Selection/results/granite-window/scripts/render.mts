// usage: tsx render.mts in.json out.json ; in: [{id,raw}] -> out: [{id,variants:[...]}] via the PRODUCTION pointerVariants.
import fs from 'node:fs';
import { pointerVariants } from '/Users/taphuynh/Desktop/igglo/ARCAAI/hope-v2/packages/applications/src/services/governed-prompt/governed-pieces.ts';
const rows=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
fs.writeFileSync(process.argv[3],JSON.stringify(rows.map((r:any)=>({id:r.id,variants:pointerVariants(r.raw)}))));
console.log('rendered',rows.length);
