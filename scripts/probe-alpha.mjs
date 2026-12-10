import fs from 'node:fs';
import { PNG } from 'pngjs';
const files = ['decor-tree-99.png','decor-tree-layer5.png','decor-tree-11.png','decor-snowman-2220.png','decor-snowman-1-0.png','decor-snowman-0.png'];
for (const f of files) {
  const p = PNG.sync.read(fs.readFileSync('assets-src/'+f));
  let a0=0,a255=0,amin=255;
  for (let i=3;i<p.data.length;i+=4){ const a=p.data[i]; if(a===0)a0++; if(a===255)a255++; if(a<amin)amin=a; }
  const corner = [3, p.data.length-0];
  const c = (x,y)=>{const i=(y*p.width+x)*4;return [p.data[i],p.data[i+1],p.data[i+2],p.data[i+3]];};
  console.log(f, p.width+'x'+p.height, 'transparent', a0, 'opaque', a255, 'minAlpha', amin, 'corner', c(2,2), 'center', c(p.width>>1,p.height>>1));
}
