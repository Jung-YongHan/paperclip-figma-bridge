# 전체 아키텍처와 데이터 흐름

[English](ARCHITECTURE.md) · [StarUML 편집용 프로젝트](docs/architecture.ko.mdj) · [오프라인 버전 비교](docs/bridge-architecture.html) · [배포 점검표](AGENTS.md)

## 현재 전체 구조 · 0.5.0

맨 위 행을 왼쪽부터 읽고 응답이 Paperclip으로 돌아오는 화살표를 따라가세요. 아래에는 이미지 검수와 배치, 별도로 실행하는 QA 판정 과정을 표시했습니다. 초록색은 추가, 파란색은 수정, 주황색은 제약을 뜻합니다.

[![Paperclip, 로컬 브리지, Antigravity, Figma의 전체 입출력](docs/architecture.ko.svg)](docs/architecture.ko.svg)

**0.5.0의 변경점** 디자이너 도구 두 개가 기존 대기열을 사용합니다. 고정된 MCP 호출 경로가 CLI OAuth 인증을 재사용해 플랜을 대조하고 등록 전에 생성 결과를 기록합니다. 일반 작업에서는 파일 생성을 계속 금지합니다.

HTML 파일을 내려받아 열면 언어를 바꾸고 변경 전후의 전체 구조를 같은 배율로 비교할 수 있습니다. 아래의 각 버전에서도 해당 시점의 전체 구성도를 펼쳐 볼 수 있습니다.

### StarUML에서 편집하기

[한국어 모델](docs/architecture.ko.mdj) 또는 [영어 모델](docs/architecture.en.mdj)의 **Download raw file**을 누르고 StarUML에서 **File → Open**으로 여세요. 도형, 관계와 메시지를 각각 편집할 수 있습니다.

1. **전체 구조**에서 브리지의 경계와 컴포넌트 간 의존 관계를 봅니다. 화살표는 사용하는 컴포넌트를 가리킵니다.
2. **MCP 도구 입출력**에는 등록 별칭을 포함한 도구 21개를 인터페이스 4개로 나눴습니다. 각 연산을 선택하면 문서에서 인수와 반환값을 확인할 수 있습니다.
3. **실행 순서**에서 작업 조회, PNG 열람, 이미지 배치, 오프라인 판정 과정을 시간 순서대로 봅니다.
4. **데이터 흐름**에서 이미지 검수와 배치 때 전달하는 요청과 결과를 확인합니다. 두 그림을 보려면 StarUML의 데이터 흐름도 기능이 필요합니다.
5. **이전 버전**에는 당시의 전체 컴포넌트 구성이 있습니다. 각 버전의 모델을 선택하면 문제, 변경, 검증, 한계를 읽을 수 있습니다.

두 프로젝트는 자동 생성됩니다. 직접 편집한 내용은 `npm run architecture` 실행 전에 별도 파일로 보관하세요.

<details>
<summary>요청 처리와 PNG 열람, 오프라인 판정 경로 자세히 보기</summary>

[브리지](README.ko.md)는 인증을 마친 Antigravity CLI와 같은 컴퓨터에서 실행됩니다. 실선은 도구 요청이 Figma에 도달하고 결과가 돌아오는 경로입니다. 점선은 **0.4.6**에서 `place`에 추가한 전송 경로입니다. CLI가 일회용 업로드 주소를 발급받으면 브리지가 등록 이미지를 Figma에 직접 전송하고 배치 확인 응답을 검사합니다.

```mermaid
flowchart TD
    P["Paperclip 에이전트"] -->|"도구 이름과 인수"| B["로컬 MCP 브리지"]
    B -->|"범위를 지정한 요청"| A["Antigravity CLI"]
    A -->|"인증된 도구 호출"| F["Figma MCP와 디자인 파일"]
    F -->|"도구 결과 또는 업로드 주소"| A
    A -->|"도구 이벤트와 보고서"| B
    B -->|"로컬 응답, 작업 ID 또는 stat 결과"| P
    B -.->|"0.4.6 · place · HTTPS POST 한 번"| F
    F -.->|"이미지 해시와 노드 ID"| B
```

### 브리지 내부의 입력과 출력

[서버](server.mjs)가 로컬 연결과 [도구 인수](actions.mjs)를 검사합니다. 로컬 조회는 즉시 응답합니다. 원격 요청을 접수하면 대기 중이어도 `jobId`를 반환합니다. [대기열](queue.mjs)의 기본 한도는 실행 2건, 대기 16건입니다. 읽기는 동시에 실행할 수 있습니다. 쓰기 중에는 같은 프로세스에서 해당 파일의 다른 작업이 대기합니다.

```mermaid
flowchart TD
    I["MCP 요청"] --> G["토큰과 스키마 검사"]
    G -->|"ping · files · assets"| L["상태, 한도, 등록 목록"]
    G -->|"jobs · stat"| J["현재 대기열과 작업 상태"]
    G -->|"원격 호출"| T["요청별 권한 확인"]
    T -->|"접수"| Q["실행 한도와 파일 잠금 확인"]
    Q -->|"대기 또는 실행"| J
    Q -->|"실행 가능"| R["작업 유형 선택"]
    R -->|"노드 조회"| N["CLI로 검수"]
    R -->|"기타 호출"| W["CLI 조회 또는 편집"]
    R -->|"create_file 또는 register_file"| M["별칭과 용량 잠금"]
    M -->|"생성 전용"| H["whoami와 허용 플랜·프로젝트 대조"]
    H -->|"POST 전 requestId 기록"| C["create_new_file 1회"]
    C -->|"키 불명"| X["outcome_unknown 재생성 차단"]
    C -->|"file_key 저장"| D1["영속 생성 기록"]
    M -->|"승인 URL 또는 저장된 결과"| D1
    D1 -->|"편집기와 메타데이터 확인"| E["등록 정보 원자적 저장 및 백업"]
    E -->|"files와 stat"| J
    R -->|"place"| K["교체 시 필수 인수와 빈 사각형 확인"]
    K -->|"승인된 도구 · 선택적 eager"| U["CLI로 업로드 주소 발급"]
    K -->|"도구 검사 실패"| Y
    N -->|"본문 응답"| V["구조와 화면 확인 범위 판정"]
    N -->|"대용량 응답"| S["실행, 파일, 노드, 단계 대조"]
    S -->|"복구한 메타데이터"| V
    S -->|"복구한 PNG"| D["뷰어에서 복사본 검수"]
    D -->|"실제 화면 관찰 결과"| V
    U -->|"일회용 주소"| H["범위, 주소, 해시 대조"]
    IMG["등록 이미지 데이터"] --> H
    H -->|"검증 통과"| F["0.4.6 · Figma에 POST 한 번"]
    F -->|"해시와 노드 대조 완료"| C["배치 노드 읽기 전용 검수"]
    F -->|"HTTP 200과 해시, 노드 필드 미인식"| R["페이지·교체 대상 또는 단일 추가 노드와 이미지 채움 대조"]
    R -->|"일치"| C
    R -->|"근거 누락 또는 충돌"| Y
    H -->|"before_post"| Y["uploadPhase · visualCheck · toolCheck"]
    F -->|"post_unconfirmed"| Y
    C -->|"placed"| Y
    Y --> O["작업 이력"]
    W -->|"CLI 보고서"| O
    V -->|"검증 범위와 경고"| O
    O -->|"stat"| Z["작업 상태와 결과"]
    V -->|"review · handoff"| K["작업별 이미지 캐시"]
```

