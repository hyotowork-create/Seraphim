# KSA-FLOW — 자금집행·내부통제 시스템 설계기획서

> **용도**: 이 문서를 Claude Code 프로젝트 루트에 `SPEC.md`로 두고, 아래 "구현 순서"대로 마일스톤 단위 지시.
> **원본 참고**: 통합 자금집행·내부통제 아키텍처(홈택스→ERP→승인→은행). 본 문서는 이를 **소규모 사단법인(직원 2~5명) 규모로 축소·현실화**한 버전.

---

## 0. 설계 원칙 (축소 판단 근거)

| 원본(대기업 ERP) | KSA-FLOW (현실화) | 이유 |
|---|---|---|
| 홈택스 API 실시간 연동 | 홈택스 **엑셀 다운로드 → 업로드 파싱** | 공식 API는 세무대리인용, 상용API(팝빌)는 유료 — Phase 2 어댑터로 유보 |
| 펌뱅킹 자동 수집 | 은행 **거래내역 엑셀 업로드 → 자동 대사** | 펌뱅킹 계약 불필요, 월 1~2회 업로드로 충분 |
| 자동 이체 실행 | **대량이체 파일 생성** → 인터넷뱅킹 수동 업로드 | 출금이체 API는 기관계약 필요, 소규모엔 과잉 |
| 그룹웨어 위임전결 엔진 | **금액 기준 2단계 결재** (전결 규정 설정값) | 결재선 3인 이내 |
| 별도 모바일 앱 | **반응형 웹 + 이메일 승인 링크** | 앱 배포 비용 제거 |

유지하는 핵심 사상: **① 증빙이 먼저, 지출은 증빙에서 파생 ② 모든 단계에 잔액·권한 Gate ③ Maker ≠ Checker ≠ 최종승인 ④ 감사로그 append-only**

---

## 1. 기술 스택

- **Next.js 14+ (App Router) + TypeScript** — 단일 리포지토리 풀스택
- **DB**: SQLite + Prisma (5인 이하 조직에 충분, 파일 백업 용이. 추후 PostgreSQL 전환 가능하도록 Prisma 스키마에 SQLite 전용 기능 사용 금지)
- **인증**: NextAuth — 이메일+비밀번호(credentials). 세션 기반, 역할은 DB
- **UI**: Tailwind CSS + shadcn/ui, 모바일 우선 반응형
- **파일 저장**: 로컬 `./storage/evidences/` (PDF·이미지·엑셀 원본 보관, SHA-256 해시 기록)
- **엑셀 파싱**: `xlsx`(SheetJS) — 홈택스·은행 내역 파싱, 이체파일 생성
- **배포**: 단일 VPS(Docker) 또는 사내 미니PC. Vercel 사용 시 DB는 Turso로 교체

---

## 2. 역할·권한 (책임분리 원칙)

| 역할 코드 | 대상 | 권한 | 금지 |
|---|---|---|---|
| `STAFF` | 담당자 | 증빙 등록, 지출결의 작성(Maker), 본인 건 조회 | 승인, 지급 확정 |
| `ADMIN` | 사무국장 | 1차 승인, 예산·거래처·월계획 관리, 지급배치 생성 | **본인이 작성한 결의 승인 불가**, 최종승인(한도 초과 건) |
| `DIRECTOR` | 상임이사 | 최종승인(E1), 전체 조회 | 결의 작성, 지급파일 생성 |
| `AUDITOR` | 감사 | 전체 읽기 전용 + 감사로그 열람 | 모든 쓰기 |
| `SYSADMIN` | 시스템관리자 | 사용자·설정 관리 | **결의 작성·승인·지급 전부 불가** |

하드 룰(코드 레벨 강제):
1. `request.createdBy === approver.id` 이면 승인 API 403
2. 지급배치 생성자(Checker)는 해당 배치 내 결의의 작성자가 아니어야 함
3. `SYSADMIN`은 업무 트랜잭션 엔드포인트 전체 403

---

## 3. 데이터 모델 (Prisma 스키마 골격)

