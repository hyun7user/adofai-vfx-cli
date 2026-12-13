# deco — 장식 넣기·고치기와 그림 만들기(vfx_deco_gen)

크기(size·u·scale)와 Camera 좌표는 coords 주제. 여러 개는 vfx_batch 의 deco op 로 한 번에(edit 주제).

## 보기
- `vfx_deco_list(level, tag?, limit?, all?)`: id·태그·이미지·깊이. tag 로 거른다.
- `vfx_deco_show(level, ids | tag, all?)`: 필드 전체(위치·피벗·크기·회전·깊이·투명도·색·시차·마스킹·이미지·글자 …), 안 넣은 필드, 그 태그를 움직이는 이벤트. tag = 그 태그를 가진 장식 모두.

## 넣기·고치기 (모두 dry_run 먼저, 결과의 새 id 를 쓴다)
- `vfx_deco_add(level, deco)`: 이미지 장식 하나. `deco.image`(레벨 폴더 기준 파일 이름)는 필수. 나머지는 게임 필드 이름 그대로(tag, depth, visible, position, relativeTo, rotation, opacity, color, parallax …), 안 준 필드는 실측 기본값(relativeTo Camera, gen/storyboard.json decoDefaults — visible 기본 false). 예 `{"image":"star.png","tag":"st1","size":10,"depth":-1,"visible":false}`. 이미지 파일이 폴더에 없으면 비슷한 이름을 알려 주고 거부(force 면 그래도 넣음). 결과 ids 에 새 장식 id, dry_run preview 에 최종 장식 필드.
- `vfx_deco_set(level, ids | tag, set?, add?, unset?)`: position·pivotOffset·scale·rotation·depth·opacity·color·parallax·parallaxOffset·lockRotation·lockScale·visible(또는 hidden)·maskingType·decorationImage(image)·글자 장식 decText(text)·font·오브젝트 장식 필드. tag = 그 태그의 장식 모두. add 는 각 장식의 지금 값에 더한다(숫자 또는 [dx,dy], 빼려면 음수). 필드 종류·enum·색·범위·이미지 파일을 검사한다. 장식 id 는 내용 기반이라 결과 ids(같은 순서)에 새 id 가 나온다.
- `vfx_deco_tag(level, ids, add?, rm?)`: 태그 하나를 붙이거나(add) 떼거나(rm) 둘 다. 태그는 공백 없는 한 단어(공백은 태그 구분자). 태그가 바뀌면 id 도 바뀐다.
- `vfx_deco_rename_tag(level, from, to)`: 그 태그를 가진 장식(tag)과 이벤트(tag·eventTag) 모두에서 한 번에 바꾼다. 쓰는 곳이 없으면 거부. to 는 공백 없이.
- `vfx_deco_rm(level, ids)`: 장식 id(d…)만 지운다(이벤트는 vfx_rm). 그 태그를 움직이는 이벤트가 남아 있으면 검증이 저장을 막는다.
- 움직임은 매크로로: md(MoveDecorations)·stagger·grid·ring·spinSteps·everyBeat, 플랫 bgSplit·waveLayers·shapePop·lineSplit·flatWipe, 이미지 교체 imageSwap·imageSequence(`vfx_macros name=…`). 레시피는 `vfx_help ref="adofai-effects/references/techniques/deco.md"`.
- 넣은 뒤 vfx_state_at(그 박)으로 장식·이미지를 확인 → game_capture.