| 처리 경로 | 도구 | 입력과 출력 |
| --- | --- | --- |
| 로컬 | `ping`, `files`, `assets`, `jobs`, `stat` | 상태, 등록 목록, 대기 순번 또는 작업 결과를 반환합니다. 대기·실행 중에는 처음 받은 `jobId`로 5초 이상 간격을 두고 `stat`을 조회합니다. |
| 기본 조회 | `who`, `peek` 파일 단위 호출 | CLI가 Figma 계정 상태나 파일 개요를 조회합니다. `who`에는 파일이 필요 없습니다. |
| 노드 조회 | `peek`, `review`, `handoff` | 노드 ID로 [검수 대상](inspect.mjs)을 지정합니다. 보고서는 메타데이터, 이미지 검수 범위와 확인한 섹션을 구분합니다. `partial`은 미확인 범위가 남은 종료 상태입니다. |
| 일반 편집 | `draft`, `wire`, `revise`, `edit`, `flow`, `component`, `tokens`, `proto` | 초안 모드와 대상 파일의 쓰기 권한이 필요합니다. [CLI 보고서](execution.mjs)에 변경 내역이 담깁니다. 결과물은 별도로 검수합니다. |
| 이미지 배치 | `place` | [등록 이미지](assets.mjs)를 새 프레임이나 교체 가능한 사각형에 배치합니다. [업로드 결과](upload.mjs)에서 배치 여부와 시각 검증 여부를 구분합니다. |

**쓰기 결과가 불확실할 때** — `post_unconfirmed`이면 이미 파일이 변경됐을 수 있습니다. 쓰기 상태가 `outcome_unknown`이면 같은 파일에서 대기 중인 쓰기가 취소됩니다. 다음 편집에 앞서 페이지와 대상 노드를 확인하세요. 확인을 위해 이미지를 다시 전송하지 마세요.

### 에이전트의 PNG 직접 열람

[복구 모듈](spill.mjs)은 저장된 응답이 현재 작업에 속하는지 확인하고 디코딩합니다. [뷰어](viewer.mjs)는 복사본을 검수합니다. 같은 컴퓨터의 신뢰할 수 있는 에이전트는 `review`나 `handoff`에서 캐시한 대상 또는 비교 이미지의 [임시 PNG](preview.mjs)를 요청할 수 있습니다. 해당 노드와 일치하는 경로만 열고, 열람이 실패해도 정리를 요청합니다. 캐시는 최대 5분간 유지됩니다. `place`의 내부 검수는 미리보기를 제공하지 않습니다.

```mermaid
flowchart TD
    K["캐시된 대상 또는 비교 PNG"] --> Q["stat · 작업과 파일 확인"]
    Q -->|"includeImages"| M["MCP 이미지 블록"]
    Q -->|"imageMode=file"| T["해당 노드의 임시 파일 경로"]
    T -->|"read_file"| P["Paperclip 에이전트"]
    P -->|"stat · imageMode=release"| X["파일과 캐시 정리"]
    K -->|"만료 또는 조기 제거"| X
    X -->|"정리 요청 시"| Z["released / cleanup_failed"]
```

### 업무 한 건의 오프라인 QA 판정 · 0.4.6

[오프라인 판정기](qa/README.md)는 별도로 실행됩니다. 내보낸 업무 한 건을 표준 입력으로 받아 JSON 요약을 표준 출력으로 보냅니다. 파일의 진위를 확인하거나 Figma를 열거나 업무를 재개하거나 승인할 수 없습니다.

```mermaid
flowchart TD
    E["업무, 판정 기준, 전체 댓글"] --> Q["qa/regrade.mjs"]
    Q -->|"유효한 입력"| T["담당자 댓글을 시간순으로 정렬"]
    Q -->|"잘못된 입력"| X["종료 1 · 입력 오류"]
    T --> R["항목별 최신 결과와 출처"]
    T --> W["이전 실패, 중단 및 충돌"]
    T --> U["업로드 및 시각 검수 경고"]
    R --> S["완료 상태와 최종 기록 대조"]
    W --> S
    U --> S
    S -->|"전체 통과, 충돌 없음"| C["0 · reported_complete"]
    S -->|"누락 또는 경고"| N["2 · needs_review"]
```

</details>

## 도구 21개의 입력과 출력

기본 도구 9개에 초안 모드에서 Design 편집 9개와 파일 관리 2개, 짧은 등록 별칭 1개가 추가됩니다. Design 편집은 쓰기 권한이 필요합니다. 파일 별칭을 명시하세요.

### 로컬 호출 · 즉시 반환

`content[0].text`의 JSON 문자열을 읽습니다. 표의 ‘—’는 해당 열에 넣을 인수가 없다는 뜻입니다.

| 도구 | 필수 인수 | 선택 인수 | 반환 내용 |
| --- | --- | --- | --- |
| `ping` | — | — | `service`, `version`, `draftMode`, `running`, `activeJobs`, `queuedJobs`, `maxConcurrent`, `maxQueued`, `message`. 브리지 연결만 확인합니다. |
| `files` | — | — | 브리지 범위, 별칭, 이름, 편집기, 기본 여부, 쓰기 권한, 등록 상태·시각, 지원 작업. |
| `assets` | — | — | `assets[]`에 `name`, `mime`, `bytes`(크기), `sha256`을 담습니다. 경로와 파일 내용은 공개하지 않습니다. |
| `jobs` | — | `offset` 0 이상, `limit` 1~100 | `activeJobs`, `queuedJobs`, `total`, `offset`, `limit`, `items[]`, `nextOffset`. 기본값은 0과 50이며 `nextOffset`이 `null`이면 마지막입니다. |
| `stat` | `jobId` | `includeImages` 또는 `imageMode` | 작업 상태와 종료 시점의 `result`. 이미지 요청은 아래 절차를 따릅니다. |