```prisma
model User {
  id        String   @id @default(cuid())
  email     String   @unique
  name      String
  role      Role     // STAFF | ADMIN | DIRECTOR | AUDITOR | SYSADMIN
  active    Boolean  @default(true)
  createdAt DateTime @default(now())
}

model BudgetCode {
  id          String  @id @default(cuid())
  code        String  @unique   // 예: "2026-사업-01"
  name        String            // 예: "이웃 도시락 프로그램"
  fiscalYear  Int
  fundSource  FundSource        // GENERAL(자체) | SUBSIDY(보조금) | DESIGNATED(지정기부)
  annualLimit Int               // 연간 한도(원)
  active      Boolean @default(true)
  requests    ExpenseRequest[]
}

model MonthlyPlan {              // 월 운영자금계획 (Phase 1은 경고용)
  id          String @id @default(cuid())
  budgetCodeId String
  yearMonth   String            // "2026-08"
  planned     Int
  @@unique([budgetCodeId, yearMonth])
}

model Vendor {
  id        String @id @default(cuid())
  name      String
  bizNo     String?  @unique    // 사업자번호
  bank      String?
  account   String?             // 계좌 — 등록·수정 시 ADMIN 승인 필요(변경이력 audit)
  holder    String?
  verified  Boolean @default(false)
}

model Evidence {                 // 증빙 = 시스템의 출발점
  id         String  @id @default(cuid())
  type       EvidenceType       // TAX_INVOICE | RECEIPT | CONTRACT | CARD_SLIP | ETC
  issueDate  DateTime
  vendorId   String?
  supplyAmt  Int?               // 공급가액
  taxAmt     Int?               // 세액
  totalAmt   Int
  filePath   String
  fileHash   String             // SHA-256, 원본 무결성
  source     String             // "hometax_excel" | "manual_upload"
  ntsNumber  String? @unique    // 세금계산서 승인번호 — 중복수취 차단
  usedById   String?            // 연결된 ExpenseRequest (1:1)
  createdBy  String
  createdAt  DateTime @default(now())
}

model ExpenseRequest {           // 지출결의
  id           String   @id @default(cuid())
  docNo        String   @unique // "KSA-2026-0001" 자동채번
  title        String
  amount       Int
  budgetCodeId String
  vendorId     String
  evidenceIds  String            // JSON array — 최소 1개 필수
  status       ReqStatus
  createdBy    String
  approvals    Approval[]
  paymentId    String?
  createdAt    DateTime @default(now())
}

enum ReqStatus {
  DRAFT
  SUBMITTED        // 제출 → Gate 통과 후에만 진입
  ADMIN_APPROVED   // 사무국장 승인 (한도 미만이면 여기서 종결승인)
  FINAL_APPROVED   // 상임이사 최종승인 (한도 이상)
  REJECTED         // 반려 → 사유 필수, 수정 후 재제출 시 새 이력
  PAYMENT_READY    // 지급배치 편성됨
  PAID             // 이체 실행 확인
  RECONCILED       // 은행내역과 대사 완료
  CANCELED
}

model Approval {                 // 결재 이력 (불변)
  id        String   @id @default(cuid())
  requestId String
  approverId String
  action    String              // APPROVE | REJECT
  comment   String?
  step      Int                 // 1=사무국장, 2=상임이사
  createdAt DateTime @default(now())
}

model PaymentBatch {
  id        String   @id @default(cuid())
  batchNo   String   @unique
  requestIds String              // JSON array
  totalAmt  Int
  filePath  String?             // 생성된 대량이체 엑셀
  status    String              // CREATED | EXPORTED | EXECUTED
  makerId   String              // 배치 생성자 = Checker
  createdAt DateTime @default(now())
}

model BankTxn {                  // 은행 거래내역 업로드분
  id        String   @id @default(cuid())
  txnDate   DateTime
  amount    Int                 // 출금 음수/입금 양수 통일
  memo      String
  balance   Int?
  matchedRequestId String?      // 대사 결과
  uploadBatch String
}

model AuditLog {                 // append-only. UPDATE/DELETE 절대 금지
  id        String   @id @default(cuid())
  actorId   String
  entity    String              // "ExpenseRequest" 등
  entityId  String
  action    String              // CREATE | STATUS_CHANGE | APPROVE ...
  before    String?             // JSON snapshot
  after     String?
  ip        String?
  createdAt DateTime @default(now())
}

model Setting {                  // 전결 한도 등 운영 설정
  key   String @id              // "final_approval_threshold" = "1000000"
  value String
}
```

