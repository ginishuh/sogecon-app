# Security Hardening

본 문서는 현재 레포에 적용된 보안 가드와 운영 권장 설정을 요약합니다.

## CI / 자동화 가드
- 의존성 업데이트: `.github/dependabot.yml`이 npm/pip/GitHub Actions 월간 점검과 advisory 기반 security PR을 관리한다. major는 독립 PR, 자동 병합은 비활성화하며 상세 SLA·waiver 요건은 `docs/dependency_updates.md`를 따른다.
- 품질 게이트 SSOT: `docs/ci_quality_gates.md` (훅·PR CI·보안 스캔 책임 분리)
- Repo Guards(`ops/ci/guards.py`):
  - 금지된 우회 주석 감지(`eslint-disable`, `@ts-ignore`, `# type: ignore`, `# noqa` 등; Alembic env.py의 `E402`만 예외)
  - 파일 600줄 초과 차단
- Python: `ruff`(복잡도/버그베어/pyupgrade), `pyright` strict, `pytest`(PR CI)
- 취약점 스캔: `bandit -r apps/api`, `pip-audit`(두 requirements 모두)
- Web: `pnpm -C apps/web lint`, `pnpm -C apps/web test`, `NEXT_PUBLIC_WEB_API_BASE=https://api.example.com pnpm -C apps/web build`, `pnpm -C apps/web audit --audit-level=high`
- SAST: Semgrep 기본 규칙(`p/ci`)
- 비밀 탐지: Gitleaks

## 애플리케이션 가드
- Next.js 보안 헤더(`apps/web/proxy.ts`, `apps/web/next.config.js`)
  - CSP는 `proxy.ts` 요청 경계에서 nonce를 생성해 주입한다. 프로덕션 기본값: `script-src 'self' 'nonce-<...>' https://www.googletagmanager.com`, `connect-src 'self' https: https://www.google-analytics.com` 등. 인라인 스크립트는 nonce 없이는 실행되지 않는다.
  - `NODE_ENV !== 'production'` 또는 `NEXT_PUBLIC_RELAX_CSP=1` 시에는 HMR/DevTools를 위해 `unsafe-inline`, `unsafe-eval`, `ws:` 및 localhost 오리진을 추가 허용한다.
  - `next.config.js`는 나머지 보조 헤더(HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy 등)를 유지하며 CSP는 덮어쓰지 않는다. Next.js App Router는 FOUC 방지를 위해 인라인 `<style>` 태그를 삽입하므로 `style-src 'self' 'unsafe-inline'`을 예외적으로 허용한다.
- FastAPI 보안 헤더·CSRF 미들웨어(`apps/api/main.py`, `apps/api/csrf.py`)
  - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`
  - 상태 변경 요청(`POST`/`PUT`/`PATCH`/`DELETE`)은 `CsrfOriginMiddleware`가 `Origin`/`Referer`/`Sec-Fetch-Site`를 허용 출처(`CORS_ORIGINS`, `PUBLIC_SITE_URL`, self origin) 기준으로 검증하며, `prod`/`staging`에서 쿠키 인증 요청에 출처 헤더가 모두 없으면 `403 csrf_origin_forbidden`으로 차단한다.
  - 미들웨어 실행 순서는 바깥부터 `GZip → RequestContext → SecurityHeaders → CORS → SlowAPI → Session → CsrfOrigin`으로 배치해 `OPTIONS` preflight가 레이트리밋을 소비하지 않고, 429/403 응답에도 CORS·보안 헤더·`X-Request-Id`가 포함되도록 한다.
- 인증·세션·권한 하드닝:
  - 신규 비밀번호(`activate`, `change-password`, `reset-password`)는 서버에서 최소 8자·UTF-8 72바이트 이하를 강제한다(기존 해시 로그인 호환 유지).
  - 세션 쿠키에 비밀번호 해시 지문(`pwd_fp`)을 포함하고 `_refresh_user_session`에서 매 요청 대조해 비밀번호 변경·재설정 즉시 타 기기 세션을 무효화한다.
  - 복구 이메일 변경(`PUT /me/`)은 현재 비밀번호 재인증(`current_password`, `auth_login` 레이트리밋 공유)을 요구하며, 비밀번호 재설정 토큰에는 `email_fp`를 바인딩해 이메일 변경 시 기존 링크를 즉시 무효화한다.
  - `POST /events/`는 `admin_events`, `DELETE /comments/{id}` 관리 분기는 `admin_posts` 세부 권한을 강제하고, 동문 수첩·열람 요청은 `status == "active"` 회원만 노출한다.
- CORS: `CORS_ORIGINS` 환경 변수 기반 화이트리스트
- 레이트리밋: SlowAPI 기반 per-IP 제한(`RATE_LIMIT_*` 환경변수; 상세 표 참조). 가입 승인 안내 메일은 신청 ID가 경로에 있어도 같은 엔드포인트 한도를 쓰도록 `key_style=endpoint`다.
- Web Push 보강:
   - 구독 endpoint SSRF·타임아웃 방어(`apps/api/push_endpoint.py`): 등록(`POST /notifications/subscriptions`)과 발송(`PyWebPushProvider.send`) 양쪽에서 `https://` + 공인 푸시 제공자 호스트 allowlist(FCM·Mozilla·Apple·WNS·Samsung·Opera) + IP 리터럴/userinfo/비표준 포트 차단을 강제한다. 발송 시에는 DNS 해석 결과의 공용 IP 여부 확인, 리다이렉트 차단(`allow_redirects=False`, `trust_env=False`), 유한 타임아웃(`(3.0, 7.0)`초)을 함께 적용한다.
   - 구독 at-rest 암호화(옵션): `PUSH_ENCRYPT_AT_REST=true`, `PUSH_KEK=base64(32B)` 설정 시 endpoint/p256dh/auth를 AES-GCM으로 암호화 저장(접두사 `enc:v1:`), 조회/삭제는 `endpoint_hash(SHA-256)`로 결정.
   - 로그 프라이버시: 발송 로그는 endpoint의 SHA-256 해시 + 말미 16자만 저장.
   - 죽은 구독 정리: 404/410 응답 시 즉시 폐기, 관리자 `prune-logs`로 오래된 로그 정리.

