# Architecture release checklist · 아키텍처 배포 점검표

## Every version

1. Set the version in `package.json`. Check the bridge, CLI, Figma and QA changes against the previous design. Include changes to payloads, permissions, queueing, storage, cleanup, errors and limits.
2. Update the current overview in both [English](ARCHITECTURE.md) and [Korean](ARCHITECTURE.ko.md) including the current version, flowcharts, and required and optional tool inputs and outputs. Keep the public build independent of private deployments.
3. Prepend a matching section to each history. Use the existing format `## x.y.z · Title` with an expandable full diagram pointing to `docs/history/x.y.z.en.svg` or `docs/history/x.y.z.ko.svg`. Include a Mermaid sequence for the affected path and the four single-line bullets **Problem**, **Change**, **Evidence**, **Limits**. Pair them with **문제**, **변경**, **검증**, **한계**. Keep participant IDs, edges and order consistent. Describe what was confirmed with fixtures and what remains to be checked live.
4. Add an explicit release to `scripts/diagram.mjs`. Keep the same positions when possible. Update the entire snapshot, marking additions, changes and constraints. Show both directions of communication. If only documentation changed, reuse the previous structure and say why. Keep earlier snapshots accurate for their own version.
5. Extend the version list, features and notes in `scripts/uml-project.mjs`. Update native interface, sequence and data flow views as needed. Include both generated `.mdj` projects. Run `npm run architecture`, then `npm run architecture:check` and `npm test`. Check both languages and the before/after switch in `docs/bridge-architecture.html`. Review diagrams and the generated diff. Commit the two guides, scripts, current images, history and offline viewer together. Generated files under `docs/` are built locally without a network connection.
6. Exclude credentials, local paths, private identifiers, real design links, logs and private QA records. Keep examples generic. Do not treat an upload reservation as a receipt or a receipt as a visual check.

## 버전을 올릴 때마다

1. `package.json`의 버전을 갱신하고 이전 구조와 비교합니다. 브리지, CLI, Figma, QA의 입출력과 권한, 대기열, 저장·삭제, 오류 처리, 한도의 변화를 확인합니다.
2. [한국어](ARCHITECTURE.ko.md)와 [영어](ARCHITECTURE.md) 문서에서 현재 버전과 전체 흐름도, 도구별 필수·선택 인수와 반환값을 함께 갱신합니다. 공개판은 사내 환경과 독립적으로 동작해야 합니다.
3. 이력 맨 위에 `## x.y.z · 제목` 항목을 추가합니다. 버전별 전체 그림을 `docs/history/x.y.z.ko.svg`와 `docs/history/x.y.z.en.svg`에서 불러오고 변경된 경로는 Mermaid 시퀀스로 설명합니다. **문제**, **변경**, **검증**, **한계**를 각각 한 줄로 적습니다. 영문과 국문의 참여자 ID, 화살표와 순서를 맞추고 모의 검증 결과와 실환경에서 확인할 항목을 구분합니다.
4. `scripts/diagram.mjs`에 새 버전을 명시합니다. 가능하면 기존 위치를 유지하면서 요청과 응답이 모두 보이도록 전체 그림을 갱신하고 추가·수정·제약을 표시합니다. 구조가 같으면 그 이유를 기록하고 이전 구조를 재사용합니다. 과거 시점의 구조를 보존합니다.
5. `scripts/uml-project.mjs`에 버전, 기능과 변경 요약을 추가하고 인터페이스, 시퀀스, 데이터 흐름도를 대조합니다. 두 언어의 `.mdj`도 함께 배포합니다. `npm run architecture`, `npm run architecture:check`, `npm test` 순으로 실행합니다. `docs/bridge-architecture.html`의 언어와 변경 전후 전환을 확인합니다. 그림과 변경 내역을 검토하고 두 문서, 스크립트, 현재·과거 구성도와 오프라인 뷰어를 같은 커밋에 담습니다. `docs/` 파일은 네트워크 없이 생성됩니다.
6. 인증 정보, 로컬 경로, 비공개 식별자, 실제 디자인 링크, 로그와 사내 QA 기록은 공개하지 않습니다. 업로드 예약, 배치 응답, 실제 이미지 열람을 구분합니다.