### Figma 읽기 · stat으로 결과 확인

| 도구 | 필수 인수 | 선택 인수 | 결과 보고 |
| --- | --- | --- | --- |
| `who` | — | — | 개인 식별 정보를 제외한 Figma 인증 여부, 요금제와 좌석 유형 |
| `peek` | — | `file`, `nodeId`, `sections` | 파일의 페이지 이름·ID 또는 지정한 노드의 메타데이터, 크기, 하위 ID |
| `review` | `nodeId` | `file`, `sections`, `compareId`, `platform`, `focus` | 시각 검수 결과, 레이어 근거, 확인 범위와 선택한 비교 대상의 결과 |
| `handoff` | `nodeId` | `file`, `platform` | `evidence`에 레이아웃, 토큰, 상호작용, 인수 기준과 미결 사항을 담은 마크다운 명세 |

`sections`를 쓰려면 `nodeId`가 필요합니다. 대상 자체를 제외하고 확인된 하위 ID를 중복 없이 1~12개 넣습니다. `compareId`는 같은 파일 안의 다른 노드입니다. `platform`은 `web`, `ios`, `android`, `all` 중 하나이며 `focus`는 유니코드 코드 포인트 기준 600자 이내입니다.

### Figma 쓰기 · stat으로 결과 확인

| 도구 | 필수 인수 | 선택 인수 | 결과 보고 |
| --- | --- | --- | --- |
| `draft` | `title`, `width`, `height`, `brief` | `file` | 편집 가능한 새 고해상도 시안과 확인한 `sectionIds` |
| `wire` | `title`, `width`, `height`, `brief` | `file` | Auto Layout 기반의 새 와이어프레임과 확인한 `sectionIds` |
| `revise` | `nodeId`, `title`, `brief` | `file` | 원본 프레임은 보존하고 수정한 복제본의 링크 반환 |
| `edit` | `nodeId`, `before`, `after` | `file` | 잠기지 않은 텍스트 노드 한 개에서 현재 문구가 정확히 일치할 때 교체한 결과 |
| `flow` | `title`, `steps` | `file`, `edges` | 편집 가능한 흐름도와 단계·연결선 확인 근거 |
| `component` | `title`, `variants` | `file`, `property` | 복제한 프레임이 하나면 로컬 컴포넌트, 여러 개면 변형 세트 |
| `tokens` | `collection`과 항목 한 개 이상 | `file`, `colors`, `spacing`, `textStyles` | 생성하거나 재사용한 로컬 변수와 텍스트 스타일. 같은 이름의 값이 다르면 거절합니다. |
| `proto` | `links` | `file` | 같은 페이지에서 추가한 프로토타입 연결. 실제 재생은 별도로 확인합니다. |
| `place` | `asset` | `file`, `nodeId`, `replaceFill` | 새 프레임 또는 빈 사각형에 이미지가 배치됐다는 응답과 별도의 시각 검수 결과 · 전송 전 실패 시 `reason`과 선택적 `toolCheck` · 영수증 판독 실패 시 `receiptCheck` 및 `post_unconfirmed` 상태 유지 독립 조회로 확인하면 선택적 `placementProof` 반환. 불확실하면 선택적 `readbackCheck`로 원인 구분 |

**입력 조건**

- `title`과 `collection`은 한 줄 80자, `brief`는 2,400자 이내입니다. 화면 크기는 정수로 `width` 240~2,560, `height` 240~3,000입니다. `before`는 현재 문구와 일치하고 `after`와 달라야 하며 각각 1,000자 이내입니다.
- `steps`에는 고유한 `id`와 `label`을 담은 객체를 1~24개 넣습니다. 선택 인수 `kind`는 `start`, `step`, `decision`, `exception`, `end` 중 하나입니다. `edges`는 최대 48개로, `from`과 `to`에 서로 다른 단계 ID를 지정합니다. `label`과 `kind`(`forward`, `exception`, `return`)는 선택입니다.
- `variants`에는 `nodeId`와 `value` 쌍을 1~12개 넣습니다. ID와 값은 각각 중복될 수 없습니다. `property` 기본값은 `State`입니다.
- `colors`(최대 48개)와 `spacing`(최대 40개)의 각 항목에는 `name`과 `value`가 필요합니다. 값은 각각 `#RRGGBB`, 0~4,096입니다. `textStyles`는 최대 21개이며 각 항목에 `name`, `family`, `style`, `size`(1~512), `lineHeight`(1~1,024)가 필요합니다.
- `links`는 1~24개입니다. 각 항목에 서로 다른 노드 ID인 `from`과 `to`, `trigger`(`click` 또는 `hover`), `transition`(`instant`, `dissolve`, `smart`)을 지정합니다. 출발 노드와 트리거의 조합은 한 번만 쓰며 기존 트리거는 보존합니다.
- `asset`에는 8 MiB 이하로 등록한 정적 PNG, JPEG 또는 WebP의 별칭을 넣습니다. 새 프레임을 만들 때는 대상 지정 인수 두 개를 생략합니다. 잠기지 않은 빈 사각형을 채우려면 해당 `nodeId`와 `replaceFill: true`를 함께 넣습니다.

### 대기열과 종료 상태

접수되면 `jobId`, `operation`, `status`, `submittedAt`, `pollWith: "stat"`, `pollAfterSeconds: 5`가 반환됩니다. `who`를 제외하면 `file`도 포함됩니다. 같은 ID로 5초 이상 간격을 두고 조회합니다. `review`와 `handoff`는 공개용 `queueRef`도 반환합니다. 두 작업의 `jobs` 목록에는 비공개 `jobId`를 제외하고 `queueRef`만 표시합니다.

기본 한도는 동시 실행 2건, 대기 16건입니다. 읽기끼리는 동시에 실행할 수 있습니다. 쓰는 동안 같은 파일의 다른 작업은 대기하며 독립된 파일의 작업은 계속 진행할 수 있습니다. `jobs`는 실행 중인 작업부터 보여 줍니다. 시각은 ISO 8601 UTC 형식입니다.