### 레이트리밋 프로필

| 기능 | 환경 변수 | 기본값 | 적용 경로 |
| --- | --- | --- | --- |
| 전역 기본 | `RATE_LIMIT_DEFAULT` | `120/minute` | SlowAPI 미들웨어 기본값 |
| 로그인(회원/관리자) | `RATE_LIMIT_LOGIN` | `5/minute` | `/auth/member/login`, `/auth/login`, `PUT /me/` 이메일 재인증 (공용 `scope=auth_login`, `key_style=endpoint`), `/auth/member/activate`, `/auth/member/change-password`, `/auth/member/password-reset/confirm` |
| 가입 신청 | `RATE_LIMIT_SIGNUP` | `10/hour` | `POST /auth/member/signup` (`scope=member_signup`, IP 기준) |
| 비밀번호 재설정 메일 요청 | `RATE_LIMIT_PASSWORD_RESET` | `10/hour` | `/auth/member/password-reset/request` (IP 기준) |
| 관리자 알림 발송 | `RATE_LIMIT_NOTIFY_SEND` | `6/minute` | `POST /notifications/admin/notifications/send` |
| Web Push 구독/해지 | `RATE_LIMIT_SUBSCRIBE` | `30/minute` | `POST/DELETE /notifications/subscriptions` |
| 문의 접수 | `RATE_LIMIT_SUPPORT` | `1/minute` | `POST /support/contact` |
| 가입 승인 안내 메일 | `RATE_LIMIT_ACTIVATION_EMAIL` | `10/minute` | `POST /admin/signup-requests/{id}/send-activation-email`, `POST /admin/signup-requests/{id}/reissue-token` (두 엔드포인트가 IP당 한도를 공유, 신청 ID와 무관) |
| 커뮤니티 게시글 작성(멤버) | `RATE_LIMIT_POST_CREATE` | `5/minute` | `POST /posts` (멤버 작성 한정) |
| 동문 수첩 열람 요청 | `RATE_LIMIT_VIEW_REQUEST` | `10/minute` | `POST /members/{id}/view-requests` (대상 ID 무관 공용 `scope=directory_view_request`, IP·회원 ID 이중 제한) |

### 관측/로깅