---

## 4. 상태머신 & 통제 Gate

```
DRAFT ──제출──▶ [G1·G2·G3 검사] ──▶ SUBMITTED
SUBMITTED ──사무국장 승인 [G4]──▶ 금액 < 전결한도 ? ADMIN_APPROVED(종결) : 상신
상신 ──상임이사 승인 [G4]──▶ FINAL_APPROVED
승인완료 ──배치 편성 [G5]──▶ PAYMENT_READY ──이체파일 생성·실행──▶ PAID
PAID ──은행내역 매칭──▶ RECONCILED
어느 단계든 REJECT ──▶ REJECTED (사유 필수) ──수정──▶ 재제출(새 Approval 이력)
```

**Gate 명세 (전부 서버사이드 검증, 실패 시 사유 반환):**

| Gate | 검사 내용 | 실패 시 |
|---|---|---|
| **G1 예산잔액** | `annualLimit - Σ(승인·지급된 동일코드 금액) ≥ amount` | 제출 차단 + "예산 부족: 잔액 N원" |
| **G2 월계획** | 해당 월 계획 잔액 확인 | **경고만** (Phase 1) |
| **G3 증빙필수** | 증빙 ≥ 1개, 세금계산서면 `totalAmt === amount` 일치, `ntsNumber` 중복 없음, 이미 사용된 증빙 재사용 차단 | 제출 차단 |
| **G4 권한분리** | 작성자 ≠ 승인자, 역할·단계 일치 | 403 |
| **G5 지급검증** | 승인완료 상태만 편성 가능, 거래처 계좌 `verified === true`, 동일 결의 중복 편성 차단, 배치생성자 ≠ 결의작성자 | 편성 차단 |
| **G6 감사로그** | 모든 상태변경·승인·설정변경을 트랜잭션 내에서 AuditLog 기록 | 로그 실패 시 트랜잭션 롤백 |

---

## 5. 화면 목록 (모바일 우선)

| # | 경로 | 내용 | 주 사용자 |
|---|---|---|---|
| 1 | `/dashboard` | 예산코드별 소진율 바, 이번 달 집행액, 결재 대기 수, 미대사 건수 | 전원 |
| 2 | `/evidences` | 증빙함 — 파일 업로드, 홈택스 엑셀 일괄 업로드, 미사용 증빙 필터 | STAFF |
| 3 | `/requests/new` | 지출결의 작성 — **증빙 선택 → 금액·거래처 자동 채움** → 예산코드 선택(잔액 실시간 표시) | STAFF |
| 4 | `/requests` | 목록·상세 (상태 타임라인, 증빙 미리보기) | 전원 |
| 5 | `/approvals` | **승인함** — 모바일 최적화 카드형, 승인/반려 버튼, 증빙 원본 뷰어 | ADMIN·DIRECTOR |
| 6 | `/budgets` | 예산코드·월계획 관리 | ADMIN |
| 7 | `/vendors` | 거래처·계좌 (계좌 변경 시 확인 절차) | ADMIN |
| 8 | `/payments` | 지급배치 — 승인완료 건 체크박스 편성 → 이체 엑셀 다운로드 → 실행확인 | ADMIN |
| 9 | `/reconcile` | 은행내역 업로드 → 자동매칭 결과(금액+날짜±3일+거래처명 유사도) → 수동확정 | ADMIN |
| 10 | `/audit` | 감사로그 조회 (필터: 기간·사용자·엔터티) | AUDITOR |
| 11 | `/settings` | 전결한도, 문서번호 규칙, 사용자 관리 | SYSADMIN |

승인 알림: 결재 발생 시 이메일 발송(제목·금액·링크). Phase 1은 nodemailer + SMTP.

---

## 6. 홈택스·은행 파싱 명세

**홈택스 매입 세금계산서 엑셀** (조회/발급 → 목록조회 다운로드 양식):
- 헤더 행 자동 탐지(:"승인번호" 포함 행), 컬럼: 승인번호·작성일자·공급자상호·공급자등록번호·공급가액·세액·합계
- 파싱 → `Evidence(type: TAX_INVOICE, source: "hometax_excel")` 일괄 생성, `ntsNumber` 중복은 건너뛰고 리포트
- 공급자등록번호로 Vendor 자동 매칭, 없으면 미확인 거래처로 생성