| `status` | 의미와 후속 조치 |
| --- | --- |
| `queued` | 접수 후 대기 중입니다. `stat`과 `jobs`에서 1부터 시작하는 `queuePosition`을 확인합니다. |
| `running` | `startedAt`에 실행을 시작했습니다. 상태 조회를 계속합니다. |
| `reported_completed` | `result.ok: true`로 완료를 보고했습니다. 승인 전에 근거와 실제 산출물을 확인합니다. |
| `partial` | 읽기 작업이 일부만 확인하고 끝났습니다. 확인 범위와 누락된 섹션을 기록합니다. |
| `failed` | `result.message`를 확인하고 `reasons`나 `report`가 있으면 함께 살펴봅니다. |
| `outcome_unknown` | 쓰기가 이미 반영됐을 수 있습니다. 같은 파일에서 대기하던 쓰기는 취소됩니다. 추가 편집 전에 대상 파일을 확인합니다. |
| `cancelled` | 대기하던 작업이 취소됐습니다. 해당 결과에 의존하는 작업을 보류합니다. |

종료 상태가 되면 조회를 멈추고 `finishedAt`과 `result`를 확인합니다. 종료 기록은 메모리에 최대 30분간 보관하며 기록 한도 초과나 프로세스 종료로 더 일찍 사라질 수 있습니다. 인수 오류, 즉시 실행할 수 없는 요청의 대기열 초과, 잘못되거나 만료된 ID 등으로 호출이 거절되면 `isError: true`와 JSON 본문의 `error`가 반환됩니다. 접수 전 거절된 요청에는 작업 ID가 없습니다. 오류, 시간 초과, 응답 유실 시 쓰기를 자동 반복하지 않습니다.

### 검수 근거, PNG 열람과 업로드 상태

- `result.report`가 있으면 `outcome`(`completed`, `blocked`, `failed`), `tools`, `evidence`, `figmaUrl`을 확인합니다. ID와 개수가 `evidence` 본문에만 있을 수 있습니다. 최종 상태는 작업의 `status`를 기준으로 합니다.
- 노드 조회 보고서에는 `metadata`(`complete`, `summary`, `none`), `sectionIds`, `attemptedSections`, `checkedSections`가 포함될 수 있습니다. 시각 검수에는 `pixels`(`full`, `sections`, `none`)가, 비교 시에는 `referencePixels`가 추가됩니다. 복구 과정에서 `result.structure`, `recovery`, `recoveryDetails`, `warnings`가 추가될 수 있습니다.
- `review`나 `handoff`가 `reported_completed` 또는 `partial`로 끝나고 `result.imageNodes`가 있으면 `stat` 호출당 한 가지 이미지 전달 방식을 고릅니다. `includeImages: true`는 캐시가 있을 때 MCP 이미지 블록을 추가합니다. 캐시가 사라졌다면 `imagesUnavailable: true`가 반환될 수 있습니다. 실제 이미지가 보일 때만 직접 열람으로 기록합니다.
- `imageMode: "file"`은 `jobId`, `status`, `imageStatus`를 담은 별도 응답을 반환합니다. `ready`가 되면 같은 신뢰 호스트에서 대상과 일치하는 `imageFiles[].path`만 `read_file`로 엽니다. 캐시는 최장 5분간 보관되며 `imageExpiresAt`보다 일찍 만료될 수 있습니다. 열람 성공 여부와 관계없이 즉시 `imageMode: "release"`를 호출하고 `released` 또는 `cleanup_failed`를 확인합니다. 그 밖의 상태는 `pending`과 `unavailable`입니다. 경로, 작업 ID, 이미지 데이터는 공개하지 않습니다.
- `place`의 `result.uploadPhase`는 `before_post`(이미지 POST 전), `post_unconfirmed`(반영 가능성이 있어 재전송 없이 확인), `placed`(`nodeId`가 포함된 배치 응답)로 구분됩니다. 실패 시 `reason`과 `httpStatus`가 포함될 수 있습니다. 배치가 확인돼도 `visualCheck: "unverified"`일 수 있습니다. `reported_full`은 같은 노드에서 메타데이터와 전체 스크린샷 검수가 모두 성공한 경우에만 표시됩니다. 선택적 `placementProof=post_and_readback`은 HTTP 200의 단일 이미지 해시와 등록 원본의 SHA-1 또는 SHA-256, 변경 없는 SHA-256 등록 정보, Figma의 실제 이미지 채움이 모두 일치할 때만 반환합니다. macOS의 새 프레임은 기존 최상위 노드가 511개 이하여야 하며 같은 페이지에서 기존 순서를 유지한 채 노드가 하나만 추가돼야 합니다. 목록 확인 실패 시 전송을 중단합니다. 교체 시 사전에 확인한 사각형과 페이지가 일치해야 합니다. 매 조회에서 같은 세션의 실행 전 훅과 완료 이벤트가 한 건씩 일치해야 하며 임시 훅 파일은 조회 후 제거합니다. Windows에서는 직접 받은 영수증만 사용합니다. 노드가 누락돼도 재전송하지 않습니다. `readbackCheck`는 범위·응답 구조·해시·등록·조회·노드 대조 실패를 구분합니다.

### 파일 작업 · 초안 모드

| 도구 | 필수 | 선택 | 출력 |
| --- | --- | --- | --- |
| `create_file` | `alias` `name` `requestId` | `editorType` `target` | 작업 접수 후 별칭·링크·등록 결과, 부분 완료 또는 결과 불명 상태를 조회합니다. |
| `reg_file` | `alias` `url` | — | register_file과 같은 등록 작업을 접수하는 짧은 별칭입니다. |
| `register_file` | `alias` `url` | — | 작업 접수 후 검증된 읽기 전용 등록 결과를 조회합니다. |

고정 호출 경로가 공식 스킬을 읽고 검증한 인수만 공식 MCP에 전송합니다. SQLite로 프로세스 간 등록 변경을 직렬화합니다. 응답 유실 시 발송 기록을 유지하고 키가 확인되면 등록만 복구합니다. 두 저장소를 함께 백업합니다. 과거 항목은 별칭을 이름으로 쓰며 시각은 null일 수 있습니다. 읽기 전용 플러그인 검사는 이후 편집 성공을 보장하지 않습니다. [정책과 복구](MANAGED-FILES.md).

# 버전별 전체 구조와 변경 이력


## 0.5.0 · 파일 관리 및 생성 기록 복구

<details>
<summary>전체 구조 · 0.5.0</summary>

![전체 구조 · 0.5.0](docs/history/0.5.0.ko.svg)

</details>

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant S as SQLite + JSON
    participant F as Figma MCP
    P->>B: create_file 또는 승인된 register_file
    B->>F: 신규 파일의 whoami
    F-->>B: 플랜 키와 좌석
    B->>S: 별칭 및 requestId 예약
    opt 승인된 신규 요청
        B->>F: create_new_file 한 번
        F-->>B: file_key와 URL 또는 응답 유실
        B->>S: 키 기록 또는 미확정 생성 차단
    end
    B->>F: 확인된 키로 메타데이터 조회
    F-->>B: 편집기와 접근 확인
    B->>S: 백업 후 등록 정보 교체
    B-->>P: stat과 files
