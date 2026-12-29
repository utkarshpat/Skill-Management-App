import { readFile } from 'node:fs/promises';
import sql from 'mssql';
import { withDatabase } from './shared/database.js';

const command = process.argv[2];
if (command !== 'check' && command !== 'migrate') {
  console.error('Usage: database-cli.ts check|migrate');
  process.exitCode = 1;
} else {
  try {
    await withDatabase(async pool => {
      const info = await pool
        .request()
        .query('SELECT DB_NAME() AS database_name, CAST(1 AS int) AS connected;');
      console.log('SQL connection verified:', info.recordset[0].database_name);
      if (command === 'migrate') {
        // Run only the reviewed repository migration; never accept arbitrary SQL from HTTP.
        const initialized = await pool
          .request()
          .query(
            "SELECT CASE WHEN OBJECT_ID(N'dbo.SchemaMigration', N'U') IS NULL THEN 0 ELSE 1 END AS initialized;",
          );
        if (!initialized.recordset[0].initialized) {
          await pool
            .request()
            .query(
              await readFile(
                new URL(
                  '../../../database/migrations/001_identity_authorization.sql',
                  import.meta.url,
                ),
                'utf8',
              ),
            );
          console.log('Migration 001 applied.');
        }
        for (const [version, filename] of [
          [2, '002_own_profile.sql'],
          [3, '003_custom_access.sql'],
          [4, '004_microsoft_access.sql'],
          [5, '005_organization_setup.sql'],
          [6, '006_department_membership.sql'],
          [7, '007_skill_catalogue.sql'],
          [8, '008_skill_claim_drafts.sql'],
          [9, '009_ai_conversations.sql'],
          [10, '010_skill_claim_reviews.sql'],
          [11, '011_empty_skill_search.sql'],
          [12, '012_versioned_skill_framework.sql'],
          [13, '013_claim_catalogue_discovery.sql'],
          [14, '014_employee_learning.sql'],
          [15, '015_learning_log_capacity.sql'],
          [16, '016_learning_skill_mapping.sql'],
          [17, '017_learning_practice.sql'],
          [18, '018_learning_recovery.sql'],
          [19, '019_requests_incidents.sql'],
          [20, '020_workflow_recipient_search.sql'],
          [21, '021_workflow_workbench.sql'],
          [22, '022_workflow_list.sql'],
          [23, '023_workflow_lifecycle.sql'],
          [24, '024_workflow_participant_assignment.sql'],
          [25, '025_workflow_timeline_text.sql'],
          [26, '026_dashboard_skill_summary.sql'],
          [27, '027_direct_report_capability.sql'],
          [28, '028_skill_review_workbench.sql'],
          [29, '029_notification_destinations.sql'],
          [30, '030_reporting_review_access.sql'],
          [31, '031_effective_access_baseline.sql'],
          [32, '032_access_reporting_snapshot.sql'],
          [33, '033_reporting_scope_integrity.sql'],
          [34, '034_exact_claim_review_access.sql'],
          [35, '035_team_capability_analytics.sql'],
          [36, '036_learning_recommendations.sql'],
          [37, '037_recommendation_permission_contract.sql'],
          [38, '038_recommendation_recipient_discovery.sql'],
          [39, '039_access_read_optimization.sql'],
          [40, '040_shared_ai_budget.sql'],
          [41, '041_dashboard_top_skills.sql'],
          [42, '042_skill_last_used.sql'],
          [43, '043_own_organization_profile.sql'],
          [44, '044_standard_proficiency.sql'],
          [45, '045_person_employment.sql'],
          [46, '046_own_skill_read_access.sql'],
          [47, '047_bounded_growth_claims.sql'],
          [48, '048_actor_access_context.sql'],
          [49, '049_paginated_access_audit.sql'],
          [50, '050_skill_evidence.sql'],
          [51, '051_submitted_skill_evidence.sql'],
          [52, '052_primary_capability.sql'],
          [53, '053_certification_records.sql'],
          [54, '054_certification_images.sql'],
          [55, '055_required_certificate_image.sql'],
          [56, '056_certificate_files.sql'],
          [57, '057_certification_expiry_reminders.sql'],
          [58, '058_certification_review_workspace.sql'],
          [59, '059_certification_send_idempotency.sql'],
          [60, '060_business_operations.sql'],
          [61, '061_business_workflows.sql'],
          [62, '062_business_audit_reliability.sql'],
          [63, '063_credential_renewal_reliability.sql'],
          [64, '064_business_workflow_recovery.sql'],
          [66, '066_amendment_lifecycle.sql'],
          [67, '067_access_profile_administration.sql'],
          [68, '068_business_access_audit_subjects.sql'],
          [69, '069_business_record_attribution.sql'],
          [70, '070_business_submitted_files.sql'],
          [71, '071_linked_capability_submissions.sql'],
          [72, '072_legacy_certification_resubmission.sql'],
          [73, '073_capability_draft_removal.sql'],
          [74, '074_four_level_proficiency.sql'],
          [75, '075_certification_duplicate_identity.sql'],
          [76, '076_optional_skill_description.sql'],
          [77, '077_capability_draft_recovery_metadata.sql'],
          [78, '078_credential_skill_master_mappings.sql'],
          [79, '079_combined_review_queue_totals.sql'],
          [80, '080_approved_renewal_portfolio.sql'],
          [81, '081_workflow_notification_details.sql'],
          [82, '082_conversational_people_search.sql'],
          [83, '083_full_catalogue_coverage.sql'],
          [84, '084_skill_evidence_documents.sql'],
          [85, '085_private_file_storage.sql'],
          [86, '086_catalogue_forms_shared_criteria.sql'],
          [87, '087_direct_catalogue_management.sql'],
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
        ] as const) {
          const transaction = new sql.Transaction(pool);
          await transaction.begin();
          try {
            const applied = await new sql.Request(transaction)
              .input('version', sql.Int, version)
              .query(
                'SELECT version FROM dbo.SchemaMigration WITH (UPDLOCK, HOLDLOCK) WHERE version = @version;',
              );
            if (!applied.recordset.length) {
              const source = await readFile(
                new URL(`../../../database/migrations/${filename}`, import.meta.url),
                'utf8',
              );
              for (const batch of source.split(/^GO\s*$/m))
                if (batch.trim()) await new sql.Request(transaction).batch(batch);
              await new sql.Request(transaction)
                .input('version', sql.Int, version)
                .query('INSERT INTO dbo.SchemaMigration(version) VALUES (@version);');
              console.log(`Migration ${version} applied.`);
            }
            await transaction.commit();
          } catch (error) {
            await transaction.rollback();
            const detail = error as { number?: number; lineNumber?: number; message?: string };
            if (detail.number)
              console.error(
                `Migration ${version} failed: SQL ${detail.number}, line ${detail.lineNumber ?? 'unknown'}: ${detail.message?.slice(0, 300) ?? 'Statement rejected.'}`,
              );
            throw error;
          }
        }
      }
      const exists = await pool
        .request()
        .query(
          "SELECT CASE WHEN OBJECT_ID(N'dbo.SchemaMigration', N'U') IS NULL THEN 0 ELSE 1 END AS has_migrations;",
        );
      if (exists.recordset[0].has_migrations === 0) {
        console.log(
          'Schema is not initialized. Run db:migrate after verifying the target database.',
        );
        return;
      }
      const versions = await pool
        .request()
        .query('SELECT version FROM dbo.SchemaMigration ORDER BY version;');
      console.log('Applied migrations:', versions.recordset.map(row => row.version).join(', '));
      const roles = await pool.request().query('SELECT COUNT(*) AS role_count FROM dbo.AppRole;');
      console.log('Role seeds:', roles.recordset[0].role_count);
    });
  } catch (error) {
    // Driver errors may include identity details or configuration; do not log raw objects.
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String(error.code)
        : 'SQL_SETUP_FAILED';
    console.error(
      `Database setup failed (${code}). Check configuration, local Azure sign-in and the server firewall. No connection secrets are printed.`,
    );
    process.exitCode = 1;
  }
}