- `RequestContextMiddleware` 가 요청당 `request_id` 를 생성하고 `X-Request-Id` 헤더로 반환한다.
- `apps/api/logging_utils.py` 의 JSON 라인 로거가 `method`, `path`, `status`, `duration_ms`, `request_id`, `code` 등을 기록한다.
- 예외 핸들러는 `emit_error_event` 로 Sentry에 오류 이벤트를 전송한다(DSN 미설정 시 no-op). 전송 시 `request_id`·`http.method`·`http.path`만 태그에 첨부하고 `code`/`status` 정도만 extra 로 포함해 PII를 배제한다.
- Sentry 연동(`SENTRY_DSN` 설정 시 활성화):
  - `APP_ENV`, `RELEASE` 태그와 `request_id`, `http.method`, `http.path` 태그를 자동 부여한다.
  - 샘플링 기본값은 트레이스 0.05, 프로파일 0.0이며 `SENTRY_TRACES_SAMPLE_RATE`, `SENTRY_PROFILES_SAMPLE_RATE` 로 조정한다.
  - PII 전송 필요 시 `SENTRY_SEND_DEFAULT_PII=true` 로 명시하며, 기본은 비활성화된다.
  - 요청 본문(`max_request_body_size="never"`)과 스택 지역 변수(`include_local_variables=False`)는 보내지 않는다. 둘 다 연락처·비밀번호·활성화 토큰을 그대로 담고, SDK 기본 스크러버는 중첩 값을 가리지 못한다.
  - `before_send`·`before_send_transaction`이 요청 `query_string`·URL·Referer·span URL 데이터의 쿼리 값을 `[Filtered]`로 바꾼다(관리자 회원 검색 `?q=`). 입력값을 메시지에 싣는 예외(DB 계열 `sqlalchemy`·`psycopg` 등, 검증 계열 `pydantic`·`pydantic_core`·`fastapi.exceptions`)는 예외 메시지를 가린다. DB 드라이버 상세(`Key (email)=(...)`)는 `hide_parameters`로도, 검증 오류의 `input_value=...`는 본문 차단으로도 가려지지 않기 때문이다.
  - DB 엔진은 `create_app_engine`에서 `hide_parameters=True`로 만든다. 처리되지 않은 예외의 로그·`emit_error_event` 메시지는 `describe_exception`을 거쳐 DB 예외면 타입과 SQLSTATE, 검증 예외면 타입과 오류 개수만 남긴다. 테스트는 `tests/conftest.py`가 앱 import 전에 `SENTRY_DSN`을 빈 값으로 고정해 셸·`.env`의 실제 DSN을 쓰지 않는다.
  - `RELEASE`는 배포 태그(`deploy-vps.sh -t`)와 같아 Web 릴리스와 같은 값으로 묶인다.
- Web Sentry(`@sentry/nextjs`, `NEXT_PUBLIC_SENTRY_DSN`이 운영 이미지 빌드에 있을 때만 활성화):
  - 환경은 `prod`, 트레이스 샘플링 0.1이며 Session Replay는 쓰지 않는다.
  - v11은 `sendDefaultPii`를 없애고 `dataCollection` 기본값으로 사용자·쿠키·헤더·쿼리·본문·지역 변수를 모두 수집한다. `dataCollection`에서 `userInfo`·`cookies`·`httpBodies`·`urlQueryParams`·`stackFrameVariables`·`databaseQueryData`를 끄고, 헤더는 `accept`·`accept-language`·`content-type`·`user-agent`(응답은 `content-type`)만 허용한다. 옵션 객체는 `satisfies`로 검사해 존재하지 않는 옵션을 컴파일 단계에서 거부한다.
  - 활성화 토큰이 `/activate?token=` 쿼리로, 비밀번호 재설정 토큰이 `/reset-password#token=` fragment로 오가므로 오류 이벤트(요청 URL·헤더·컨텍스트)·span(이름, URL·`url.query`·헤더 배열 속성)·envelope 헤더의 trace transaction·이동 기록(navigation breadcrumb `from`/`to`)의 모든 쿼리·fragment 값을 `[Filtered]`로 바꿔 보낸다. fragment는 HTTP로 전송되지 않지만 브라우저 SDK가 `history.replaceState` 이동을 기록할 때 원문을 담는다. v11 기본 `traceLifecycle: 'stream'`에서는 `beforeSendTransaction`이 무시되므로 `beforeSendSpan`에서 가린다.
  - 서버 런타임은 들어오는 요청 본문을 첨부하지 않는다(`maxRequestBodySize: 'none'`).
  - 소스맵은 빌드 호스트에 로그인된 `sentry` CLI 토큰을 빌드마다 갱신해 메모리로만 받아 BuildKit secret으로 업로드하고(wastelite-suite와 같은 방식), 업로드 후 산출물에서 지워 공개 정적 파일로 배포하지 않는다. 토큰은 build-arg·이미지 레이어·런타임 env에 남지 않는다.
  - 알림 기준(권장): 5분 rolling 5xx 비율 ≥ 5%, 개별 5xx 발생 시 Slack/메일 알림 트리거.