```

- **문제** 매번 관리자가 파일을 준비해야 했고 응답 유실 시 중복 생성 위험이 있었습니다.
- **변경** 플랜과 프로젝트를 고정하고 요청과 생성 결과를 기록한 뒤 확인한 키를 등록합니다. 대기열과 CLI OAuth를 재사용합니다.
- **검증** 모의 환경에서 동시 생성, 중복 ID, 등록 실패와 응답 유실을 검증했습니다. 실제 Design 파일 두 개에서 플랜 확인, 자동 등록, 편집, PNG 열람과 재시작 후 보존을 확인했습니다. 한 파일을 재등록해 읽기 전용 차단과 즉시 조회도 검증했습니다. 이미지 배치 후 CLI 읽기 요청에 toolSummary를 명시해 재전송 없이 새 프레임과 원본 해시를 확인했습니다.
- **한계** 공개판 생성은 기본 비활성입니다. 실환경 검증은 플랜의 Design 초안에 한정했습니다. 기존 파일은 승인 또는 이력이 필요하며 FigJam·Slides는 파일 단위 peek만 지원합니다.

## 0.4.7 · 이미지 교체 전 검증과 도구 오류 구분

<details>
<summary>전체 구성도 · 0.4.7</summary>

![전체 구성도 · 0.4.7](docs/history/0.4.7.ko.svg)

</details>

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as 브리지
    participant A as Antigravity
    participant F as Figma
    P->>B: place · 이미지 별칭과 대상
    opt macOS 새 프레임
        B->>A: 예약 전 최상위 노드 조회
        A->>F: use_figma
        F-->>A: 페이지와 노드 순서
        A-->>B: 확인된 목록
    end
    B->>A: 기존 인증과 도구 사용
    opt 기존 사각형 교체
        A->>F: use_figma · fileKey, code, description
        F-->>A: 대상 ID와 페이지
    end
    A->>F: 허용된 경우 upload_assets 한 번
    F-->>A: 예약 결과
    A-->>B: 도구 실행 기록과 예약 결과
    alt 검사 실패
        B-->>P: before_post · reason과 선택적 toolCheck
    else 예약 및 대상 검증 성공
        B->>F: 이미지 한 번 전송
        F-->>B: 배치 결과
        opt HTTP 200에 해시 포함, 노드 필드 미인식
            B->>A: 대상 또는 유일한 추가 노드 조회
            A->>F: 일치하는 인수로 use_figma 실행
            F-->>A: 노드, 페이지와 이미지 해시
            A-->>B: 훅과 세션, 도구 응답 대조
        end
        B-->>P: uploadPhase와 검수 여부 또는 선택적 receiptCheck
    end
```

- **문제** 지연 로딩 중 파일을 읽으면 예약 검사가 중단될 수 있습니다. 교체 전 확인에 필수인 description이 명시되지 않았고 여러 실패가 같은 오류로 표시됐습니다. 해시만으로 노드를 특정할 수 없습니다.
- **변경** 기존 세 도구를 선택적으로 미리 불러옵니다. 브리지는 교체 전 확인에 설명을 포함하고, 전송 전에 거부된 이벤트와 전송 후 판독하지 못한 영수증을 고정된 코드로 구분합니다. 별도 읽기로 누락된 노드 ID를 확인합니다.
- **검증** 모의 직접 호출과 래퍼 호출에서 필수 인수, 승인되지 않은 파일 읽기 차단, 설정 복원과 실패 응답을 확인했습니다. 모의 영수증에서 단일 POST, 고정 진단 코드와 응답 비공개 처리를 검사했습니다. 형제 추가 충돌, 잘못된 대상, 세션 불일치 차단을 모의 검증했습니다. macOS에서 별도 PNG로 교체와 새 프레임을 각각 시험해 placed와 post_and_readback을 확인했습니다. 담당자가 미리보기 두 건을 직접 열어 내용과 비율을 대조하고 파일을 해제했습니다. CLI가 긴 코드를 생략하므로 조회당 512자 이내로 제한합니다.
- **한계** 설정 변경은 전역 CLI에 적용됩니다. 앞서 미확정으로 끝난 작업은 그대로 보존합니다. 새 시험 결과로 과거 응답을 소급 확정할 수 없습니다. 근거가 부족하거나 충돌하면 미확정으로 유지합니다.

## 0.4.6 · 이미지 데이터 전송과 이전 QA 검증 기록 보존

<details>
<summary>전체 구성도 · 0.4.6</summary>

![전체 구성도 · 0.4.6](docs/history/0.4.6.ko.svg)

</details>

### 이미지 전송 주체

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: 변경 전
    B-->>A: 임시 파일을 건네고 CLI에 업로드 요청
    A-->>F: 실제 파일 전송 여부 미확인
    Note over P,F: 변경 후
    P->>B: 등록 이미지 배치 요청
    B->>A: 전송 주소 발급 요청
    A->>F: upload_assets 한 번 호출
    F->>A: 일회용 업로드 주소 발급
    A->>B: 대상 정보와 도구 응답 반환
    B->>B: 출처와 대상, 등록 이미지 검증
    B->>F: 이미지 본문 한 번 전송
    F->>B: 배치 노드와 이미지 해시 반환
    B->>A: 별도 화면 검수 요청
```

### 오프라인 판정

```mermaid
sequenceDiagram
    participant E as JSON
    participant Q as 댓글 확인
    participant C as 판정 기준
    participant R as 결과
    Note over E,R: 변경 전
    E-->>Q: 마지막 댓글만 확인
    Q-->>R: 앞선 검증 근거 누락 가능
    Note over E,R: 변경 후
    E->>Q: 한 업무의 댓글을 JSON으로 입력
    Q->>C: 담당자 확인과 시간순 정리
    C->>C: 실패 기록 보존과 충돌 표시
    C->>R: 작업 재개 없이 결과 출력
