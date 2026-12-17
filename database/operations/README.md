# Reviewed company setup operations

These are DBA-run operations, not application migrations or runtime endpoints. Read [current operations](../../docs/CURRENT_OPERATIONS.md) and the approved access baseline before changing identities or access. Employee-specific generated SQL belongs only in ignored artifacts.

| Source                                        | Use / status                                                                                                                                                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `real-user-cutover-preview.sql`               | Read-only account inventory. SQL hashes private bytes internally and exports only fingerprints/counts.                                                                                                                                      |
| `real-user-cutover.template.sql`              | Snapshot-bound cleanup/import template. Company cutover is already confirmed committed; do not replay it.                                                                                                                                   |
| `review-employee-identity-binding.sql`        | Exceptional single-person reviewed DBA bootstrap/reconciliation; not the required 20-user workflow.                                                                                                                                         |
| `bulk-employee-identity-binding.template.sql` | Reviewed directory/roster mapping, exact binding preservation, conflicts blocked, serializable apply and actual-operator audit. User reports the prepared 20-user batch completed.                                                          |
| `portfolio-mapping.template.sql`              | Pending 088 rollout: complete client-to-portfolio preview, revision/hash recheck and atomic audited reparenting. No people, identity or grant edits.                                                                                        |
| `real-catalogue-data.template.sql`            | Company-development-only additive catalogue: 52 skills, 52 real certification titles and 13 issuers. Preview/revision/hash guarded; existing active masters are preserved. Operator reports completion; independent SQL acceptance pending. |

All apply paths require preview/review and target/state checks. Do not remove a conflict guard, guess a revision, replace an existing identity or disable constraints to force execution. Source email/UPN matching prepares pinned employee/person/object-ID tuples; runtime authentication uses verified tenant/object IDs. Templates do not grant the pending restricted lead scope.

For catalogue content, run the **whole** `real-catalogue-data.template.sql` file in the approved company development database as an approved database owner, without an existing transaction. Set your existing authorized app-actor UUID, leave `@execute=0`, and review the plan plus the official issuer sources embedded in the dataset. Oracle, PMI and Scrum.org pages could not be retrieved, and CompTIA A+/Security+ title content was unavailable; these providers are explicitly marked `OPERATOR_RECHECK_REQUIRED`. Verify their titles before acknowledging the issuer review with `@issuer_sources_reviewed=1`. This is a required human review, not a way to treat unverified sources as checked. Copy the returned revision and 64-character hash into the expected-value variables before rerunning with `@execute=1`. Any workspace/catalogue/source/actor change requires a fresh preview. Apply calls the canonical audited save procedures in one transaction; their individual receipts precede the final `COMMITTED` result. A rerun preserves existing entries rather than duplicating them.

The expanded content spans 18 skill categories and 17 certification categories (19 distinct category names overall), including cloud, data, AI, security, networking, DevOps, platform engineering, databases, IT support, infrastructure automation, quality engineering, Agile/product and project management. There are 98 suggested skill/certification links in the source dataset; existing mappings remain unchanged. Providers include Microsoft, AWS, Google Cloud, The Linux Foundation/CNCF, Oracle, Cisco, CompTIA, HashiCorp, Scrum.org, ISTQB, PMI, Databricks and Snowflake. App-active is catalogue selectability, not an assertion that the issuer currently offers every exam.

Existing metadata and mappings are not overwritten or extended; only newly created certifications receive the listed application suggestions. Inactive, archived, ambiguous, different-issuer and historical-framework matches require explicit review, not automatic repair. All new skills are published with the installed four-level rubric. This content supports catalogue search, provider/category choices, mapped/unmapped suggestions and 25-row pagination; it does not manufacture employee qualifications, expiry dates, uploads, review decisions or renewal history to populate personal/workflow filters. No migration, hierarchy backfill, permission change or cutover replay is included. **Operator execution reported Msg 468 mixed-collation errors; this revision fixes the comparisons. On 5 November 2026 the operator subsequently reported completion. The apply outcome/counts and company acceptance have not been independently verified.**

Stored skill names use an explicit collation that can differ from the database-default collation inherited by table variables and JSON values. Catalogue-name and JSON-mapping comparisons explicitly use `COLLATE DATABASE_DEFAULT` on both operands to prevent mixed-collation errors; this does not change any stored column or database collation. The exact four-level rubric-name check retains its binary comparison.

Keep audit/source provenance and recoverable backups. Setup archives `OperationsRealUserCutover` and `OperationsIdentityBindingAudit` are separate from app-actor audit and migration-generated schema inventories. No runtime table grants are provided. Old bootstrap/demo deployment artifacts have been moved into ignored `artifacts/archive/pre-real-user-2026-11-05/` for historical recovery; those instructions are superseded.

