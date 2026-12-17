-- Avoid scanning every reporting edge for each employee in access projections.
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.AccessOrgAssignment') AND name=N'IX_AccessOrgAssignment_Manager')
 CREATE INDEX IX_AccessOrgAssignment_Manager ON dbo.AccessOrgAssignment(account_id,manager_id,person_id);
GO
CREATE OR ALTER FUNCTION dbo.AccessHasValidDirectReports(@account uniqueidentifier,@person uniqueidentifier)
RETURNS bit AS
BEGIN
 IF NOT EXISTS(SELECT 1 FROM dbo.AccessOrgAssignment o JOIN dbo.AccessPerson report ON report.account_id=o.account_id AND report.person_id=o.person_id AND report.active=1
  WHERE o.account_id=@account AND o.manager_id=@person AND o.person_id<>@person) RETURN 0;
 IF dbo.AccessReportingValid(@account,@person)<>1 RETURN 0;
 IF EXISTS(SELECT 1 FROM dbo.AccessOrgAssignment o JOIN dbo.AccessPerson report ON report.account_id=o.account_id AND report.person_id=o.person_id AND report.active=1
  WHERE o.account_id=@account AND o.manager_id=@person AND o.person_id<>@person AND dbo.AccessReportingValid(@account,o.person_id)=1) RETURN 1;
 RETURN 0;