```

- **문제** 기존에는 CLI에 로컬 이미지 경로와 업로드 지시를 전달했습니다. `upload_assets`로 업로드 주소를 발급받아도 실제 전송 여부를 확인할 수 없었습니다. 별도의 QA 판정 과정에서는 마지막 댓글만 읽으면 이전 검증 기록을 놓칠 수 있었습니다.
- **변경** [업로드 처리 모듈](upload.mjs)에서 CLI가 업로드 주소를 발급받고 브리지가 이미지 데이터를 HTTPS로 한 번 전송하도록 역할을 나눴습니다. 브리지는 도구 이벤트, 세션, 파일, 대상 노드와 전송 주소를 확인한 뒤 등록 이미지의 해시를 다시 대조합니다. [오프라인 판정기](qa/regrade.mjs)는 같은 담당자의 이전 확인 결과를 유지하고 각 근거가 나온 위치를 기록하며 상충하는 내용을 표시합니다.
- **검증** [업로드 테스트](upload.test.mjs)는 CLI와 HTTPS 서버를 모의 실행해 전송이 중단된 경우와 배치는 확인됐지만 시각 검수가 끝나지 않은 경우 등을 점검합니다. [QA 테스트](qa/regrade.test.mjs)는 보완 댓글, ID 충돌, 이전 중단 기록과 업로드 결과가 불확실한 경우를 다룹니다.
- **한계** 배치 확인 응답으로 이미지 해시와 노드 ID를 확인할 수 있습니다. 시각 검수 결과는 `visualCheck`에서 따로 확인해야 합니다. 모의 전송만으로 실제 Figma 업로드 성공 여부를 판단할 수 없습니다. 판정기는 입력의 진위를 확인하거나 캔버스를 검사하거나 업무를 재개할 수 없습니다.

<details>
<summary>업로드와 실패 처리 상세 경로</summary>

### 0.4.6 적용 전후의 이미지 배치 과정

```mermaid
sequenceDiagram
    participant P as Paperclip 에이전트
    participant B as 로컬 브리지
    participant A as Antigravity CLI
    participant F as Figma
    Note over P,F: 기존 처리 과정
    P->>B: 등록한 이미지 이름으로 배치 요청
    B->>A: 로컬 이미지를 준비하고 업로드 요청
    A->>F: 업로드 주소 발급 요청
    F-->>A: 일회용 URL 반환
    Note over B,F: 브리지에 이미지 데이터를 전송하는 단계가 없었음
    A-->>B: 작업 차단 또는 결과 불확실 보고
    B-->>P: stat 조회 시 작업 결과 반환
    Note over P,F: 버전 0.4.6
    P->>B: 등록한 이미지 이름으로 배치 요청
    B->>A: 등록 파일에 쓸 일회용 업로드 주소 발급 요청
    opt 교체 가능한 사각형의 채우기를 바꾸는 경우
        A->>F: 지정한 대상을 편집 없이 확인
        F-->>A: 교체 가능한 노드와 페이지 반환
    end
    A->>F: upload_assets 한 번 호출
    F-->>A: 일회용 URL 반환
    A-->>B: 해당 요청의 도구 이벤트 전달
    alt 발급 내역 또는 이미지 검증 실패
        B-->>P: before_post / 이미지 데이터 미전송
    else 검증 통과
        B->>F: 등록 이미지를 POST로 한 번 전송
        alt 확인 응답 누락 또는 내용 불일치
            B-->>P: post_unconfirmed / 쓰기를 보류하고 반영 여부 확인
        else 응답에서 배치 결과 확인
            F-->>B: 이미지 해시와 노드 ID 반환
            B->>A: 해당 노드의 읽기 전용 검수 요청
            A->>F: 메타데이터와 스크린샷 조회
            F-->>A: 확보한 검증 근거 반환
            A-->>B: 시각 검수 범위 보고
            B-->>P: placed / reported_full 또는 unverified
        end
    end
```

`post_unconfirmed`가 나오면 이미지를 다시 보내지 마세요. 페이지에 새 레이어가 생겼는지, 대상의 채우기가 바뀌었는지 확인하세요. `placed`이면서 `visualCheck=unverified`이면 이미 배치된 노드를 검수하세요. 브리지는 리디렉션을 따르지 않으며 작업 결과에 서명된 URL을 포함하지 않습니다.

</details>

## 0.4.5 · 에이전트의 캐시 PNG 직접 열람

<details>
<summary>전체 구성도 · 0.4.5</summary>

![전체 구성도 · 0.4.5](docs/history/0.4.5.ko.svg)

</details>

### 디자이너 직접 열람

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: 변경 전
    B-->>P: 클라이언트가 Base64 텍스트만 표시
    Note over P,F: 변경 후
    P->>B: 이번 검수의 임시 PNG 요청
    B->>P: 요청 노드의 PNG 경로 반환
    P->>P: 같은 컴퓨터에서 read_file로 열람
    P->>B: 열람 후 임시 사본 해제
```

- **문제** 클라이언트가 MCP 이미지를 Base64 텍스트로 표시하면 브리지 뷰어가 검수를 마친 뒤에도 에이전트는 실제 이미지를 볼 수 없었습니다.
- **변경** [미리보기 모듈](preview.mjs)은 요청에 따라 검수 대상과 비교 기준의 PNG를 임시 파일로 제공합니다. `review`와 `handoff` 작업은 `jobs`에서 `queueRef`로 식별할 수 있습니다. 요청한 에이전트는 비공개 `jobId`와 `imageMode=file`로 `stat`을 호출하고 대상과 일치하는 경로만 `read_file`로 연 뒤 `imageMode=release`로 정리를 요청합니다.
- **검증** [복구 테스트](recovery.test.mjs)는 동시 작업, 비교 이미지, 요청 외 섹션 제외와 파일 별칭 변경 후 무효화를 점검합니다. [미리보기 테스트](preview.test.mjs)는 파일 정리 과정을 확인합니다.
- **한계** 파일 방식은 같은 컴퓨터에서 실행되는 신뢰할 수 있는 에이전트에만 사용합니다. 같은 로컬 계정의 다른 프로세스도 파일에 접근할 수 있습니다. 캐시는 최대 5분간 유지되며 더 일찍 만료될 수 있습니다. 직접 열람과 파일 정리 결과를 각각 기록하세요.

## 0.4.4 · 뷰어가 올바른 이미지를 열었는지 확인

<details>
<summary>전체 구성도 · 0.4.4</summary>

![전체 구성도 · 0.4.4](docs/history/0.4.4.ko.svg)

</details>

### 내부 뷰어 검증

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: 변경 전
    B-->>B: 이미지 복구 후 열람 여부 미확인
    Note over P,F: 변경 후
    B->>B: 검수 사본에 확인 숫자 추가
    B->>A: 내부 뷰어에 검수 사본 전달
    A->>B: 읽은 숫자와 관찰 내용 반환
    B->>P: 검수 범위 전달