## Mandatory Portfolio/Division rollout

Final integration adds **090_workflow_topic_recipients.sql** after 089 Portfolio scopes. It shares SQL topic gates between discovery and create, suggests current organization/reporting peers and Platform administrators, and retains participant lifecycle checks. Use the final migration bundle's ledger-aware wrappers for manual SSMS installation; raw migration files alone do not record `SchemaMigration`. Reviewed mapping remains an explicit operation between 088 and 089. The optional real-catalogue template is not a schema prerequisite.

**091_search_people_administration.sql** supports the People & Access search and selected-person views. If 090 is already recorded and the hierarchy rollout is complete, run the standalone ledger-aware 091 wrapper, then deploy the matching application ZIP. Verify a blank People & Access page, employee ID search, selected profile and a template preview. The migration changes stored procedures and their execution permissions.

**092_organization_manager_only_save.sql** updates the save procedure so a manager-only change can preserve historical placement and a no-op assignment is rejected. If version 091 is already recorded, run the ledger-aware `05_092_organization_manager_only_save.sql` wrapper or the normal migration runner before deploying the matching application. Verify the saved manager, preserved placement and audit entry.

**094_read_only_notification_projections.sql** follows 093. It adds the two notification-only projections used by the application release. They retain runtime-account, active-account/person and per-record access checks, but do not take the `AccessWorkspace` write lock used by mutation/preview procedures. Run the ledger-aware `07_094_read_only_notification_projections.sql` wrapper before deploying the matching application ZIP; then verify that notifications still omit revoked/out-of-scope records and that the feed has no partial `workflow` or `certifications` source failures.

**095_paginate_expiry_reminders.sql** follows 094. Run the ledger-aware `08_095_paginate_expiry_reminders.sql` wrapper before deploying the matching application. Check that a reminder link opens and that the feed reaches a second page when more than 30 reminders are due. The daily job and current manager eligibility checks stay in place.

**097_direct_report_expiry_reminder_link.sql** follows 096. It changes only the manager link of a direct-report expiry reminder so it opens that employee in Team analytics instead of the pending certification queue, which never contains approved certificates. The alert still grants no certificate or evidence access, and the team read rechecks current reporting scope. Run the ledger-aware `10_097_direct_report_expiry_reminder_link.sql` wrapper before deploying the matching application.

Subsequent user-approved increment: [089 Portfolio Business scopes and hierarchy filters](../../docs/PORTFOLIO_SCOPES_2026-11-05.md) requires successful 088 mapping first. Install 089 in the same approved maintenance rollout before releasing its matching API/web build. It adds explicit Business Analytics scopes, not inherited title/review authority or generic role scope support. The structural-only limitation in the historical 088 steps below describes 088 alone.

This is a pending maintenance operation, not a completed migration/backfill. Obtain a recoverable backup and reviewed workspace, current authorized app-admin actor, Delivery Unit/client UUIDs and Portfolio/Division UUID/name mapping. Do not copy employee rosters into source or invent manager links. Every existing client, including archived records, must appear exactly once. Reuse an exact existing portfolio or approve a new UUID; the template permits a legacy direct-DU parent or the already-approved target portfolio, not unrelated reorganization.

1. Stop application traffic and other writers for the maintenance window. Migration 088 intentionally makes unmapped legacy client paths fail closed; **do not deploy it independently while serving the old application**.
2. Install registered migration 088 using the normal migration runner. It preserves current node IDs/parents and all assignments/grants; it does not create an organization-specific default portfolio.
3. Use a private copy of `portfolio-mapping.template.sql` as the approved database operator (`db_owner`), explicitly setting account, actor and complete mapping JSON. Run with `@execute=0`; review every old/new parent and the returned `previewRevision` and `previewPlanHash`. No writes survive this preview.
4. Supply that exact revision and `@expected_plan=0x<previewPlanHash>`, keep the exact reviewed mapping, and set `@execute=1`. The workspace is re-locked, authority/state/mapping are rechecked, and canonical `SaveOrganizationChange` calls create portfolios/reparent clients in one transaction with before/after audits. Any conflict/error rolls the entire batch back. IDs, inactive flags, placements, Business memberships, responsibilities and historical grants are not rewritten.
5. Inspect the resulting tree/audits, direct-client and organizational-project own profiles, DU/client scope population and DU DENY over client ALLOW. Verify inactive portfolio ancestors fail closed and Business project membership scopes remain independent. The opt-in `test:organization` fixture requires installed 088; the development-only rollback `test:business` fixture includes the new migration and ancestry cases. Run only on an explicitly approved development target.
6. Release the matching web/API build only after SQL acceptance and approved mapping succeed; then restore traffic and verify current direct-manager review. The title guide does not establish actual manager-person assignments or new Portfolio scopes.

