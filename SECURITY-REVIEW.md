# Security & Audit Findings Summary

- **Reviewed Commit:** `12daba4` (`Recover verified upload receipts and preserve committed Blob files`)
- **Baseline Checks on `12daba4`:** `typecheck`, `architecture:check`, `docs:check`, `format:check`, and `npm.cmd run test` all passed.

## Summary Table

| #   | Severity    | File                                                                                                                                                                                         | Lines                             | Vulnerability                                                                                                                                                                                                                                                               | Confidence |
| --- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 1   | 🔴 CRITICAL | `database/migrations/109_capability_lead_scope_and_approvals.sql`, `database/migrations/112_business_issuer_coverage.sql`                                                                    | `109:606-650`, `112:255-287`      | `CREATE OR ALTER` on `dbo.CertificationImage` and `dbo.BusinessRecordFiles` dropped `@private_manifest OUTPUT` added in `085`, breaking `dbo.ReadPrivateFile` with SQL error `8144` (`503`) for all certificate and Business Analytics file downloads under managed storage | 10/10      |
| 2   | 🟠 HIGH     | `database/migrations/109_capability_lead_scope_and_approvals.sql`, `database/migrations/112_business_issuer_coverage.sql`                                                                    | `109:552`, `112:272`              | `CREATE OR ALTER` on `dbo.CapabilitySubmissionWorkspace` and `dbo.BusinessRecordFiles` reverted `084`'s `e.mime_type`/`e.file_name` fix back to hardcoded `'image/webp'` / `'evidence.webp'`, corrupting PDF skill evidence MIME type and filename                          | 10/10      |
| 3   | 🟠 HIGH     | `apps/api/src/shared/private-files.ts`, `apps/api/src/modules/skills/evidence.ts`, `apps/api/src/modules/skills/sql-capability-submissions.ts`, `apps/api/src/modules/business/sql-store.ts` | `212-218`, `358-364`, `275`, `91` | Azure Blob download paths still use `downloadToBuffer(0, item.bytes)` instead of `downloadExactBlob`, silently truncating oversized blobs, omitting ETag pinning, and throwing unhandled 500s on short/missing blobs                                                        | 9/10       |
| 4   | 🟡 MEDIUM   | `apps/api/src/modules/skills/sql-capability-submissions.ts`                                                                                                                                  | `130-139`                         | `stage()` returns `200 OK` on receipt recovery before checking `current.canUpload`, allowing staged upload retries to succeed after `skill.claim` or global `skill.view` is revoked                                                                                         | 9/10       |
| 5   | ⚪ LOW      | `apps/web/src/capabilities/CapabilityReview.tsx`                                                                                                                                             | `76`, `538-540`, `605-607`        | Empty `[data-genie-section="evidence"]` wrappers on skills with `hideIfEmpty` capture `focusRecordSection('evidence')` instead of focusing actual certificate/skill evidence                                                                                                | 8/10       |

## Detailed Findings & Recommended Fixes

### 1. 🔴 CRITICAL — `dbo.ReadPrivateFile` broken for `'certification'`, `'business-skill'`, and `'business-cert'`

- **Locations:**
  - `database/migrations/085_private_file_storage.sql:36-65, 115-123`
  - `database/migrations/109_capability_lead_scope_and_approvals.sql:606-650`
  - `database/migrations/112_business_issuer_coverage.sql:255-287`
  - `apps/api/src/shared/private-files.ts:142`
- **Root Cause:** Migration `085` dynamically altered `dbo.SkillEvidence`, `dbo.CertificationImage`, `dbo.CapabilityIntakeFiles`, `dbo.CapabilitySubmissionFiles`, and `dbo.BusinessRecordFiles` to add `@private_manifest nvarchar(max)=NULL OUTPUT`, which `dbo.ReadPrivateFile` passes on every read. Later `CREATE OR ALTER PROCEDURE` statements in `108`/`109` (`dbo.CertificationImage`) and `112` (`dbo.BusinessRecordFiles`) omitted `@private_manifest`, and no migration through `150` restored it.
- **Impact:** In SQL Server, calling `dbo.CertificationImage` or `dbo.BusinessRecordFiles` with `@private_manifest=@manifest OUTPUT` raises SQL error `8144` (`too many arguments specified`), which `PrivateFileStorage.execute` maps to `503 Private file storage migration is pending`. All certificate file downloads and Business Analytics file downloads fail when managed private file storage (`STORAGE_IS_SQL=true` or `EVIDENCE_STORAGE_PROVIDER`) is enabled.
- **Recommended Fix:** Add a new migration (e.g. `151_*`) that restores `@private_manifest nvarchar(max)=NULL OUTPUT` and its authorized JSON manifest projection to `dbo.CertificationImage` and `dbo.BusinessRecordFiles`.