```

- **문제** PNG 데이터를 복구해도 뷰어가 해당 이미지를 실제로 열었는지 확인할 근거가 부족할 수 있었습니다.
- **변경** [뷰어](viewer.mjs)는 임시 복사본마다 정확한 파일 경로를 지정합니다. 지원하는 PNG 형식이면 디자인 아래에 임의의 여섯 자리 숫자를 붙입니다. 응답의 숫자가 일치하는지, 기본 이미지 읽기 도구의 실행 기록과 시각적 관찰 내용이 있는지 확인합니다. 원본과 캐시의 PNG는 그대로 유지합니다.
- **검증** [뷰어 테스트](viewer.test.mjs)는 임시 복사본 처리 과정을 점검합니다. [독립 실행 검사](viewer-check.mjs)는 Figma 파일에 접근하지 않고 자체 생성한 이미지로 설정된 뷰어를 검사합니다.
- **한계** 독립 실행 검사는 뷰어의 동작만 확인합니다. 숫자 확인 영역이 없는 이미지도 인식 가능한 이미지 읽기 이벤트와 관찰 내용이 있어야 합니다. Paperclip 에이전트의 직접 열람 여부는 별도로 확인해야 합니다.

## 0.4.3 · 스크린샷 복구 형식 확대

<details>
<summary>전체 구성도 · 0.4.3</summary>

![전체 구성도 · 0.4.3](docs/history/0.4.3.ko.svg)

</details>

### 스크린샷 복구

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: 변경 전
    A-->>B: 이미지 저장 안내 불일치
    Note over P,F: 변경 후
    A->>B: 미디어를 해당 도구 호출과 연결
    B->>B: 중복 경로 정리 및 PNG 해석
    B->>P: 복구와 열람 여부를 따로 기록
```

- **문제** 안내 문구가 바뀌거나 경로가 반복되거나 로컬 파일 경로와 링크가 함께 표시되면 유효한 스크린샷을 인식하지 못할 수 있었습니다.
- **변경** [도구 이벤트 분석 모듈](spill.mjs)은 파일 참조를 실제 실행 단계와 대조합니다. [검수 모듈](inspect.mjs)은 응답에서 직접 검수한 섹션을 유지하고 뷰어에 루트와 누락 섹션을 전달합니다. `--review-brief` 옵션으로 별도 메타데이터 조회 작업을 건너뛸 수 있습니다.
- **검증** [분석 테스트](spill.test.mjs)는 반복되거나 서로 충돌하는 파일 참조를 다룹니다. [복구 테스트](recovery.test.mjs)는 뷰어가 전체 프레임을 확인하지 못하더라도 이미 검증한 섹션의 기록이 남는지 점검합니다.
- **한계** 이미지 상태가 `decoded`여도 실제 열람 여부는 확인되지 않을 수 있습니다. 브리지는 모호한 파일 참조를 거부하며 미리보기 링크에 접속하지 않습니다.

## 0.4.2 · 저장된 미디어 인식과 진단 결과 요약

<details>
<summary>전체 구성도 · 0.4.2</summary>

![전체 구성도 · 0.4.2](docs/history/0.4.2.ko.svg)

</details>

### 레이어 구조 복구

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: 변경 전
    A-->>B: 도구 호출을 찾아도 파일 경로 미확인
    Note over P,F: 변경 후
    A->>B: 단계별 응답과 저장 안내 수신
    B->>B: 해당 실행 단계의 경로 확인
    B->>P: 메타데이터와 화면 확인 범위 분리
```

- **문제** CLI가 대용량 결과를 저장하면서 대괄호로 감싼 미디어 안내를 반환하거나 파일 경로를 생략하는 경우가 있었습니다.
- **변경** [복구 모듈](spill.mjs)은 알려진 미디어 파일 이름을 인식합니다. 크기 제한으로 응답에 파일 위치가 없으면 해당 실행 단계의 지정 폴더를 확인합니다. [검증 도구](verify.mjs)에 메타데이터와 스크린샷 진단을 간략히 표시하는 `--inspect-brief`를 추가했습니다.
- **검증** [분석 테스트](spill.test.mjs)는 파일 위치 누락, 대괄호 안내와 동시 작업 간 격리를 다룹니다. [검증 도구 테스트](verify.test.mjs)는 요약 출력에 표시되는 필드를 확인합니다.
- **한계** 도구 이벤트가 일치해도 해당 파일은 복구 후보에 불과합니다. 파일의 접근 범위와 내용 검증을 통과해야 합니다. 메타데이터를 모두 확보해도 스크린샷 검수는 부분 완료로 끝날 수 있습니다.

# 초기 설계 이력

아래는 공개 브리지의 설계에 바탕이 된 초기 구현 기록입니다. 버전 번호는 설계가 바뀐 시점을 표시하며, 같은 번호의 공개 배포본이나 Git 태그가 있다는 뜻은 아닙니다. 당시의 모듈 일부는 현재 저장소에 남아 있지 않을 수 있습니다.

## 0.4.1 · 현재 CLI 실행에서 생성된 응답 복구

<details>
<summary>전체 구성도 · 0.4.1</summary>

![전체 구성도 · 0.4.1](docs/history/0.4.1.ko.svg)

</details>

### 작업별 임시 응답 복구

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: 변경 전
    B-->>F: 선택형 REST 조회에 별도 토큰 필요
    Note over P,F: 변경 후
    A->>B: 현재 대화의 도구 이벤트 수신
    B->>B: 파일·노드·도구·경로 대조
    B->>B: 출처가 확인된 응답만 열기
```

- **문제** 대용량 MCP 응답은 본문에서 빠지고 디스크에 저장되기도 했습니다. 대체 경로로 선택할 수 있던 REST 방식에는 별도의 Figma 인증 정보가 필요했습니다.
- **변경** REST 대체 경로와 별도 캡처 도구를 제거했습니다. `spill.mjs`에서 CLI 이벤트로 대화, 도구, 파일, 노드와 실행 단계를 식별하기 시작했습니다. `spill-file.mjs`는 로컬 파일을 검사하고 `payload.mjs`는 검증을 통과한 결과를 디코딩합니다.
- **검증** 당시 패키지에는 복구, 파일 격리, 응답 데이터 처리 테스트가 포함되어 있습니다. 복구 통계는 일치한 이벤트, 검증을 통과한 파일, 디코딩된 이미지와 실제 열람이 확인된 이미지를 구분합니다.
- **한계** 일부 CLI 안내 형식을 인식하지 못했습니다. 도구 이벤트가 일치해도 검증을 통과한 파일이 한 건도 없을 수 있었습니다.

## 0.4.0 · 부분 조회 결과와 대기열 상태 표시

