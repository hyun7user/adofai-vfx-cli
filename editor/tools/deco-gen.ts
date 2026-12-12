// 장식 PNG 생성기, 레벨 없이 쓰는 단독 실행 입구 (시연·시험용). 코드는 editor/cli/decogen.ts 에 있다.
// 레벨에 쓸 그림은 `vfx deco_gen <할 일> <레벨> …` 로 만든다(레벨 폴더 deco/ 에 저장, 같은 이름 거부, --add 로 장식 추가).
//   node editor/tools/deco-gen.ts help
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../cli/decogen.ts';
export * from '../cli/decogen.ts';

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (e: any) { console.error('오류: ' + (e?.message ?? e)); process.exitCode = 1; }
}