### 2. 🟠 HIGH — PDF skill evidence MIME type and filename reverted to `'image/webp'` / `'evidence.webp'`

- **Locations:**
  - `database/migrations/084_skill_evidence_documents.sql:69-82`
  - `database/migrations/109_capability_lead_scope_and_approvals.sql:552`
  - `database/migrations/112_business_issuer_coverage.sql:272`
- **Root Cause:** Migration `084` patched `dbo.CapabilitySubmissionWorkspace` and `dbo.BusinessRecordFiles` to project `e.mime_type AS mimeType, e.file_name AS fileName` for `dbo.SkillClaimEvidence`. Subsequent `CREATE OR ALTER` statements in `108`/`109` (`dbo.CapabilitySubmissionWorkspace`) and `112` (`dbo.BusinessRecordFiles`) reverted both projections back to `'image/webp' AS mimeType, 'evidence.webp' AS fileName`.
- **Impact:** Submitted PDF skill evidence in capability submission snapshots and Business Analytics is served as `image/webp` named `evidence.webp`, breaking browser PDF viewing and downloads.
- **Recommended Fix:** Restore `e.mime_type AS mimeType, e.file_name AS fileName` in both `dbo.CapabilitySubmissionWorkspace` and `dbo.BusinessRecordFiles` in the new migration.

### 3. 🟠 HIGH — Azure Blob download paths use raw `downloadToBuffer(0, item.bytes)`

- **Locations:**
  - `apps/api/src/shared/private-files.ts:212-218`
  - `apps/api/src/modules/skills/evidence.ts:358-364`
  - `apps/api/src/modules/skills/sql-capability-submissions.ts:275`
  - `apps/api/src/modules/business/sql-store.ts:91`
- **Root Cause:** Download paths still call `@azure/storage-blob`'s `downloadToBuffer(0, item.bytes)`, which sends `Range: bytes=0-(item.bytes-1)`.
- **Impact:**
  1. Oversized blobs are silently truncated to `item.bytes`, bypassing `data.length !== item.bytes` length checks (and `verifyFileContent` when `sha256` is `null` on legacy pre-`085` blobs).
  2. Short or missing blobs throw raw Azure SDK / stream errors instead of `AccessError(503)` / `AccessError(404)`, surfacing as `500 Internal Server Error`.
  3. Downloads are not ETag-pinned (`ifMatch`) against concurrent replacement.
- **Recommended Fix:** Route all Blob reads through `downloadExactBlob` (returning exact ETag-pinned bytes or throwing `AccessError(503)` / `AccessError(404)` on mismatch/missing blob).

### 4. 🟡 MEDIUM — `SqlCapabilitySubmissionStore.stage()` checks upload receipt recovery before `current.canUpload`

- **Location:** `apps/api/src/modules/skills/sql-capability-submissions.ts:130-139`
- **Root Cause:** `stage()` returns `current` (`200 OK`) when `current.items.some(item => item.id === fileId)` **before** checking `if (!current.canUpload)`. The route middleware only enforces `profile.view` (self), and `dbo.CapabilityIntakeFiles` (`READ`) only checks `profile.view` + `skill.view` (self).
- **Impact:** A `POST /api/capability-submissions/:id/staged/:cert` retry can succeed with `200 OK` even after `skill.claim` (self) or global `skill.view` has been revoked/denied.
- **Recommended Fix:** Enforce `if (!current.canUpload)` before returning a recovered receipt, matching `SqlBlobEvidenceStore.checkUpload` (`evidence.ts:241-250`).

### 5. ⚪ LOW — `CapabilityReview.tsx` Genie `'evidence'` focus can land on an empty hidden wrapper

- **Location:** `apps/web/src/capabilities/CapabilityReview.tsx:76, 538-540, 605-607`
- **Root Cause:** Every skill row renders `<div tabIndex={-1} data-genie-section="evidence"><CapabilityEvidence ... hideIfEmpty /></div>` unconditionally.
- **Impact:** When reopening a capability submission from Skill Genie targeting `'evidence'` (such as a certificate-evidence item when Skill #1 has no uploaded evidence or is still loading), `focusRecordSection('evidence')` focuses the first empty wrapper instead of the certificate/skill that actually has evidence.
- **Recommended Fix:** Attach `data-genie-section="evidence"` only to rendered non-empty evidence containers (or pass a section marker prop into `CapabilityEvidence` when items are present) and re-focus once evidence loads.
