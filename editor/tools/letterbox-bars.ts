// 레터박스 막대 준비: 레벨 폴더에 흰 단색 PNG(64x64)를 쓰고, 막대 장식 2개를 넣는 `vfx batch` op 를 출력한다.
//   node editor/tools/letterbox-bars.ts <레벨.adofai|레벨 폴더> [--axis h|v] [--tag lb] [--color 000000] [--image lb_bar.png] [--depth -100]
// 레벨 파일(.adofai)은 읽지도 쓰지도 않는다(장식은 출력된 op 를 vfx batch 로 넣는다). PNG 는 레벨 폴더에만 쓴다.
// 막대는 화면 밖(가장자리 바깥)에 숨긴 채(visible false) 들어가고, 매크로 letterbox 가 밀어 넣는다(macros.ts letterboxDecos).
import fs from 'node:fs';
import path from 'node:path';
import { encodePng } from '../cli/png.ts';
import { letterboxDecos } from '../src/core/macros.ts';

const argv = process.argv.slice(2);
const opt = (k: string, d: string) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const target = argv.find((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
if (!target || target === 'help') {
  console.log('node tools/letterbox-bars.ts <레벨.adofai|레벨 폴더> [--axis h|v] [--tag lb] [--color 000000] [--image lb_bar.png] [--depth -100]');
  process.exit(target ? 0 : 2);
}
const folder = /\.adofai$/i.test(target) ? path.dirname(path.resolve(target)) : path.resolve(target);
if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) { console.error(`레벨 폴더가 없습니다: ${folder}`); process.exit(2); }
if (/TUFHelper|steamapps/i.test(folder)) { console.error(`원본 맵·게임 폴더에는 쓰지 않습니다: ${folder} (작업용 복사본에서 하세요)`); process.exit(2); }
const image = opt('image', 'lb_bar.png'), axis = opt('axis', 'h'), tag = opt('tag', 'lb'), color = opt('color', '000000'), depth = Number(opt('depth', '-100'));
if (!/^[\w.-]+\.png$/i.test(image)) { console.error(`--image 는 폴더 안 파일 이름(.png)입니다: ${image}`); process.exit(2); }
const decos = letterboxDecos({ tag, axis, image, color, depth });   // checks axis
const png = encodePng(64, 64, new Uint8Array(64 * 64 * 4).fill(255));
const file = path.join(folder, image);
if (fs.existsSync(file) && !Buffer.from(fs.readFileSync(file)).equals(Buffer.from(png))) {
  console.error(`같은 이름의 다른 파일이 있습니다: ${file} (--image 로 다른 이름을 주세요)`); process.exit(2);
}
fs.writeFileSync(file, png);
const ops = decos.map((deco) => ({ op: 'deco', action: 'add', deco }));
console.log(JSON.stringify(ops));
console.error(`썼음: ${file} (흰 64x64, 색은 장식 color ${color})\n넣기: vfx batch <레벨> '<위 JSON>' --dry-run → 확인 후 저장. 그다음 letterbox 매크로 {"tag":"${tag}","axis":"${axis}"}`);