## 운영 권장(추가)
- 경계 레이트리밋: API Gateway/Ingress 레벨에서 IP/토큰 기반 제한(로그인/활성화/알림 발송 강제)
- TLS: HSTS 프리로드 등록 전 도메인·서브도메인 HTTPS 적용 검증
- 비밀 관리: `.env`는 로컬 전용, 운영은 시크릿 매니저 사용(KMS 암호화, 버전/교체 정책)
- 안내 메일 SMTP: Gmail은 `smtp.gmail.com:587` STARTTLS만 사용한다. staging/prod에서 자격증명이 있으면 `SMTP_USE_TLS=false`는 기동 실패다.
- 안내 메일 링크: `PUBLIC_SITE_URL`은 staging/prod에서 공개 https URL이어야 한다. 비우거나 localhost로 두면 기동 실패한다. 로컬 기본값은 `http://localhost:3000`이다.
- 로깅/감사: 요청 ID/사용자 ID/행위/리소스/성공 여부 기록. 민감 데이터 마스킹. 가입 승인 안내 메일 발송은 actor 학번·신청 ID·마스킹된 수신 주소·관련 발급 ID를 `signup_activation_issue_logs`에 남긴다.
- 세션 보안: 운영에서 세션 쿠키 Secure + SameSite=Strict 권장, 로그인 시도 레이트리밋(5/min/IP)
- 키 관리: PUSH_KEK는 시크릿 매니저 관리(KMS 암호화), 주기적 회전(더블 키 + 롤링 기간), 폐기 절차 수립

### Web Push KEK 로테이션 절차(무중단 지향)

목표: at-rest 암호화 키(KEK)를 정기적으로 교체하되, 데이터 무결성과 가용성을 보장.

사전 준비
- 비상 복구: 전체 DB 스냅샷 백업(스키마/데이터), 애플리케이션 이미지 버전 태깅
- 시크릿: `REKEY_OLD_PUSH_KEK`, `REKEY_NEW_PUSH_KEK`(base64-encoded 16/24/32B) 발급·검증
- 점검: 운영이 `PUSH_ENCRYPT_AT_REST=true`인지 확인

단계별 수행
1) 유지보수 창 공지(짧은 창 권장; 쓰기 중단이 어려우면 구독 경로만 일시 차단)
2) 앱은 기존 설정 유지(PUSH_KEK=old). 서버는 정상 서비스 지속
3) 재암호화 수행(op):
   - 명령:
     - 드라이런: `REKEY_OLD_PUSH_KEK=... REKEY_NEW_PUSH_KEK=... python -m ops.rekey_push_kek --dry-run`
     - 실제 실행: `REKEY_OLD_PUSH_KEK=... REKEY_NEW_PUSH_KEK=... python -m ops.rekey_push_kek`
   - 동작: `push_subscriptions`의 `endpoint/p256dh/auth`를 새 KEK로 재암호화. `endpoint_hash`는 평문 기준이므로 변경 없음
   - 성공 기준: 업데이트 건수=총 행수(이미 신규 키로 암호화된 행은 건너뜀)
4) 앱 전환: 환경변수 `PUSH_KEK`를 NEW로 교체 후 롤링 재시작
5) 검증: Admin UI에서 알림 발송(최근 실패/성공·분포 확인). 이상 없으면 유지보수 종료
6) 폐기: OLD 키 파기·감사로그 기록

주의/한계
- 앱은 런타임에서 단일 KEK만 사용하므로 재암호화 완료 후에만 `PUSH_KEK` 전환 권장
- 실패 시 즉시 백업에서 복구(드라이런 결과와 실제 실행 로그를 보관)
- 로그에는 endpoint 해시/말미만 남고 전체값은 기록되지 않음(프라이버시)


## 검토 체크리스트
- [ ] CI가 우회 주석/600줄 초과를 정확히 차단하는가
- [ ] pnpm/pip-audit/semgrep 실패 시 PR이 막히는가
- [ ] 프로덕션에서 CSP(스크립트) 정책이 동작하고 위반이 콘솔에 기록되는가
- [ ] API 응답이 브라우저 캐시에 저장되지 않는가(`no-store`)
