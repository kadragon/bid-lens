# bid-lens

대학 소프트웨어 용역 입찰을 찾는 사람이 나라장터 공고를 모아 보고 변경 이력을 확인할 수 있는 웹 앱입니다. Cloudflare Workers에서 실행하며 수집한 공고는 D1에 저장합니다.

- `/`에서 공고명, 수요기관, 공고일로 검색하고 마감 공고 포함 여부를 선택할 수 있습니다. `GET /api/bids`에서는 검색 결과를 JSON으로 받습니다.
- 매일 한국 시간 오전 9시에 어제와 그제 공고를 수집합니다. 수요기관, 업종, 공고명에 따른 필터를 거치므로 나라장터의 모든 공고가 검색되지는 않습니다.
- `/admin`에서 필터 규칙을 관리하고 날짜를 지정해 누락된 공고를 다시 수집할 수 있습니다.

## 로컬에서 실행하기

CI와 같은 Node.js 22와 [package.json](package.json)에 지정된 pnpm 11.17.0을 사용합니다.

```sh
pnpm install --frozen-lockfile
pnpm migrate:local
pnpm dev
```

`pnpm dev`가 출력한 주소를 열면 처음에는 공고가 없습니다. 데이터를 수집하려면 [.dev.vars.example](.dev.vars.example)을 `.dev.vars`로 복사하고 다음 값을 입력한 뒤 개발 서버를 다시 시작하세요.

- `OPEN_DATA_API_PROXY_URL`과 `OPEN_DATA_X_API_KEY`는 나라장터 OpenAPI 프록시 주소와 인증 키입니다.
- `ADMIN_PASSWORD`는 관리자 계정 `admin`의 비밀번호입니다. 설정하지 않으면 관리자 화면에 접근할 수 없습니다.

관리자 화면에서 수동 수집을 실행하면 외부 API를 호출합니다. 로컬 D1은 운영 데이터베이스와 별개입니다.

## 검사와 배포

`pnpm test`로 테스트를 실행합니다. `pnpm CI`는 타입 검사, Biome 검사, 테스트를 차례로 실행합니다.

[GitHub Actions](.github/workflows/ci.yml)는 `main`에 푸시하면 검사 통과 후 원격 D1 마이그레이션을 적용하고 Worker를 배포합니다. 별도 계정에 배포하려면 [cloudflare.config.ts](cloudflare.config.ts)의 `DB` 바인딩과 [package.json](package.json)의 `migrate:local`, `migrate:remote`에 같은 D1 ID를 지정하고 GitHub Actions에 `CLOUDFLARE_API_TOKEN`을 등록하세요. 위 환경 변수는 Worker 시크릿으로 따로 설정합니다. 자세한 절차는 [운영 가이드](docs/runbook.md)를 참고하세요.

## 코드 구성

[진입점](src/index.ts)에서 HTTP 요청과 예약 작업을 처리합니다. [수집과 필터링](src/collector/), [데이터 저장과 검색](src/db/), [화면과 API](src/web/)로 나뉘며 [migrations/](migrations/)에 D1 스키마 변경 내역이 있습니다.