END;
GO
-- The assignment key is (account_id,person_id). Walking down from active
-- roots visits each valid person once, excluding cycles, inactive ancestors,
-- missing parents and chains beyond AccessReportingValid's 200-edge limit.
CREATE OR ALTER FUNCTION dbo.ValidWorkspaceManagers(@account uniqueidentifier)
RETURNS TABLE AS RETURN (
 WITH tree AS (
  SELECT p.person_id,a.manager_id,0 AS depth
  FROM dbo.AccessPerson p LEFT JOIN dbo.AccessOrgAssignment a
   ON a.account_id=p.account_id AND a.person_id=p.person_id
  WHERE p.account_id=@account AND p.active=1 AND a.manager_id IS NULL
  UNION ALL
  SELECT a.person_id,a.manager_id,t.depth+1 FROM tree t
  JOIN dbo.AccessOrgAssignment a ON a.account_id=@account AND a.manager_id=t.person_id
  JOIN dbo.AccessPerson p ON p.account_id=a.account_id AND p.person_id=a.person_id AND p.active=1
  WHERE t.depth<200
 )
 SELECT DISTINCT manager_id AS person_id FROM tree WHERE manager_id IS NOT NULL
);
GO
CREATE OR ALTER FUNCTION dbo.BusinessProjection(@account uniqueidentifier,@actor uniqueidentifier) RETURNS nvarchar(max) AS BEGIN
 DECLARE @result nvarchar(max);
 IF NOT EXISTS(SELECT 1 FROM dbo.AccessPersonRole WHERE account_id=@account AND person_id=@actor)
 AND NOT EXISTS(SELECT 1 FROM dbo.AccessPersonOverride WHERE account_id=@account AND person_id=@actor)
 AND NOT EXISTS(SELECT 1 FROM dbo.BusinessResponsibility WHERE account_id=@account AND person_id=@actor)
 BEGIN
  DECLARE @active bit=0,@learning bit=NULL,@requests bit=NULL,@amend bit=0;
  IF EXISTS(SELECT 1 FROM dbo.AccessPerson p JOIN dbo.Account a ON a.account_id=p.account_id
   WHERE p.account_id=@account AND p.person_id=@actor AND p.active=1 AND a.status='ACTIVE') SET @active=1;
  IF EXISTS(SELECT 1 FROM dbo.AccessTemplateFeature WHERE account_id=@account)
  BEGIN
   SET @learning=0;SET @requests=0;
   IF @active=1 SELECT @learning=learning_enabled,@requests=requests_enabled FROM dbo.AccessTemplateFeature
    WHERE account_id=@account AND template='EMPLOYEE';
  END;
  IF dbo.AccessHasValidDirectReports(@account,@actor)=1 SET @amend=dbo.BusinessAmendCan(@account,@actor);
  SELECT @result=(SELECT w.personal_baseline_enabled AS personalBaseline,
   JSON_QUERY(COALESCE(w.employee_permissions,dbo.DefaultEmployeePermissions())) AS employeePermissions,
   @learning AS learningEnabled,@requests AS requestsEnabled,CONVERT(bit,0) AS [view],
   CONVERT(bit,0) AS [export],CONVERT(bit,0) AS systemAdmin,@amend AS amend,
   CONVERT(bit,0) AS manage,CONVERT(bit,0) AS adminDenied,CONVERT(bit,0) AS demandView,
   CONVERT(bit,0) AS demandCreate,CONVERT(bit,0) AS matchingView,CONVERT(bit,0) AS matchingRun,
   CONVERT(bit,0) AS shortlist,CONVERT(bit,0) AS approve
   FROM dbo.AccessWorkspace w WHERE w.account_id=@account FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
  RETURN @result;
 END;
 DECLARE @view bit=dbo.BusinessHasAccess(@account,@actor),@manage bit=0,@approve bit=0,
 @export bit=0,@demandView bit=0,@demandCreate bit=0,@matchingView bit=0,@matchingRun bit=0,@shortlist bit=0;
 IF dbo.AccessCan(@account,@actor,'permissions.manage',0)=1
 BEGIN
  IF dbo.AccessCan(@account,@actor,'users.manage',0)=1 AND dbo.AccessCan(@account,@actor,'audit.view',0)=1
  BEGIN
   SET @manage=dbo.AccessCan(@account,@actor,'profile.view',1);
   IF dbo.AccessCan(@account,@actor,'skill.catalogue.manage',0)=1 AND dbo.BusinessLegacyDenied(@account,@actor,'request.approve')=0 SET @approve=1;
  END;
 END;
 IF @view=1
 BEGIN
  IF dbo.BusinessLegacyDenied(@account,@actor,'reports.export')=0 SET @export=1;
  IF dbo.BusinessLegacyDenied(@account,@actor,'demand.view')=0
  BEGIN
   SET @demandView=1;
   IF dbo.AccessCan(@account,@actor,'skill.view',0)=1 AND dbo.BusinessLegacyDenied(@account,@actor,'demand.create')=0 SET @demandCreate=1;
   IF dbo.BusinessLegacyDenied(@account,@actor,'matching.view')=0
   BEGIN
    SET @matchingView=1;
    IF dbo.BusinessLegacyDenied(@account,@actor,'matching.run')=0
    BEGIN
     SET @matchingRun=1;
     IF dbo.BusinessLegacyDenied(@account,@actor,'matching.shortlist')=0 SET @shortlist=1;
    END;
   END;
  END;
 END;
 SELECT @result=(SELECT w.personal_baseline_enabled AS personalBaseline,
 JSON_QUERY(COALESCE(w.employee_permissions,dbo.DefaultEmployeePermissions())) AS employeePermissions,
 dbo.TemplateFeatureAllowed(@account,@actor,'learning') AS learningEnabled,
 dbo.TemplateFeatureAllowed(@account,@actor,'requests') AS requestsEnabled,@view AS [view],
 @export AS [export],
 dbo.BusinessSystemAdmin(@account,@actor) AS systemAdmin,dbo.BusinessAmendCan(@account,@actor) AS amend,
 @manage AS manage,
 CONVERT(bit,CASE WHEN EXISTS(SELECT 1 FROM dbo.BusinessResponsibility WHERE account_id=@account AND person_id=@actor AND bundle='SYSTEM_ADMIN' AND active=1 AND effect='DENY' AND valid_until>SYSUTCDATETIME()) THEN 1 ELSE 0 END) AS adminDenied,
 @demandView AS demandView,
 @demandCreate AS demandCreate,
 @matchingView AS matchingView,
 @matchingRun AS matchingRun,
 @shortlist AS shortlist,
 @approve AS approve,
 JSON_QUERY((SELECT g.id,g.bundle,g.scope_kind AS kind,g.scope_id AS scopeId,COALESCE(p.name,n.display_name,N'Organization') AS label,g.effect,g.valid_until AS validUntil,g.reason FROM dbo.BusinessResponsibility g LEFT JOIN dbo.BusinessProject p ON g.scope_kind='PROJECT' AND p.account_id=g.account_id AND p.id=g.scope_id LEFT JOIN dbo.AccessOrgNode n ON g.scope_kind IN('DELIVERY_UNIT','PORTFOLIO','DEPARTMENT') AND n.account_id=g.account_id AND n.node_id=g.scope_id WHERE g.account_id=@account AND g.person_id=@actor AND g.active=1 AND (g.valid_until IS NULL OR g.valid_until>SYSUTCDATETIME()) AND dbo.BusinessScopeValid(@account,g.scope_kind,g.scope_id)=1 AND (g.effect='DENY' OR dbo.BusinessResponsibilityUsable(@account,@actor,g.id)=1) FOR JSON PATH,INCLUDE_NULL_VALUES)) AS scopes FROM dbo.AccessWorkspace w WHERE w.account_id=@account FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 RETURN @result;
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadAccessWorkspace @account_id uniqueidentifier,@include_audit bit=1,@audit_person_id uniqueidentifier=NULL,
 @review_actor uniqueidentifier=NULL,@review_subject uniqueidentifier=NULL AS
BEGIN
 SET NOCOUNT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace access denied.',1;
 IF NOT EXISTS(SELECT 1 FROM dbo.AccessWorkspace w JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE') THROW 51004,'Workspace unavailable.',1;
 SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
 BEGIN TRY BEGIN TRANSACTION;
 SELECT revision FROM dbo.AccessWorkspace WITH(HOLDLOCK) WHERE account_id=@account_id;
 -- Exact review checks need the actor, direct reports and the actor's
 -- ancestors (including the manager who can review an own submission).
 -- Keep every edge of those people, including invalid and cyclic edges.
 CREATE TABLE #review_people(person_id uniqueidentifier PRIMARY KEY);
 IF @review_actor IS NOT NULL
 BEGIN
  SET @include_audit=0;
  ;WITH chain AS (
   SELECT @review_actor AS person_id,0 AS depth
   UNION ALL
   SELECT a.manager_id,c.depth+1 FROM chain c JOIN dbo.AccessOrgAssignment a
    ON a.account_id=@account_id AND a.person_id=c.person_id
   WHERE a.manager_id IS NOT NULL AND c.depth<201
  )
  INSERT #review_people
  SELECT person_id FROM chain
  UNION SELECT person_id FROM dbo.AccessOrgAssignment WHERE account_id=@account_id AND manager_id=@review_actor
  UNION SELECT @review_subject WHERE @review_subject IS NOT NULL
  OPTION(MAXRECURSION 201);
 END;
 CREATE TABLE #valid_managers(person_id uniqueidentifier PRIMARY KEY);
 -- Materialize first. SQL Server can push a scalar predicate below DISTINCT
 -- and walk the same manager chain once for every employee in the workspace.
 INSERT #valid_managers
 SELECT DISTINCT manager_id FROM dbo.AccessOrgAssignment WHERE account_id=@account_id AND manager_id IS NOT NULL
 AND (@review_actor IS NULL OR manager_id IN (SELECT person_id FROM #review_people));
 IF (SELECT COUNT(*) FROM #valid_managers)>100
 BEGIN
  DELETE FROM #valid_managers;
  INSERT #valid_managers SELECT person_id FROM dbo.ValidWorkspaceManagers(@account_id) OPTION(MAXRECURSION 201);
 END
 ELSE DELETE FROM #valid_managers WHERE dbo.AccessHasValidDirectReports(@account_id,person_id)=0;
 CREATE TABLE #person_projection(person_id uniqueidentifier PRIMARY KEY,active bit NOT NULL,hasDirectReports bit NOT NULL,individual bit NOT NULL,businessJson nvarchar(max) NULL);
 INSERT #person_projection(person_id,active,hasDirectReports,individual)
 SELECT p.person_id,p.active,CONVERT(bit,CASE WHEN m.person_id IS NULL THEN 0 ELSE 1 END),
 CONVERT(bit,CASE WHEN EXISTS(SELECT 1 FROM dbo.AccessPersonRole r WHERE r.account_id=p.account_id AND r.person_id=p.person_id)
  OR EXISTS(SELECT 1 FROM dbo.AccessPersonOverride r WHERE r.account_id=p.account_id AND r.person_id=p.person_id)
  OR EXISTS(SELECT 1 FROM dbo.BusinessResponsibility r WHERE r.account_id=p.account_id AND r.person_id=p.person_id)
  THEN 1 ELSE 0 END)
 FROM dbo.AccessPerson p LEFT JOIN #valid_managers m ON m.person_id=p.person_id WHERE p.account_id=@account_id
 AND (@review_actor IS NULL OR p.person_id IN (SELECT person_id FROM #review_people));
 -- Employees in the same active and reporting status with no individual grants
 -- have the same projection. Compute it once per group through the canonical function.
 DECLARE @activePerson uniqueidentifier,@inactivePerson uniqueidentifier,@activeProjection nvarchar(max),@inactiveProjection nvarchar(max);
 SELECT TOP(1) @activePerson=person_id FROM #person_projection WHERE individual=0 AND active=1 AND hasDirectReports=0;
 SELECT TOP(1) @inactivePerson=person_id FROM #person_projection WHERE individual=0 AND active=0;
 DECLARE @managerPerson uniqueidentifier,@managerProjection nvarchar(max);
 SELECT TOP(1) @managerPerson=person_id FROM #person_projection WHERE individual=0 AND hasDirectReports=1;
 IF @managerPerson IS NOT NULL SET @managerProjection=dbo.BusinessProjection(@account_id,@managerPerson);
 IF @activePerson IS NOT NULL SET @activeProjection=dbo.BusinessProjection(@account_id,@activePerson);
 IF @inactivePerson IS NOT NULL SET @inactiveProjection=dbo.BusinessProjection(@account_id,@inactivePerson);
 UPDATE #person_projection SET businessJson=CASE WHEN hasDirectReports=1 THEN @managerProjection WHEN active=1 THEN @activeProjection ELSE @inactiveProjection END WHERE individual=0;
 UPDATE #person_projection SET businessJson=dbo.BusinessProjection(@account_id,person_id) WHERE individual=1;

 SELECT role_id AS id,display_name AS name FROM dbo.AccountRole WHERE account_id=@account_id ORDER BY display_name;
 SELECT role_id AS roleId,permission_code AS permission,scope_kind AS scope,effect,valid_until AS validUntil FROM dbo.AccountRolePermission WHERE account_id=@account_id ORDER BY role_id,permission_code,scope_kind;
 SELECT p.person_id AS id,p.display_name AS displayName,p.employee_code AS employeeCode,p.job_title AS jobTitle,p.grade,
 p.primary_capability_id AS primaryCapabilityId,c.display_name AS primaryCapabilityName,c.status AS primaryCapabilityStatus,p.active,p.entra_object_id AS entraObjectId,projection.businessJson,projection.hasDirectReports
 FROM dbo.AccessPerson p JOIN #person_projection projection ON projection.person_id=p.person_id LEFT JOIN dbo.SkillCatalogue c ON c.account_id=p.account_id AND c.skill_id=p.primary_capability_id WHERE p.account_id=@account_id ORDER BY p.employee_code;
 SELECT person_id AS personId,role_id AS roleId FROM dbo.AccessPersonRole WHERE account_id=@account_id AND (@review_actor IS NULL OR person_id IN (SELECT person_id FROM #review_people)) ORDER BY person_id,role_id;
 SELECT person_id AS personId,permission_code AS permission,scope_kind AS scope,effect,valid_until AS validUntil,reason FROM dbo.AccessPersonOverride WHERE account_id=@account_id AND (@review_actor IS NULL OR person_id IN (SELECT person_id FROM #review_people)) ORDER BY person_id,permission_code,scope_kind;
 SELECT actor_id AS actorId,action,target_id AS targetId,occurred_at AS at,revision,before_json AS [before],after_json AS [after] FROM dbo.AccessAudit WHERE account_id=@account_id AND @include_audit=1 AND (@audit_person_id IS NULL OR (target_id=@audit_person_id AND action='person.updated')) ORDER BY revision;
 SELECT person_id AS personId,manager_id AS managerId FROM dbo.AccessOrgAssignment WHERE account_id=@account_id AND (@review_actor IS NULL OR person_id IN (SELECT person_id FROM #review_people)) ORDER BY person_id;
 COMMIT TRANSACTION;SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 END TRY BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 SET TRANSACTION ISOLATION LEVEL READ COMMITTED;THROW;
 END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.BusinessAdministration @account_id uniqueidentifier,@actor_id uniqueidentifier,@person_id uniqueidentifier=NULL AS BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
 BEGIN TRY BEGIN TRANSACTION;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 DECLARE @revision int;SELECT @revision=revision FROM dbo.AccessWorkspace WITH(HOLDLOCK) WHERE account_id=@account_id;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 OR dbo.AccessCan(@account_id,@actor_id,'permissions.manage',0)<>1 OR dbo.AccessCan(@account_id,@actor_id,'users.manage',0)<>1 OR dbo.AccessCan(@account_id,@actor_id,'audit.view',0)<>1 THROW 51003,'Administration denied.',1;
 IF @person_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dbo.AccessPerson WHERE account_id=@account_id AND person_id=@person_id) THROW 51004,'Person unavailable.',1;
 CREATE TABLE #valid_managers(person_id uniqueidentifier PRIMARY KEY);
 -- Materialize first. SQL Server can push a scalar predicate below DISTINCT
 -- and walk the same manager chain once for every employee in the workspace.
 INSERT #valid_managers
 SELECT DISTINCT manager_id FROM dbo.AccessOrgAssignment WHERE account_id=@account_id AND manager_id IS NOT NULL AND (@person_id IS NULL OR manager_id=@person_id);
 IF (SELECT COUNT(*) FROM #valid_managers)>100
 BEGIN
  DELETE FROM #valid_managers;
  INSERT #valid_managers SELECT person_id FROM dbo.ValidWorkspaceManagers(@account_id) OPTION(MAXRECURSION 201);
 END
 ELSE DELETE FROM #valid_managers WHERE dbo.AccessHasValidDirectReports(@account_id,person_id)=0;
 CREATE TABLE #person_access(person_id uniqueidentifier PRIMARY KEY,active bit NOT NULL,customProfile bit NOT NULL,employeeAccess bit NOT NULL DEFAULT 0,hasDirectReports bit NOT NULL, managerAccess bit NOT NULL DEFAULT 0, analyticsAccess bit NOT NULL DEFAULT 0, issuerAnalyticsAccess bit NOT NULL DEFAULT 0, adminAccess bit NOT NULL DEFAULT 0);
 INSERT #person_access(person_id,active,customProfile,hasDirectReports)
 SELECT p.person_id,p.active,
 CONVERT(bit,CASE WHEN EXISTS(SELECT 1 FROM dbo.AccessPersonRole r WHERE r.account_id=p.account_id AND r.person_id=p.person_id)
  OR EXISTS(SELECT 1 FROM dbo.AccessPersonOverride r WHERE r.account_id=p.account_id AND r.person_id=p.person_id) THEN 1 ELSE 0 END),
 CONVERT(bit,CASE WHEN m.person_id IS NULL THEN 0 ELSE 1 END)
 FROM dbo.AccessPerson p LEFT JOIN #valid_managers m ON m.person_id=p.person_id WHERE p.account_id=@account_id AND (@person_id IS NULL OR p.person_id=@person_id);
 -- Profile viewing uses the shared Employee baseline for active people without
 -- role assignments or individual exceptions. Resolve that decision once first.
 DECLARE @baselinePerson uniqueidentifier,@baselineAccess bit=0;
 SELECT TOP(1) @baselinePerson=person_id FROM #person_access WHERE active=1 AND customProfile=0;
 IF @baselinePerson IS NOT NULL SET @baselineAccess=dbo.AccessCan(@account_id,@baselinePerson,'profile.view',1);
 UPDATE #person_access SET employeeAccess=@baselineAccess WHERE active=1 AND customProfile=0;
 UPDATE #person_access SET employeeAccess=dbo.AccessCan(@account_id,person_id,'profile.view',1) WHERE active=1 AND customProfile=1;
 -- Only role assignments and individual exceptions can change the default
 -- review policy of a validated manager. Resolve the shared policy once.
 DECLARE @manager uniqueidentifier,@managerAccess bit=0;
 SELECT TOP(1) @manager=person_id FROM #person_access WHERE employeeAccess=1 AND hasDirectReports=1 AND customProfile=0;
 IF @manager IS NOT NULL SET @managerAccess=dbo.AccessCan(@account_id,@manager,'skill.verify',0);
 UPDATE #person_access SET managerAccess=@managerAccess WHERE employeeAccess=1 AND hasDirectReports=1 AND customProfile=0;
 UPDATE pa SET managerAccess=dbo.AccessCan(@account_id,pa.person_id,'skill.verify',0)
 FROM #person_access pa WHERE pa.employeeAccess=1 AND pa.hasDirectReports=1 AND pa.customProfile=1;
 UPDATE pa SET analyticsAccess=dbo.BusinessHasAccess(@account_id,pa.person_id)
 FROM #person_access pa WHERE pa.employeeAccess=1 AND EXISTS(
  SELECT 1 FROM dbo.BusinessResponsibility r WHERE r.account_id=@account_id AND r.person_id=pa.person_id);
 UPDATE pa SET issuerAnalyticsAccess=dbo.CapabilityLeadHasGrants(@account_id,pa.person_id)
 FROM #person_access pa WHERE EXISTS(
  SELECT 1 FROM dbo.BusinessApprovalAssignment g WHERE g.account_id=@account_id AND g.person_id=pa.person_id AND g.active=1 AND g.effect='ALLOW');
 UPDATE pa SET adminAccess=CONVERT(bit,CASE WHEN dbo.AccessCan(@account_id,pa.person_id,'permissions.manage',0)=1 AND dbo.AccessCan(@account_id,pa.person_id,'users.manage',0)=1 AND dbo.AccessCan(@account_id,pa.person_id,'audit.view',0)=1 THEN 1 ELSE 0 END)
 FROM #person_access pa WHERE pa.employeeAccess=1 AND (
  EXISTS(SELECT 1 FROM dbo.AccessPersonRole r WHERE r.account_id=@account_id AND r.person_id=pa.person_id)
  OR EXISTS(SELECT 1 FROM dbo.AccessPersonOverride r WHERE r.account_id=@account_id AND r.person_id=pa.person_id)
  OR EXISTS(SELECT 1 FROM dbo.BusinessResponsibility r WHERE r.account_id=@account_id AND r.person_id=pa.person_id AND r.bundle='SYSTEM_ADMIN'));
 SELECT (SELECT @revision AS revision,w.personal_baseline_enabled AS personalBaseline,
 JSON_QUERY(COALESCE(w.employee_permissions,dbo.DefaultEmployeePermissions())) AS employeePermissions,
 (SELECT COUNT(*) FROM dbo.AccessPerson WHERE account_id=@account_id AND active=1) AS baselineAffectedPeople,
 JSON_QUERY(COALESCE((SELECT f.template,f.learning_enabled AS learning,f.requests_enabled AS requests FROM dbo.AccessTemplateFeature f WHERE f.account_id=@account_id ORDER BY f.template FOR JSON PATH),N'[]')) AS templateFeatures,
 JSON_QUERY((SELECT id,name,department_id AS departmentId,active FROM dbo.BusinessProject WHERE account_id=@account_id FOR JSON PATH,INCLUDE_NULL_VALUES)) AS projects,
 JSON_QUERY((SELECT project_id AS projectId,person_id AS personId,active FROM dbo.BusinessProjectMember WHERE account_id=@account_id AND (@person_id IS NULL OR person_id=@person_id) FOR JSON PATH)) AS memberships,
 JSON_QUERY((SELECT r.id,r.person_id AS personId,r.bundle,r.scope_kind AS kind,r.scope_id AS scopeId,r.effect,r.active,r.valid_until AS validUntil,r.reason,JSON_QUERY(s.issuer_ids) AS issuerIds FROM dbo.BusinessResponsibility r LEFT JOIN dbo.BusinessResponsibilityIssuerScope s ON s.account_id=r.account_id AND s.responsibility_id=r.id WHERE r.account_id=@account_id AND (@person_id IS NULL OR r.person_id=@person_id) FOR JSON PATH,INCLUDE_NULL_VALUES)) AS responsibilities,
 JSON_QUERY((SELECT p.person_id AS id,p.display_name AS name,p.employee_code AS employeeCode,p.active,
 pa.employeeAccess AS employeeAccess,
 pa.hasDirectReports AS hasDirectReports,
 pa.managerAccess AS managerAccess,
 pa.analyticsAccess AS analyticsAccess,
 pa.issuerAnalyticsAccess AS issuerAnalyticsAccess,
 pa.adminAccess AS adminAccess
 FROM dbo.AccessPerson p JOIN #person_access pa ON pa.person_id=p.person_id WHERE p.account_id=@account_id ORDER BY p.employee_code FOR JSON PATH)) AS people,
 JSON_QUERY((SELECT id,name FROM dbo.CredentialProvider WHERE account_id=@account_id AND active=1 ORDER BY name,id FOR JSON PATH)) AS issuers,
 JSON_QUERY((SELECT node_id AS id,kind,display_name AS name,parent_id AS parentId,active,dbo.BusinessScopeValid(@account_id,kind,node_id) AS scopeValid FROM dbo.AccessOrgNode WHERE account_id=@account_id FOR JSON PATH,INCLUDE_NULL_VALUES)) AS nodes,
 JSON_QUERY((SELECT r.role_id AS roleId,r.permission_code AS permission,r.scope_kind AS scope,r.effect FROM dbo.AccountRolePermission r WHERE r.account_id=@account_id AND NOT EXISTS(SELECT 1 FROM dbo.AccessImplementedScope s WHERE s.permission_code=r.permission_code AND s.scope_kind=r.scope_kind) FOR JSON PATH)) AS historicalGrantsForReview
 FROM dbo.AccessWorkspace w WHERE account_id=@account_id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS json;
 COMMIT TRANSACTION;SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;SET TRANSACTION ISOLATION LEVEL READ COMMITTED;THROW;END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadActorAccessContext
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@include_notifications bit=0 AS
BEGIN
 SET NOCOUNT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace access denied.',1;
 SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
 BEGIN TRY BEGIN TRANSACTION;
 IF NOT EXISTS(SELECT 1 FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE') THROW 51004,'Workspace unavailable.',1;
 SELECT revision FROM dbo.AccessWorkspace WHERE account_id=@account_id;
 SELECT r.role_id AS id,r.display_name AS name FROM dbo.AccountRole r JOIN dbo.AccessPersonRole pr ON pr.account_id=r.account_id AND pr.role_id=r.role_id WHERE r.account_id=@account_id AND pr.person_id=@actor_id ORDER BY r.display_name;
 SELECT p.role_id AS roleId,p.permission_code AS permission,p.scope_kind AS scope,effect,p.valid_until AS validUntil FROM dbo.AccountRolePermission p JOIN dbo.AccessPersonRole pr ON pr.account_id=p.account_id AND pr.role_id=p.role_id WHERE p.account_id=@account_id AND pr.person_id=@actor_id ORDER BY p.role_id,p.permission_code,p.scope_kind;
 SELECT p.person_id AS id,p.display_name AS displayName,p.employee_code AS employeeCode,p.job_title AS jobTitle,p.grade,
 p.primary_capability_id AS primaryCapabilityId,c.display_name AS primaryCapabilityName,c.status AS primaryCapabilityStatus,p.active,p.entra_object_id AS entraObjectId,dbo.BusinessProjection(p.account_id,p.person_id) AS businessJson,
 dbo.AccessHasValidDirectReports(p.account_id,p.person_id) AS hasDirectReports,
 CONVERT(bit,CASE WHEN EXISTS(SELECT 1 FROM dbo.BusinessApprovalAssignment g WHERE g.account_id=p.account_id AND g.person_id=p.person_id AND g.active=1 AND g.effect='ALLOW') THEN dbo.CapabilityLeadHasGrants(p.account_id,p.person_id) ELSE 0 END) AS issuerApprovals
 FROM dbo.AccessPerson p LEFT JOIN dbo.SkillCatalogue c ON c.account_id=p.account_id AND c.skill_id=p.primary_capability_id WHERE p.account_id=@account_id AND p.person_id=@actor_id;
 SELECT person_id AS personId,role_id AS roleId FROM dbo.AccessPersonRole WHERE account_id=@account_id AND person_id=@actor_id ORDER BY role_id;
 SELECT person_id AS personId,permission_code AS permission,scope_kind AS scope,effect,valid_until AS validUntil,reason FROM dbo.AccessPersonOverride WHERE account_id=@account_id AND person_id=@actor_id ORDER BY permission_code,scope_kind;
 SELECT TOP(30) actor_id AS actorId,action,target_id AS targetId,occurred_at AS at,revision,before_json AS [before],after_json AS [after] FROM dbo.AccessAudit WHERE account_id=@account_id AND @include_notifications=1 AND target_id=@actor_id AND action='person.updated' ORDER BY revision DESC;
 COMMIT TRANSACTION;SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 END TRY BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 SET TRANSACTION ISOLATION LEVEL READ COMMITTED;THROW;
 END CATCH;
END;
GO
-- Only an explicit grant can confer organization-level administration. Restrict
-- last-administrator discovery to those candidates, then evaluate full canonical access.
CREATE OR ALTER FUNCTION dbo.AccessAdminCandidates(@account uniqueidentifier) RETURNS TABLE AS RETURN (
 SELECT r.person_id FROM dbo.AccessPersonRole r JOIN dbo.AccountRolePermission p
  ON p.account_id=r.account_id AND p.role_id=r.role_id
 WHERE r.account_id=@account AND p.permission_code='permissions.manage' AND p.scope_kind='ORGANIZATION' AND p.effect='ALLOW'
 UNION
 SELECT person_id FROM dbo.AccessPersonOverride WHERE account_id=@account AND permission_code='permissions.manage' AND scope_kind='ORGANIZATION' AND effect='ALLOW'
 UNION
 SELECT person_id FROM dbo.BusinessResponsibility WHERE account_id=@account AND bundle='SYSTEM_ADMIN' AND effect='ALLOW'
);
GO
DECLARE @definition nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.SaveAccessChange',N'P')),
 @previous nvarchar(max)=N'FROM dbo.AccessPerson WHERE account_id=@account_id AND dbo.AccessCan(@account_id,person_id,''permissions.manage'',0)=1',
 @replacement nvarchar(max)=N'FROM dbo.AccessAdminCandidates(@account_id) WHERE dbo.AccessCan(@account_id,person_id,''permissions.manage'',0)=1';
IF @definition IS NULL OR CHARINDEX(@previous,@definition)=0
 THROW 51000,'Expected SaveAccessChange last-administrator check unavailable.',1;
SET @definition=REPLACE(@definition,@previous,@replacement);
SET @definition=N'ALTER '+SUBSTRING(@definition,CHARINDEX(N'PROCEDURE',UPPER(@definition)),LEN(@definition));
EXEC sys.sp_executesql @definition;
GO
DECLARE @definition nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.SaveBusinessChange',N'P')),
 @previous nvarchar(max)=N'FROM dbo.AccessPerson WHERE account_id=@account_id AND dbo.AccessCan(@account_id,person_id,''permissions.manage'',0)=1',
 @replacement nvarchar(max)=N'FROM dbo.AccessAdminCandidates(@account_id) WHERE dbo.AccessCan(@account_id,person_id,''permissions.manage'',0)=1';
IF @definition IS NULL OR CHARINDEX(@previous,@definition)=0
 THROW 51000,'Expected SaveBusinessChange last-administrator check unavailable.',1;
SET @definition=REPLACE(@definition,@previous,@replacement);
SET @definition=N'ALTER '+SUBSTRING(@definition,CHARINDEX(N'PROCEDURE',UPPER(@definition)),LEN(@definition));
EXEC sys.sp_executesql @definition;
GO