**은행 거래내역 엑셀**: 은행별 양식 차이 → `parsers/bank/` 에 은행별 어댑터(우리·신한 우선), 공통 출력 `{txnDate, amount, memo, balance}`

**대량이체 파일**: 주거래은행 인터넷뱅킹 대량이체 업로드 양식으로 엑셀 생성(설정에서 템플릿 선택)

---

## 7. 디렉토리 구조

```
ksa-flow/
├── SPEC.md               ← 본 문서
├── CLAUDE.md             ← 아래 §9 내용
├── prisma/schema.prisma
├── src/
│   ├── app/              # Next.js App Router (화면 §5)
│   │   └── api/          # route handlers
│   ├── lib/
│   │   ├── gates/        # gate1-budget.ts ... gate5-payment.ts (순수함수, 단위테스트 대상)
│   │   ├── statemachine.ts
│   │   ├── audit.ts      # withAudit(tx, ...) 헬퍼
│   │   └── docno.ts      # 문서번호 채번
│   ├── parsers/
│   │   ├── hometax.ts
│   │   └── bank/{woori,shinhan}.ts
│   └── components/
├── storage/evidences/    # gitignore
└── tests/                # Gate·상태머신·파서 단위테스트 (Vitest)
```

---

## 8. 구현 순서 (마일스톤 — Claude Code 세션 단위)

**M1. 기반** *(인증·역할·감사로그)*
- 프로젝트 셋업, Prisma 스키마 전체, NextAuth, 역할 미들웨어, AuditLog 헬퍼, 사용자 관리, 예산코드 CRUD
- ✅ 완료 기준: SYSADMIN이 사용자 생성, STAFF 로그인 시 /settings 403, 모든 CRUD가 AuditLog에 남음

**M2. 증빙·거래처**
- 파일 업로드(해시), 홈택스 엑셀 파서 + 테스트, 증빙함 UI, 거래처 CRUD(계좌 verified 플로우)
- ✅ 홈택스 엑셀 30건 업로드 → 중복 3건 스킵 리포트, 증빙-거래처 자동 매칭 동작

**M3. 지출결의·승인** *(시스템의 심장)*
- 상태머신 + G1·G3·G4 구현(순수함수 + 테스트 먼저), 결의 작성 UI(증빙→자동채움), 승인함, 전결한도 분기, 이메일 알림
- ✅ 시나리오 테스트: 예산초과 제출 차단 / 본인 건 승인 403 / 100만원 이상 건이 상임이사까지 상신 / 반려→재제출 이력 보존

**M4. 지급·대사·대시보드**
- 지급배치 + G5, 이체엑셀 생성, 은행내역 업로드 + 자동매칭, 대시보드
- ✅ 승인완료 5건 편성 → 엑셀 다운로드 → 은행내역 업로드 시 4건 자동매칭·1건 수동확정 → RECONCILED

**Phase 2 (별도 세션):** 영수증 이미지 → Claude API 메타 추출, 팝빌 세금계산서 API 어댑터, 월계획 E0/E1 환류(승인실적→계획 자동반영), 카카오 알림톡, PostgreSQL 전환

---

## 9. CLAUDE.md (프로젝트 루트에 배치)

```markdown
# KSA-FLOW 개발 지침
- SPEC.md가 유일한 요구사항 원천. 임의 기능 추가 금지.
- 코딩 전 사고 / 단순함 우선 / 외과적 수정 / 목표 중심 실행.
- Gate(G1~G6)와 상태머신은 순수함수로 분리, 반드시 테스트 먼저 작성.
- AuditLog는 append-only — UPDATE/DELETE 코드 작성 금지.
- 모든 금액은 정수(원). 부동소수점 금지.
- 서버 검증이 원천. 클라이언트 검증은 UX 보조일 뿐.
- 권한 검사는 미들웨어 + 각 handler 이중으로.
- 마일스톤 단위로 작업, 완료 기준(✅) 통과 후 다음 진행.
```

---

## 10. 시작 명령 (효범님이 Claude Code에 입력)

```
SPEC.md를 읽고 M1을 구현해. 완료 기준을 테스트로 증명하고 결과를 보고해.
```
