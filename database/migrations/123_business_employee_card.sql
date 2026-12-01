CREATE OR ALTER PROCEDURE dbo.BusinessEmployeeCard
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@employee_code nvarchar(40),
 @scope uniqueidentifier=NULL,@hierarchy uniqueidentifier=NULL,@dataset varchar(20),@page int
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
 BEGIN TRY
  BEGIN TRANSACTION;
  DECLARE @revision int;
  SELECT @revision=revision FROM dbo.AccessWorkspace WITH(HOLDLOCK) WHERE account_id=@account_id;
  IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(
   SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id
  ) THROW 51003,'Workspace denied.',1;
  IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 OR dbo.BusinessHasAccess(@account_id,@actor_id)<>1
   THROW 51003,'Business access denied.',1;
  IF @employee_code IS NULL OR TRIM(@employee_code)=N'' OR @dataset IS NULL OR @dataset NOT IN('skills','certifications') OR @page IS NULL OR @page NOT BETWEEN 1 AND 10000
   THROW 51000,'Invalid employee card filters.',1;
  IF @scope IS NOT NULL AND dbo.BusinessResponsibilityUsable(@account_id,@actor_id,@scope)<>1
   THROW 51003,'Selected scope unavailable.',1;
  DECLARE @hierarchy_kind varchar(20),@person uniqueidentifier;
  IF @hierarchy IS NOT NULL BEGIN
   SELECT @hierarchy_kind=kind FROM dbo.BusinessHierarchy(@account_id,@actor_id) WHERE id=@hierarchy;
   IF @hierarchy_kind IS NULL THROW 51003,'Selected hierarchy unavailable.',1;
  END;
  SELECT @person=p.person_id FROM dbo.AccessPerson p
   JOIN dbo.BusinessVisiblePeople(@account_id,@actor_id,@scope) visible ON visible.person_id=p.person_id
   WHERE p.account_id=@account_id AND p.active=1 AND p.employee_code=@employee_code
   AND (@hierarchy IS NULL OR EXISTS(
    SELECT 1 FROM dbo.BusinessScopePeople(@account_id,@hierarchy_kind,@hierarchy) h WHERE h.person_id=p.person_id
   ));
  IF @person IS NULL THROW 51004,'Employee card unavailable.',1;

  DECLARE @scopes nvarchar(max)=JSON_QUERY(dbo.BusinessProjection(@account_id,@actor_id),'$.scopes');
  DECLARE @context nvarchar(max)=(
   SELECT @revision AS revision,JSON_QUERY(@scopes) AS scopes FOR JSON PATH,WITHOUT_ARRAY_WRAPPER
  );
  DECLARE @profile nvarchar(max)=(
   SELECT p.display_name AS name,p.employee_code AS employeeCode,p.job_title AS jobTitle,
    placement.display_name AS placement,manager.display_name AS reportingManager
   FROM dbo.AccessPerson p
   LEFT JOIN dbo.AccessOrgAssignment assignment ON assignment.account_id=p.account_id AND assignment.person_id=p.person_id
   LEFT JOIN dbo.AccessOrgNode placement ON placement.account_id=p.account_id AND placement.node_id=assignment.team_id AND placement.active=1
   LEFT JOIN dbo.AccessPerson manager ON manager.account_id=p.account_id AND manager.person_id=assignment.manager_id AND manager.active=1
    AND dbo.AccessReportingValid(@account_id,@person)=1
    AND EXISTS (SELECT 1 FROM dbo.BusinessVisiblePeople(@account_id,@actor_id,@scope) m WHERE m.person_id=manager.person_id)
   WHERE p.account_id=@account_id AND p.person_id=@person FOR JSON PATH,WITHOUT_ARRAY_WRAPPER
  );
  DECLARE @rows nvarchar(max),@total int,@today date=CONVERT(date,SYSUTCDATETIME()),@offset int=(@page-1)*25;
  IF @dataset='skills' BEGIN
   SELECT c.claim_id AS id,c.skill_name AS name,c.category,c.claimed_rank AS recordedRank,
    CASE WHEN EXISTS(
     SELECT 1 FROM dbo.SkillDefinitionVersion v WHERE v.account_id=c.account_id AND v.skill_id=c.skill_id
      AND v.definition_revision=c.definition_revision AND v.framework_id='00000000-0000-4000-8000-000000000003'
    ) THEN c.claimed_rank END AS chartRank,c.status,c.submitted_at AS submittedAt,c.reviewed_at AS reviewedAt,c.updated_at
   INTO #skills FROM dbo.SkillClaimDraft c WHERE c.account_id=@account_id AND c.person_id=@person AND c.status<>'DRAFT';
   SELECT @total=COUNT(*) FROM #skills;
   SET @rows=(SELECT id,name,category,recordedRank,chartRank,status,submittedAt,reviewedAt FROM #skills
    ORDER BY updated_at DESC,id OFFSET @offset ROWS FETCH NEXT 25 ROWS ONLY FOR JSON PATH);
  END ELSE BEGIN
   SELECT c.id,c.certification_name AS name,c.provider AS issuer,c.category,c.status,c.submitted_at AS submittedAt,
    c.reviewed_at AS reviewedAt,c.issue_date AS issued,c.expiry_date AS expiry,
    CASE WHEN c.expiry_date IS NULL THEN 'NO_EXPIRY' WHEN c.expiry_date<@today THEN 'EXPIRED' ELSE 'CURRENT' END AS validity,c.updated_at
   INTO #certifications FROM dbo.CurrentCertificationRecord c
   WHERE c.account_id=@account_id AND c.person_id=@person AND c.status<>'DRAFT'
    AND dbo.BusinessIssuerDenied(@account_id,@actor_id,@person,c.provider)=0;
   SELECT @total=COUNT(*) FROM #certifications;
   SET @rows=(SELECT id,name,issuer,category,status,submittedAt,reviewedAt,issued,expiry,validity FROM #certifications
    ORDER BY updated_at DESC,id OFFSET @offset ROWS FETCH NEXT 25 ROWS ONLY FOR JSON PATH);
  END;
  SELECT (SELECT JSON_QUERY(@context) AS context,JSON_QUERY(@profile) AS profile,
    JSON_QUERY(ISNULL(@rows,N'[]')) AS rows,@total AS total,@page AS page,25 AS pageSize
    FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS json;
  COMMIT TRANSACTION;
  SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
  SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
  THROW;
 END CATCH;
END;
GO
GRANT EXECUTE ON dbo.BusinessEmployeeCard TO [skill_management_runtime];
GO