<details>
<summary>전체 구성도 · 0.4.0</summary>

![전체 구성도 · 0.4.0](docs/history/0.4.0.ko.svg)

</details>

### 영역별 조회

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: 변경 전
    F-->>A: 전체 응답이 인라인 한도 초과
    Note over P,F: 변경 후
    P->>B: 알고 있는 하위 노드 ID 전달
    B->>A: 작은 영역으로 나눠 요청
    A->>F: 영역별 조회
    B->>P: 확인된 범위와 누락 목록 반환
```

- **문제** 큰 프레임은 응답 본문의 크기 제한을 초과할 수 있었습니다. 에이전트가 대기와 실행 상태를 구분하고 흐름도에서 복귀 경로를 추적할 방법도 필요했습니다.
- **변경** `inspect.mjs`에 섹션 확인과 종료 상태 `partial`을 추가했습니다. `actions.mjs`에 초안 모드의 18번째 도구로 `jobs`를 추가하고 `stat.includeImages`를 지원했습니다. `queue.mjs`의 시각 표기 형식을 통일했습니다. `recipe.mjs`에서는 진행 경로, 예외 분기와 복귀 경로를 분리했습니다. 기본 MCP 조회를 보완하는 REST 조회 옵션도 추가했습니다.
- **검증** 검수와 대기열 테스트는 섹션 누락, 대기 순번과 완료 시각을 확인합니다. 흐름도 테스트는 연결선 경로를 점검합니다.
- **한계** 요청한 섹션을 모두 확인해도 전체 스크린샷을 확보하지 못했다면 화면 전체의 배치는 미검증으로 남습니다. REST 조회 옵션은 이 초기 버전에만 있었습니다.

## 0.3.1 · 동시 실행 한도와 대기 한도 설정

<details>
<summary>전체 구성도 · 0.3.1</summary>

![전체 구성도 · 0.3.1](docs/history/0.3.1.ko.svg)

</details>

### 실행 한도 설정

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: 변경 전
    B-->>B: CLI 동시 실행 한도 최대 4건
    Note over P,F: 변경 후
    B->>B: 동시 실행과 대기 한도를 따로 설정
    P->>B: ping으로 적용된 설정 조회
    B->>A: 설정 범위 안에서 작업 실행
```

- **문제** 초기 대기열은 상한이 고정되어 있었고 명령줄에서는 동시 실행 수만 지정할 수 있었습니다.
- **변경** `server.mjs`와 `queue.mjs`가 설정 파일이나 명령줄 옵션에서 두 한도를 모두 받도록 했습니다. 실행 중인 각 작업에 개별 취소 제어기를 추가했습니다. 한 번에 처리할 수 있는 작업 수 설정에 따라 이력 보관 용량도 늘어나도록 했습니다.
- **검증** 동시 실행 테스트는 사용자 지정 한도와 대기 한도가 0인 경우를 다룹니다. 병렬 읽기 검사로 두 조회의 실행 시간이 겹치는지 확인할 수 있습니다.
- **한계** 한도는 작업 건수 기준이므로 에이전트 한 명이 실행 슬롯 두 개를 모두 사용할 수 있습니다. 한도를 늘려도 같은 파일에 대한 접근 충돌 규칙은 유지됩니다.

## 0.3.0 · 독립 작업의 동시 실행

<details>
<summary>전체 구성도 · 0.3.0</summary>

![전체 구성도 · 0.3.0](docs/history/0.3.0.ko.svg)

</details>

### 작업 대기열

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: 변경 전
    P-->>B: 한 건 실행 중 후속 요청 거절
    Note over P,F: 변경 후
    P->>B: 요청별로 작업 접수
    B->>B: 같은 파일의 충돌 작업 대기
    B->>A: 독립 작업 기본 두 건 동시 실행
```

- **문제** 작업 한 건이 실행 중이면 다른 디자이너는 독립적인 읽기 요청도 제출할 수 없었습니다.
- **변경** `queue.mjs`에 기본 실행 2건, 대기 16건의 대기열을 도입했습니다. 독립적인 읽기와 서로 다른 파일의 쓰기를 동시에 실행할 수 있게 했습니다. 쓰기 작업은 해당 파일을 단독으로 사용하며, 결과가 불확실하면 같은 파일에서 대기하던 쓰기가 취소됩니다.
- **검증** 동시 실행 테스트는 읽기 작업의 병렬 실행, 파일 접근 충돌과 취소를 다룹니다. `verify.mjs --parallel-read`로 확인된 두 노드의 병렬 조회를 검사할 수 있게 했습니다.
- **한계** 작업 순서는 실행 중인 브리지 프로세스 하나에서만 제어합니다. 수동 편집이나 다른 프로세스를 통한 요청은 제어 범위 밖입니다.

## 0.2.0 · 로컬 브리지를 통한 디자인 작업 지원

<details>
<summary>전체 구성도 · 0.2.0</summary>

![전체 구성도 · 0.2.0](docs/history/0.2.0.ko.svg)

</details>

### 기본 요청 경로

```mermaid
sequenceDiagram
    participant P as Paperclip
    participant B as Bridge
    participant A as Antigravity
    participant F as Figma
    Note over P,F: 요구사항
    P-->>P: 인증된 CLI를 통한 디자인 도구 필요
    Note over P,F: 기준 구조
    P->>B: 작업과 파일 별칭 전달
    B->>A: 격리된 CLI 실행
    A->>F: 인증된 Figma 도구 호출
    P->>B: stat으로 작업 결과 확인
```

- **문제** Paperclip 에이전트가 인증을 마친 기존 CLI 세션으로 디자인 작업을 수행할 방법이 필요했습니다.
- **변경** `server.mjs`가 로컬 MCP 요청을 받아 샌드박스에서 CLI를 실행했습니다. `actions.mjs`에 조회·상태 도구 8개와 선택적으로 활성화하는 쓰기 도구 9개를 정의했습니다. `files.mjs`와 `assets.mjs`가 등록된 이름으로 파일과 이미지를 찾았습니다. 후속 빌드에서 `peek`의 범위를 응답 본문에 포함된 메타데이터 한 건으로 제한하고 특정 노드의 읽기 검사를 추가했습니다.
- **검증** 도구 정의와 서버 테스트에서 초안 모드의 도구 17개 구성과 동시 실행을 한 건으로 제한하는 동작을 확인할 수 있습니다.
- **한계** 작업이 실행 중일 때 두 번째 원격 요청은 거절됐습니다. 별도의 PNG 내보내기 도구는 검수 중인 에이전트에게 응답 본문으로 이미지를 제공할 수 없었습니다.
