import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const require = createRequire(import.meta.url);
const { zipSync } = require('fflate');
const root = fileURLToPath(new URL('../', import.meta.url));
const migrations = [
  [88, '088_organization_portfolio.sql'],
  [89, '089_portfolio_business_scopes.sql'],
  [90, '090_workflow_topic_recipients.sql'],
  [91, '091_search_people_administration.sql'],
  [92, '092_organization_manager_only_save.sql'],
  [93, '093_scheduled_certification_reminders.sql'],
  [94, '094_read_only_notification_projections.sql'],
  [95, '095_paginate_expiry_reminders.sql'],
  [96, '096_analytics_credential_coverage.sql'],
  [97, '097_direct_report_expiry_reminder_link.sql'],
  [98, '098_excel_bulk_data.sql'],
  [99, '099_restrict_excel_exports.sql'],
  [100, '100_automatic_catalogue_excel_upsert.sql'],
  [101, '101_direct_report_certification_analytics.sql'],
  [102, '102_scoped_announcements.sql'],
  [103, '103_announcement_publisher_template.sql'],
  [104, '104_announcement_publishing_in_access_templates.sql'],
  [105, '105_announcement_scope_hierarchy.sql'],
  [106, '106_announcement_pagination_retention.sql'],
  [107, '107_announcement_response_updates.sql'],
  [108, '108_issuer_scoped_capability_leads.sql'],
  [109, '109_capability_lead_scope_and_approvals.sql'],
  [110, '110_beginner_proficiency_label.sql'],
  [111, '111_business_analytics_approvals.sql'],
  [112, '112_business_issuer_coverage.sql'],
  [113, '113_shared_company_auth.sql'],
  [114, '114_approval_queue_exports_response_versions.sql'],
  [115, '115_optional_approval_feedback.sql'],
  [116, '116_readable_activity_records.sql'],
  [117, '117_employee_excel_import.sql'],
  [118, '118_skill_staleness_reminders.sql'],
  [119, '119_ai_token_budgets.sql'],
  [120, '120_profile_manager_projection.sql'],
  [121, '121_template_feature_access.sql'],
  [122, '122_employee_default_permissions.sql'],
  [123, '123_business_employee_card.sql'],
  [124, '124_functional_skills.sql'],
  [125, '125_domain_experience.sql'],
  [126, '126_domain_experience_retry_safety.sql'],
  [127, '127_domain_analytics_catalogue_filters.sql'],
  [128, '128_employee_excel_identity.sql'],
  [129, '129_employee_excel_upsert.sql'],
  [130, '130_employee_excel_organization.sql'],
  [131, '131_access_projection_performance.sql'],
  [132, '132_parallel_workspace_reads.sql'],
  [133, '133_analytics_read_performance.sql'],
  [134, '134_incremental_analytics.sql'],
  [135, '135_business_read_admission.sql'],
  [136, '136_response_notification_roster_reads.sql'],
  [137, '137_bulk_role_assignment_reads.sql'],
  [138, '138_assignment_paging_and_receipts.sql'],
  [139, '139_assignment_and_response_recovery.sql'],
  [140, '140_optional_certificate_skill_links.sql'],
  [141, '141_personal_portfolio_paging.sql'],
  [142, '142_domain_activity_labels.sql'],
  [143, '143_audit_owner_and_read_transactions.sql'],
  [144, '144_ai_template_token_limits.sql'],
  [145, '145_ai_quota_eligible_roster.sql'],
  [146, '146_functional_skill_workbooks.sql'],
  [147, '147_ai_quota_lock_duration.sql'],
  [148, '148_exact_personal_skill_status.sql'],
  [149, '149_effective_quotas_and_matching.sql'],
  [150, '150_non_baseline_quotas_and_demand_matching.sql'],
  [151, '151_private_file_manifests.sql'],
  [152, '152_delete_unlinked_personal_drafts.sql'],
  [153, '153_delete_personal_draft_records.sql'],
  [154, '154_certificate_catalogue_review.sql'],
  [155, '155_unlisted_skill_claims.sql'],
];
const literal = value => "N'" + value.replaceAll("'", "''") + "'";
export function transactionMigration(
  source,
  version,
  { database = 'SS-SkillMgmtApp-SQL-Dev', server = 'ssskillmgmtappsqlsrvdev' } = {},
) {
  if (!migrations.some(([supported]) => supported === version))
    throw Error('Unsupported release migration.');
  const batches = source
    .replace(/^\uFEFF/, '')
    .split(/^GO\s*$/im)
    .filter(value => value.trim());
  return `-- Generated from the canonical migration. Use this wrapper for manual SSMS installation.
-- Target guard, per-version transaction and migration ledger are mandatory.
IF DB_NAME()<>${literal(database)} OR LOWER(CONVERT(nvarchar(128),SERVERPROPERTY('ServerName'))) NOT IN(${literal(server.toLowerCase())},${literal(server.toLowerCase() + '.database.windows.net')})
 THROW 51000,'Wrong SQL server/database. Review the release instructions before running.',1;
IF @@TRANCOUNT<>0 THROW 51000,'Use a fresh session without an existing transaction.',1;
IF OBJECT_ID(N'dbo.SchemaMigration',N'U') IS NULL THROW 51000,'Install the existing application baseline first.',1;
IF NOT EXISTS(SELECT 1 FROM dbo.SchemaMigration WHERE version=${version - 1}) THROW 51000,'The preceding migration is not recorded. Follow the ordered release instructions.',1;
${version === 134 ? 'SET ANSI_NULLS ON; SET QUOTED_IDENTIFIER ON; SET ANSI_PADDING ON; SET ANSI_WARNINGS ON; SET ARITHABORT ON; SET CONCAT_NULL_YIELDS_NULL ON; SET NUMERIC_ROUNDABORT OFF;\n' : ''}SET NOCOUNT ON;SET XACT_ABORT ON;SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
BEGIN TRY
 BEGIN TRANSACTION;
 IF EXISTS(SELECT 1 FROM dbo.SchemaMigration WITH(UPDLOCK,HOLDLOCK) WHERE version=${version}) BEGIN
  COMMIT;SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
  SELECT 'ALREADY_INSTALLED' AS outcome,${version} AS version;RETURN;
 END;
${batches.map(batch => ' EXEC sys.sp_executesql ' + literal(batch) + ';').join('\n')}
 INSERT dbo.SchemaMigration(version) VALUES(${version});
 COMMIT;SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 SELECT 'INSTALLED' AS outcome,${version} AS version;
END TRY BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK;
 SET TRANSACTION ISOLATION LEVEL READ COMMITTED;THROW;
END CATCH;
`;
}
export function migrationPackage(sourceCommit) {
  const files = {};
  const add = (name, content) => (files[name] = new TextEncoder().encode(content));
  for (const [index, [version, file]] of migrations.entries()) {
    const source = readFileSync(resolve(root, 'database/migrations', file), 'utf8');
    add(`${String(index + 1).padStart(2, '0')}_${file}`, transactionMigration(source, version));
    add('reference/' + file, source);
  }
  for (const path of [
    'database/operations/portfolio-mapping.template.sql',
    'database/operations/real-catalogue-data.template.sql',
  ])
    add('operations/' + path.split('/').at(-1), readFileSync(resolve(root, path), 'utf8'));
  add(
    '00_preflight.sql',
    `-- Read-only. Confirm the server/database and installed versions before maintenance.
SELECT CONVERT(nvarchar(128),SERVERPROPERTY('ServerName')) AS serverName,DB_NAME() AS databaseName;
SELECT version FROM dbo.SchemaMigration WHERE version>=87 ORDER BY version;
SELECT kind,COUNT(*) AS nodes FROM dbo.AccessOrgNode GROUP BY kind;
SELECT COUNT(*) AS clientsNeedingPortfolioMapping FROM dbo.AccessOrgNode c
LEFT JOIN dbo.AccessOrgNode f ON f.account_id=c.account_id AND f.node_id=c.parent_id AND f.kind='PORTFOLIO'
WHERE c.kind='DEPARTMENT' AND f.node_id IS NULL;
`,
  );
  add(
    'README.txt',
    `Audited integration schema delivery; source ${sourceCommit}

Company target: ssskillmgmtappsqlsrvdev / SS-SkillMgmtApp-SQL-Dev.
No company migration or data change has been performed by creating this package.

If 091 is already recorded, run 05_092_organization_manager_only_save.sql before
deploying the matching app ZIP. If 090 is recorded and the hierarchy mapping is
complete, run 04_091_search_people_administration.sql first.

1. Confirm a recoverable backup and stop application traffic/other writers.
2. Run 00_preflight.sql in the company database. Existing baseline through 087 is required.
3. Run 01_088_organization_portfolio.sql in SSMS. It records version 88 transactionally.
4. Use a PRIVATE copy of operations/portfolio-mapping.template.sql. Supply reviewed account,
   authorized administrator and every existing client/DU/Portfolio mapping. Do not invent
   default portfolios or manager links. Run execute=0, review revision/hash and the full map,
   then execute=1 with that exact receipt. Installing 088 alone does not map existing clients.
5. Run 02_089_portfolio_business_scopes.sql, 03_090_workflow_topic_recipients.sql,
   04_091_search_people_administration.sql, then 05_092_organization_manager_only_save.sql.
6. Apply 06_093_scheduled_certification_reminders.sql after 092. See the scheduler runbook.
7. Apply 07_094_read_only_notification_projections.sql after 093. It keeps notification
   reads authorization-equivalent while avoiding command-path workspace write locks.
8. Apply 08_095_paginate_expiry_reminders.sql after 094.
9. Apply 09_096_analytics_credential_coverage.sql after 095.
10. Apply 10_097_direct_report_expiry_reminder_link.sql after 096.
11. Apply 11_098_excel_bulk_data.sql after 097.
12. Apply 12_099_restrict_excel_exports.sql after 098.
13. Apply 13_100_automatic_catalogue_excel_upsert.sql after 099.
14. Apply 14_101_direct_report_certification_analytics.sql after 100.
15. Apply 15_102_scoped_announcements.sql after 101.
16. Apply 16_103_announcement_publisher_template.sql after 102.
17. Apply 17_104_announcement_publishing_in_access_templates.sql after 103.
18. Apply 18_105_announcement_scope_hierarchy.sql after 104.
19. Apply 19_106_announcement_pagination_retention.sql after 105. It adds pagination and the fixed 45-day expiry retention procedure.
20. Apply 20_107_announcement_response_updates.sql after 106. It adds opt-in edits to existing responses.
21. Apply 21_108_issuer_scoped_capability_leads.sql after 107. It enables audited issuer and organization scope assignments and approval fallback.
22. Apply 22_109_capability_lead_scope_and_approvals.sql after 108. It groups issuer grants under standard scoped assignments and enables parallel approvals, N+1 notifications and scoped certificate analytics.
23. Apply 23_110_beginner_proficiency_label.sql after 109. It renames rank one of the shared four-level framework to Beginner.
24. Apply 24_111_business_analytics_approvals.sql after 110. Existing Business Analytics assignments provide all-issuer approvals within their current scope.
25. Apply 25_112_business_issuer_coverage.sql after 111. It adds editable issuer coverage and shared enforcement for certificate analytics, exports, evidence and approvals.
26. Apply 26_113_shared_company_auth.sql after 112 before deploying the matching app. It moves hosted company sign-in state and sessions into shared SQL storage.
27. Apply 27_114_approval_queue_exports_response_versions.sql after 113 before deploying the matching app. It versions responses, pages the approvals queue, and tightens Excel export and import checks.
28. Apply 28_115_optional_approval_feedback.sql after 114 before deploying the matching app. Approval comments become optional. Rejection and change requests still require feedback.
29. Apply 29_116_readable_activity_records.sql after 115 to show readable record names in the authorized Activity log.
30. Apply 30_117_employee_excel_import.sql after 116 before using employee workbook imports.
31. Apply 31_118_skill_staleness_reminders.sql after 117 before deploying scheduled skill reminders.
32. Apply 32_119_ai_token_budgets.sql after 118 before deploying the token budget enforcement.
33. Apply 33_120_profile_manager_projection.sql after 119 before using external employee profiles.
34. Apply 34_121_template_feature_access.sql after 120 before configuring module access from templates.
35. Apply 35_122_employee_default_permissions.sql after 121 before editing Employee template permissions.
36. Apply 36_123_business_employee_card.sql after 122 before enabling scoped employee card reads.
37. Apply 37_124_functional_skills.sql after 123 to install the flat functional catalogue.
38. Apply 38_125_domain_experience.sql after 124 to install domain experience and scoped analytics.
39. Apply 39_126_domain_experience_retry_safety.sql after 125 before deploying safe submission retries.
40. Apply 40_127_domain_analytics_catalogue_filters.sql after 126 before deploying searchable Domain Analytics filters.
41. Apply 41_128_employee_excel_identity.sql after 127 before using Entra Object IDs in employee workbooks.
42. Apply 42_129_employee_excel_upsert.sql after 128 before updating existing employees through workbooks.
43. Apply 43_130_employee_excel_organization.sql after 129 before creating organization placements through employee workbooks.
44. Apply 44_131_access_projection_performance.sql after 130 to optimize access administration and reporting lookups.
45. Apply 45_132_parallel_workspace_reads.sql after 131 to permit concurrent read-only workspace transactions.
46. Apply 46_133_analytics_read_performance.sql after 132 to optimize scoped analytics and hierarchy reads.
47. Apply 47_134_incremental_analytics.sql after 133 before deploying the section-aware analytics API.
48. Apply 48_135_business_read_admission.sql after 134 before deploying the optimized administration and catalogue reads.
49. Apply 49_136_response_notification_roster_reads.sql after 135 to optimize announcement responses, notifications and access roster reads.
50. Apply 50_137_bulk_role_assignment_reads.sql after 136 to enable atomic template membership changes and bounded directory/response reads.
51. Apply 51_138_assignment_paging_and_receipts.sql after 137 for paged role assignments, save receipts and response cursors.
52. Apply 52_139_assignment_and_response_recovery.sql after 138 for stable response cursors, bounded receipt retention and direct assignment paging.
53. Apply 53_140_optional_certificate_skill_links.sql after 139 before allowing certificate-only requests.
54. Apply 54_141_personal_portfolio_paging.sql after 140 for filtered personal portfolio pages and aggregate counts.
55. Apply 55_142_domain_activity_labels.sql after 141 for readable domain experience and catalogue audit labels.
56. Apply 56_143_audit_owner_and_read_transactions.sql after 142.
57. Apply 57_144_ai_template_token_limits.sql after 143.
58. Apply 58_145_ai_quota_eligible_roster.sql after 144.
59. Apply 59_146_functional_skill_workbooks.sql after 145.
60. Apply 60_147_ai_quota_lock_duration.sql after 146.
61. Apply 61_148_exact_personal_skill_status.sql after 147.
62. Apply 62_149_effective_quotas_and_matching.sql after 148.
63. Apply 63_150_non_baseline_quotas_and_demand_matching.sql after 149.
64. Apply 64_151_private_file_manifests.sql after 150.
65. Apply 65_152_delete_unlinked_personal_drafts.sql after 151.
66. Apply 66_153_delete_personal_draft_records.sql after 152.
67. Apply 67_154_certificate_catalogue_review.sql after 153.
68. Apply 68_155_unlisted_skill_claims.sql after 154.
69. Deploy the matching application ZIP, restore traffic and verify SSO, scoped totals/export,
   module audiences, request topic/recipient discovery, assigned-manager review and People & Access search.

Publishing follows existing effective Business Analytics or Admin assignments. Select an eligible concrete audience when publishing.

Use the root numbered wrappers for manual SSMS installation. They guard the target, preserve
the migration ledger, roll back failed versions and skip already recorded versions. The raw
reference/ files are supplied for review, not an alternate installation path. The normal
repository migration CLI also records versions, but applies all pending schema before the
separate reviewed mapping; traffic must remain stopped throughout.

The optional real-catalogue-data.template.sql is NOT a required schema migration. It defaults
to preview, requires a separate actor/revision/hash and issuer-source review, and must not be
executed as part of this schema rollout without reviewing the proposed data.

The code-first branch and deferred scheduler migration 065 are excluded. See the
coverage report for test results. Hosted acceptance requires separate verification.
`,
  );
  const manifest = {
    sourceCommit,
    expectedPreviousVersion: 87,
    versions: migrations.map(([v]) => v),
    mappingRequiredAfter: 88,
    files: Object.entries(files).map(([path, bytes]) => ({
      path,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })),
  };
  add('migration-manifest.json', JSON.stringify(manifest, null, 2));
  return {
    archive: zipSync(files, { level: 6, mtime: new Date('2020-01-01T00:00:00Z') }),
    manifest,
  };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  const result = migrationPackage(sourceCommit);
  mkdirSync(resolve(root, 'artifacts'), { recursive: true });
  const sha256 = createHash('sha256').update(result.archive).digest('hex');
  const path = resolve(root, `artifacts/skills-migrations-${sha256.slice(0, 12)}.zip`);
  writeFileSync(path, result.archive);
  console.log(
    JSON.stringify({
      path,
      sha256,
      sourceCommit,
    }),
  );
}