Do not delete unsupported historical grants or disable constraints to make mapping succeed. A pre-existing inconsistent archived branch/assignment can block canonical validation; review and repair it explicitly, then obtain a fresh preview instead of forcing the batch. If installation/backfill/acceptance fails, keep traffic stopped and use the reviewed recovery procedure/backup; an older application build is not a safe rollback for an incompletely mapped 088 schema.

### Org roster identity linking

Migration 128 adds an optional **Entra Object ID** column to the employee workbook.
Migration 129 enables updates to existing employees by employee code. The preview
shows which rows will be added, updated or left unchanged. Blank optional fields
preserve the current values, and the workbook can link an employee's Microsoft
sign-in if the profile has no Object ID already. Before upload, verify the employee
code, company sign-in UPN and Object ID against the company directory. Select
**Confirm import and link sign-in** after reviewing the mapping. The import uses
the signed-in administrator's tenant, rejects identity conflicts and records
changes in one audited transaction. The workbook requires no Graph app credentials.

Migration 130 adds missing delivery units, portfolios, accounts/clients and
projects to the employee import preview. Review the full paths before confirming.
The import creates these placements with the employee changes in the same
transaction. Inactive placements require review in Organization. Manager codes
and published skills still use the existing roster and catalogue rules.

Run the identity linking job with a trusted normalized JSON roster containing an array of
employees with string `employeeCode` and `workEmail` fields. Work email must be the Microsoft UPN.
The roster must refer to existing profiles in the selected workspace. The job updates identity
bindings while preserving profile status and access assignments.

Configure `ACCESS_ACCOUNT_ID`, `ENTRA_TENANT_ID`, `AZURE_SQL_SERVER` and `AZURE_SQL_DATABASE`.
Use dedicated Graph application credentials in `ORG_GRAPH_CLIENT_ID` and
`ORG_GRAPH_CLIENT_SECRET` with tenant-approved application `User.Read.All`. These credentials
are only for this separate DBA roster-linking utility; they are not used by interactive OIDC
sign-in, which does not call Graph or require Graph `User.Read`. Keep the Graph secret
in operator secret storage. Use an authorized SQL operator identity with access to the existing
`dbo.OperationsIdentityBindingAudit` table. Run from the repository root.

```text
npm run access:link-roster -w apps/api -- <absolute-roster.json>
npm run access:link-roster -w apps/api -- <absolute-roster.json> --apply <reviewed-receipt>
```

The apply run repeats the Graph lookup and checks the receipt against current SQL state before
writing. Missing users, disabled directory accounts, duplicate mappings and conflicting bindings
stop the batch. Keep the roster and preview output private. Connect the normalized roster input to
the company API once its contract and credentials are available.

## Excel catalogue and certification histories

Install migrations 098–100 after 097 before enabling the matching app. Catalogue workbooks include
Skills, Certifications and Issuers. Preview automatically counts additions, updates and unchanged
rows. Keep the exported ID when renaming an entry. Rows without an ID match by name, or name and
issuer for certifications. A related skill list can contain up to twenty existing published skill IDs.

Employee certification workbooks use Employee Code, Approved status, Issue Date, Expiry Date
or Does Not Expire, Source and Source ID. Use one stable source identifier per old-system record. Each code must
match one active employee. The import preserves old approvals and audits their source and local
operator. It does not create a local reviewer or a skill claim. Imported legacy certificates
can use the ordinary renewal workflow.

Preview validates the batch in SQL, rolls it back and issues a receipt for the unchanged file and
workspace revision. Confirm applies the batch in a transaction and rechecks current Admin access.
Imports support up to 1,000 rows and 2 MB per workbook. Catalogue and personal certification Excel
exports require their respective bulk administration permissions. Analytics exports use current
report-export authority and visible scope. Private files stay in the app.


## Scoped announcements rollout

1. Install numbered wrappers 102 through 105 in order after ledger entry 101. Deploy the matching app ZIP.
2. In **People & Access → People → Templates**, assign Business Analytics to an eligible scope or assign Admin using its existing template. Effective assignments include publishing. The announcement editor requires a concrete audience for both templates.
3. Confirm the publisher sees **Manage announcements**. Preview an audience and publish a short test announcement in an approved test scope. Confirm its form or poll is inaccessible outside that scope and expires on schedule. The banner checks for updates while the page is active, and no WebJob is needed.
4. For form prefill, sign in through the company OIDC session after the deployment. Work Email is the verified company UPN. Grade and organizational membership use the canonical profile; Capability and Primary Skill currently share the configured primary capability/skill field.