## 그림 만들기 vfx_deco_gen
남의 이미지를 가져오지 않고 투명 PNG 를 코드로 그린다(플랫 디자인 장식용). base 색 하나에서 팔레트(bg bg2 deep main soft light white accent)가 나온다. 사용 예·도형표·manifest 표: `vfx_help ref="adofai-effects/references/decorations.md"`.
- action:
  - `shape` 도형 하나: heart star circle ring diamond sparkle sunburst line stripes grid vignette frame glow particles.
  - `set` base 색 하나로 팔레트 묶음 16장. `curves` 곡선 프리셋 7장.
  - `path` 선·곡선: d = SVG path(M/L/H/V/Q/T/C/S/A/Z, 예 "M0 0 C40 -60 120 60 160 0"), 또는 preset(ribbon spiral heart-curve heart-curve-fill wave-dash arc-brush zigzag), 또는 spec(PathDoc JSON 파일 `{size, viewBox?, layers:[{d, stroke?, fill?}]}`). 굵기·끝·이음·점선·그라데이션·taper·글로우·채우기는 options. size = 캔버스 "512x512".
  - `split` 화면 전체를 덮는 단색 조각 count 장(mode radial | stripes-h | stripes-v | diagonal | slash | shards, 기본 radial; count 기본 radial 8 · 띠 6 · slash 4 · shards 9; slash = "/" 사선 띠, 바깥 띠일수록 더 멀리 빠짐 — bgSplit preset slash 재료). 모두 제자리면 틈 없는 한 장. manifest piece = center·pivot(회전 기준점)·outward(바깥 방향) — 갈라지는 연출(bgSplit) 재료.
  - `waveband` 코사인 물결 띠. 폭 = 파장의 정수 배라 이음새 없이 흘린다. layers N(1~12, 기본 1)이면 뒤→앞 색·높이·위상이 다른 N층. manifest layer = order·wavelengthPx·baseHeightScreen·loopCam·speed (waveLayers 재료).
  - `palette` 팔레트 색만(level 불필요). `list` 그 폴더 manifest 의 그림.
- 색 color: "#ff66aa" · "base" · "base:light" · "base:dark:0.5" · "base:comp" · 팔레트 역할 이름. shape 의 size = 픽셀 크기(숫자).
- 저장: `<레벨 폴더>/<out, 기본 deco>/` 에 PNG + manifest.json(파일·크기·색·권장 size/depth·만든 명령; 출시 전 검사가 deco-gen 그림으로 셈). 같은 이름 파일이 있으면 아무것도 쓰지 않고 오류 → name·prefix(set·curves 묶음을 여러 벌 만들 때)로 다른 이름, 일부러 다시 그리면 overwrite(그 그림을 쓰는 장식도 바뀜).
- add=true: 만든 그림마다 vfx_batch 의 deco add(권장 size = 화면 너비 %, depth, Camera, tag `deco_<이름>`; tag 는 그림이 하나면 바꾸고 여럿이면 덧붙임, deco = 모든 장식에 덮어쓸 필드 예 `{"position":[0,2],"depth":-3,"size":10}`). 편집 기록 1개라 vfx_undo 로 통째로 되돌린다.
- frames=N(path, 2~120): 1/N…N/N 만큼 그린 N장 + imageSequence 인자(gapMs = beats 박(기본 2) ÷ N, 레벨 BPM). add 면 첫 프레임만 장식으로, beat 를 주면 처음엔 숨겼다가 박 beat 에 보이게 + imageSequence.
- dry_run 먼저(아무것도 쓰지 않고 그림 목록과 batch 미리보기).
- options(그 밖의 그리기 옵션, CLI 이름 그대로; true → --키, false → --no-키, 배열 → a,b):
  - 도형: stroke glow style(fill|outline) points inner rays angle period width cell count rotation screen("1920x1080") alpha seed color2 glow-color colors aa.
  - 선: width cap(butt|round|square) join(round|bevel|miter) miter-limit dash([12,8]) dash-offset gradient(["light","main"]) taper([0.2,1]) taper-len glow glow-color glow-alpha fill fill-gradient fill-radial fill-angle fill-rule(evenodd|nonzero) stroke(false = 선 없음).
  - 빛 면(feather·glow·innerGlow·칸 알파 [u,색,알파]·radial center/radius/aspect)은 spec 문서의 fill 에. view([x,y,w,h]) pad progress scale.
  - split: angle(radial 첫 경계, 0° = 위·시계 방향 / diagonal 띠 방향) center([0.5,0.5]) colors(번갈아 칠할 색) grow(1) bleed(4) seed depth. 그림 조각: source(그림 png, 레벨 폴더 기준) at([x,y] 그림 중심 Camera 좌표) crack(금 간 그림 한 장 더, 선 굵기 px) crack-color min-alpha(0.03) glass(true = 빛나는 유리 파편: 가장자리 하이라이트·윤기·반짝이) glass-rim(7) glass-alpha(0.85) glass-light(-135 = 왼쪽 위) glass-sheen(0.18) glass-sparkle(8 px) glass-color.
  - waveband: wavelength amp phase base-height side(below|above) line-width line-color seed depth min-width.
- 그림 품질 원칙: 스케치는 따라 그리지 않고 재해석, 빛은 선이 아니라 글로우·후광·반투명 면으로(`vfx_help ref="adofai-effects/references/scenes.md" section="3"`).
