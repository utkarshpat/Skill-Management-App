-- Read-only transactions share the workspace lock while still preventing concurrent access changes.
GO
CREATE OR ALTER PROCEDURE dbo.ReadOrganization @account_id uniqueidentifier AS
BEGIN
 SET NOCOUNT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace access denied.',1;
 SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
 BEGIN TRY
 BEGIN TRANSACTION;
 SELECT w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE';
 IF @@ROWCOUNT=0 THROW 51004,'Workspace unavailable.',1;
 SELECT node_id AS id,kind,display_name AS name,parent_id AS parentId,active FROM dbo.AccessOrgNode WHERE account_id=@account_id ORDER BY display_name,node_id;
 SELECT person_id AS personId,team_id AS teamId,department_id AS departmentId,manager_id AS managerId FROM dbo.AccessOrgAssignment WHERE account_id=@account_id ORDER BY person_id;
 SELECT person_id AS id,display_name AS displayName,employee_code AS employeeCode,active FROM dbo.AccessPerson WHERE account_id=@account_id ORDER BY display_name,person_id;
 SELECT pr.person_id AS personId,r.display_name AS roleName FROM dbo.AccessPersonRole pr JOIN dbo.AccountRole r ON r.account_id=pr.account_id AND r.role_id=pr.role_id WHERE pr.account_id=@account_id ORDER BY pr.person_id,r.display_name,r.role_id;
 COMMIT TRANSACTION;
 SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 END TRY BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 THROW;
 END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadSkillCatalogue
 @account_id uniqueidentifier,@actor_id uniqueidentifier,
 @query nvarchar(100)=N'',@status varchar(20)='',@page int=1,@skill_type varchar(12)=''
AS
BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace access denied.',1;
 IF @skill_type IS NULL OR @skill_type NOT IN('','TECHNICAL','FUNCTIONAL') THROW 51000,'Invalid skill type.',1;
 IF @page IS NULL OR @page<1 OR @page>100000 OR @status IS NULL OR @status NOT IN ('','DRAFT','PUBLISHED','ARCHIVED') THROW 51000,'Invalid catalogue filter.',1;
 BEGIN TRY
 BEGIN TRANSACTION;
 DECLARE @revision int,@manage bit,@total int;
 SELECT @revision=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE';
 IF @revision IS NULL THROW 51004,'Workspace unavailable.',1;
 SET @manage=dbo.AccessCan(@account_id,@actor_id,'skill.catalogue.manage',0);
 IF @manage<>1 AND dbo.AccessCan(@account_id,@actor_id,'skill.view',0)<>1 THROW 51003,'Skill catalogue permission is not assigned.',1;
 -- A viewer can only see published definitions, including in search/counts.
 DECLARE @visible TABLE(id uniqueidentifier PRIMARY KEY);
 INSERT @visible SELECT skill_id FROM dbo.SkillCatalogue WHERE account_id=@account_id
 AND (@skill_type='' OR skill_type=@skill_type) AND (@manage=1 OR status='PUBLISHED') AND (@status='' OR status=@status)
 AND (ISNULL(@query,N'')=N'' OR CHARINDEX(@query,display_name)>0 OR CHARINDEX(@query,category)>0 OR CHARINDEX(@query,vendor)>0);
 SELECT @total=COUNT(*) FROM @visible;
 DECLARE @paged TABLE(id uniqueidentifier PRIMARY KEY);
 INSERT @paged SELECT s.skill_id FROM dbo.SkillCatalogue s JOIN @visible v ON v.id=s.skill_id WHERE s.account_id=@account_id ORDER BY s.display_name,s.skill_id OFFSET ((@page-1)*25) ROWS FETCH NEXT 25 ROWS ONLY;
 SELECT @revision AS revision,@manage AS canManage,@total AS total;
 SELECT s.skill_id AS id,s.display_name AS name,s.category,s.skill_type AS skillType,s.vendor,s.description,s.status,s.business_code AS businessCode,s.definition_revision AS definitionRevision FROM dbo.SkillCatalogue s JOIN @paged p ON p.id=s.skill_id WHERE s.account_id=@account_id ORDER BY s.display_name,s.skill_id;
 SELECT l.skill_id AS skillId,l.rank,l.display_name AS name,l.description FROM dbo.SkillProficiencyLevel l JOIN @paged p ON p.id=l.skill_id WHERE l.account_id=@account_id ORDER BY l.skill_id,l.rank;
 SELECT m.skill_id AS skillId,d.id,d.name,p.name AS provider,CONVERT(bit,CASE WHEN d.active=1 AND p.active=1 THEN 1 ELSE 0 END) AS active
 FROM dbo.CredentialSkillMapping m JOIN @paged v ON v.id=m.skill_id JOIN dbo.CredentialDefinition d ON d.account_id=m.account_id AND d.id=m.credential_id JOIN dbo.CredentialProvider p ON p.account_id=d.account_id AND p.id=d.provider_id
 WHERE m.account_id=@account_id AND (@manage=1 OR d.active=1 AND p.active=1) ORDER BY d.name,d.id;
 COMMIT TRANSACTION;
 END TRY BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 THROW;
 END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadOwnSkillClaims
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@page int=1
AS
BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 IF @page IS NULL OR @page<1 OR @page>100000 THROW 51000,'Invalid page.',1;
 BEGIN TRY
 BEGIN TRANSACTION;
 DECLARE @workspace_revision int;
 SELECT @workspace_revision=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE';
 IF @workspace_revision IS NULL THROW 51004,'Workspace unavailable.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 OR dbo.AccessCan(@account_id,@actor_id,'skill.view',1)<>1 THROW 51003,'Own skill access denied.',1;
 SELECT COUNT(*) AS total,CONVERT(bit,CASE WHEN dbo.AccessCan(@account_id,@actor_id,'skill.claim',1)=1 AND dbo.AccessCan(@account_id,@actor_id,'skill.view',0)=1 THEN 1 ELSE 0 END) AS canClaim FROM dbo.SkillClaimDraft WHERE account_id=@account_id AND person_id=@actor_id;
 SELECT claim_id AS id,revision,(SELECT TOP(1) i.submission_id FROM dbo.CapabilitySubmissionItem i JOIN dbo.CapabilitySubmission b ON b.account_id=i.account_id AND b.id=i.submission_id WHERE i.account_id=@account_id AND i.kind='SKILL' AND i.record_id=c.claim_id AND i.needs_review=1 AND b.status IN('DRAFT','SUBMITTED') ORDER BY b.updated_at DESC,b.id) AS activeSubmissionId,(SELECT COUNT(*) FROM dbo.SkillCertificationLink l WHERE l.account_id=@account_id AND l.claim_id=c.claim_id) AS linkedCertifications,skill_id AS skillId,skill_name AS skillName,category,definition_revision AS definitionRevision,claimed_rank AS rank,level_name AS levelName,level_description AS levelDescription,experience_months AS experienceMonths,CONVERT(char(10),last_used_on,23) AS lastUsedOn,description,status,updated_at AS updatedAt,projects,evidence,feedback,reviewer_id AS reviewerId
 FROM dbo.SkillClaimDraft c WHERE c.account_id=@account_id AND c.person_id=@actor_id ORDER BY c.updated_at DESC,c.claim_id OFFSET ((@page-1)*25) ROWS FETCH NEXT 25 ROWS ONLY;
 COMMIT TRANSACTION;
 END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;THROW;END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadClaimSkills
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@query nvarchar(100)=N'',@page int=1,@category nvarchar(80)=N'',@page_size int=25,@skill_type varchar(12)=''
AS
BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 IF @skill_type IS NULL OR @skill_type NOT IN('','TECHNICAL','FUNCTIONAL') THROW 51000,'Invalid skill type.',1;
 IF @page_size IS NULL OR @page_size<1 OR @page_size>25 OR @page IS NULL OR @page<1 OR @page>100000 THROW 51000,'Invalid page.',1;
 BEGIN TRY
 BEGIN TRANSACTION;
 DECLARE @workspace_revision int;
 SELECT @workspace_revision=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE';
 IF @workspace_revision IS NULL THROW 51004,'Workspace unavailable.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 OR dbo.AccessCan(@account_id,@actor_id,'skill.claim',1)<>1 OR dbo.AccessCan(@account_id,@actor_id,'skill.view',0)<>1 THROW 51003,'Own skill claim access denied.',1;
 DECLARE @visible TABLE(id uniqueidentifier PRIMARY KEY);
 INSERT @visible SELECT skill_id FROM dbo.SkillCatalogue WHERE account_id=@account_id AND status='PUBLISHED' AND (@skill_type='' OR skill_type=@skill_type) AND EXISTS(SELECT 1 FROM dbo.SkillDefinitionVersion v WHERE v.account_id=SkillCatalogue.account_id AND v.skill_id=SkillCatalogue.skill_id AND v.definition_revision=SkillCatalogue.definition_revision AND v.framework_id='00000000-0000-4000-8000-000000000003') AND (ISNULL(@category,N'')=N'' OR category=@category) AND (ISNULL(@query,N'')=N'' OR CHARINDEX(@query,display_name)>0 OR CHARINDEX(@query,category)>0 OR CHARINDEX(@query,vendor)>0);
 SELECT COUNT(*) AS total FROM @visible;
 DECLARE @paged TABLE(id uniqueidentifier PRIMARY KEY);
 INSERT @paged SELECT s.skill_id FROM dbo.SkillCatalogue s JOIN @visible v ON v.id=s.skill_id WHERE s.account_id=@account_id ORDER BY s.display_name,s.skill_id OFFSET ((@page-1)*@page_size) ROWS FETCH NEXT @page_size ROWS ONLY;
 SELECT s.skill_id AS id,s.display_name AS name,s.category,s.skill_type AS skillType,s.vendor,s.description,s.business_code AS businessCode,s.definition_revision AS definitionRevision FROM dbo.SkillCatalogue s JOIN @paged p ON p.id=s.skill_id WHERE s.account_id=@account_id ORDER BY s.display_name,s.skill_id;
 SELECT l.skill_id AS skillId,l.rank,l.display_name AS name,l.description FROM dbo.SkillProficiencyLevel l JOIN @paged p ON p.id=l.skill_id WHERE l.account_id=@account_id ORDER BY l.skill_id,l.rank;
 SELECT TOP(100) category AS name,COUNT(*) AS count FROM dbo.SkillCatalogue WHERE account_id=@account_id AND status='PUBLISHED' AND (@skill_type='' OR skill_type=@skill_type) AND EXISTS(SELECT 1 FROM dbo.SkillDefinitionVersion v WHERE v.account_id=SkillCatalogue.account_id AND v.skill_id=SkillCatalogue.skill_id AND v.definition_revision=SkillCatalogue.definition_revision AND v.framework_id='00000000-0000-4000-8000-000000000003') GROUP BY category ORDER BY category;
 COMMIT TRANSACTION;
 END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;THROW;END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadAssignedSkillReviews
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@page int=1
AS
BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 IF @page IS NULL OR @page<1 OR @page>100000 THROW 51000,'Invalid page.',1;
 BEGIN TRY BEGIN TRANSACTION;
 DECLARE @workspace int;
 SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE';
 IF @workspace IS NULL THROW 51004,'Workspace unavailable.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'skill.verify',0)<>1 OR dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 THROW 51003,'Review access denied.',1;
 SELECT c.claim_id INTO #visible FROM dbo.SkillClaimDraft c JOIN dbo.AccessOrgAssignment o ON o.account_id=c.account_id AND o.person_id=c.person_id JOIN dbo.AccessPerson p ON p.account_id=c.account_id AND p.person_id=c.person_id AND p.active=1
 WHERE c.account_id=@account_id AND c.reviewer_id=@actor_id AND o.manager_id=@actor_id AND c.person_id<>@actor_id AND c.status='SUBMITTED';
 SELECT COUNT(*) AS total,CONVERT(bit,0) AS canClaim FROM #visible;
 SELECT c.claim_id AS id,c.revision,c.skill_id AS skillId,c.skill_name AS skillName,c.category,c.definition_revision AS definitionRevision,c.claimed_rank AS rank,c.level_name AS levelName,c.level_description AS levelDescription,c.experience_months AS experienceMonths,c.description,c.status,c.updated_at AS updatedAt,c.projects,c.evidence,c.feedback,c.reviewer_id AS reviewerId,p.display_name AS personName
 FROM dbo.SkillClaimDraft c JOIN #visible v ON v.claim_id=c.claim_id JOIN dbo.AccessPerson p ON p.account_id=c.account_id AND p.person_id=c.person_id WHERE c.account_id=@account_id ORDER BY c.submitted_at,c.claim_id OFFSET ((@page-1)*25) ROWS FETCH NEXT 25 ROWS ONLY;
 COMMIT TRANSACTION;
 END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;THROW;END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadOwnLearningPlans @account_id uniqueidentifier,@actor_id uniqueidentifier
AS BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 BEGIN TRY BEGIN TRANSACTION;
 DECLARE @revision int;
 SELECT @revision=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE';
 IF @revision IS NULL THROW 51004,'Workspace unavailable.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'learning.view',1)<>1 THROW 51003,'Learning denied.',1;
 IF dbo.TemplateFeatureAllowed(@account_id,@actor_id,'learning')=0 THROW 51003,'Learning module unavailable.',1;
 SELECT CONVERT(bit,dbo.AccessCan(@account_id,@actor_id,'learning.manage',1)) AS canManage;
 SELECT plan_id AS id,revision,status,payload FROM dbo.LearningPlan WHERE account_id=@account_id AND person_id=@actor_id ORDER BY updated_at DESC,plan_id;
 COMMIT;END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK;THROW;END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadWorkflowList
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@page int=1,@inbox bit=0,
 @query nvarchar(80)=N'',@kind varchar(8)='',@status varchar(20)='',@priority varchar(6)='',@category varchar(24)=''
AS BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 IF @page IS NULL OR @page NOT BETWEEN 1 AND 99999 OR @inbox IS NULL OR @kind IS NULL OR @kind NOT IN ('','REQUEST','INCIDENT') OR @status IS NULL OR @status NOT IN ('','SUBMITTED','IN_PROGRESS','RESOLVED','CANCELLED') OR @priority IS NULL OR @priority NOT IN ('','NORMAL','HIGH') OR @category IS NULL OR @category NOT IN ('','LEARNING','SKILL','ASSESSMENT','PROJECT','PROFILE_ACCESS','PLATFORM','OTHER') THROW 51000,'Invalid filters.',1;
 BEGIN TRY BEGIN TRANSACTION;
 DECLARE @workspace int,@request bit,@incident bit;
 SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE';
 SET @request=dbo.AccessCan(@account_id,@actor_id,'request.view',1);SET @incident=dbo.AccessCan(@account_id,@actor_id,'incident.view',1);
 IF @workspace IS NULL OR (@request<>1 AND @incident<>1) THROW 51003,'View denied.',1;
 DECLARE @visible TABLE(id uniqueidentifier PRIMARY KEY,mine bit,assigned bit,kind varchar(8),status varchar(20),priority varchar(6));
 INSERT @visible SELECT record_id,CASE WHEN requester_id=@actor_id THEN 1 ELSE 0 END,CASE WHEN recipient_id=@actor_id THEN 1 ELSE 0 END,kind,status,priority FROM dbo.WorkflowRecord
 WHERE account_id=@account_id AND (requester_id=@actor_id OR recipient_id=@actor_id) AND ((kind='REQUEST' AND @request=1) OR (kind='INCIDENT' AND @incident=1));
 DECLARE @pattern nvarchar(250)=N'%'+REPLACE(REPLACE(REPLACE(ISNULL(@query,N''),'[','[[]'),'%','[%]'),'_','[_]')+N'%';
 DECLARE @filtered TABLE(id uniqueidentifier PRIMARY KEY);
 INSERT @filtered SELECT r.record_id FROM dbo.WorkflowRecord r JOIN @visible v ON v.id=r.record_id
 WHERE r.account_id=@account_id AND CASE WHEN @inbox=1 THEN v.assigned ELSE v.mine END=1
 AND (@kind='' OR r.kind=@kind) AND (@status='' OR r.status=@status) AND (@priority='' OR r.priority=@priority) AND (@category='' OR r.category=@category)
 AND (ISNULL(@query,N'')=N'' OR r.title LIKE @pattern OR r.description LIKE @pattern OR CONCAT(CASE r.kind WHEN 'REQUEST' THEN 'REQ' ELSE 'INC' END,'-',r.record_number) LIKE @pattern);
 DECLARE @total int=(SELECT COUNT(*) FROM @filtered),@pages int;
 SET @pages=CASE WHEN @total=0 THEN 1 ELSE (@total+9)/10 END;IF @page>@pages SET @page=@pages;
 SELECT @total AS total,@page AS page;
 SELECT r.record_id AS id,CONCAT(CASE r.kind WHEN 'REQUEST' THEN 'REQ' ELSE 'INC' END,'-',r.record_number) AS reference,r.category,r.kind,r.title,r.description,r.priority,r.status,r.revision,r.requester_id AS requesterId,o.display_name AS requesterName,r.recipient_id AS recipientId,p.display_name AS recipientName,r.created_at AS createdAt,r.updated_at AS updatedAt,
 CAST(0 AS bit) AS canComment,CAST(0 AS bit) AS canCancel
 FROM @filtered f JOIN dbo.WorkflowRecord r ON r.account_id=@account_id AND r.record_id=f.id JOIN dbo.AccessPerson o ON o.account_id=r.account_id AND o.person_id=r.requester_id JOIN dbo.AccessPerson p ON p.account_id=r.account_id AND p.person_id=r.recipient_id
 ORDER BY r.updated_at DESC,r.record_id OFFSET (@page-1)*10 ROWS FETCH NEXT 10 ROWS ONLY;
 SELECT COUNT(*) AS total,COUNT(CASE WHEN status='SUBMITTED' THEN 1 END) AS submitted,COUNT(CASE WHEN status='CANCELLED' THEN 1 END) AS cancelled,COUNT(CASE WHEN status='IN_PROGRESS' THEN 1 END) AS inProgress,COUNT(CASE WHEN status='RESOLVED' THEN 1 END) AS resolved,COUNT(CASE WHEN kind='INCIDENT' THEN 1 END) AS incidents,COUNT(CASE WHEN priority='HIGH' THEN 1 END) AS highPriority,
 (SELECT COUNT(*) FROM @visible WHERE mine=1) AS myTotal,(SELECT COUNT(*) FROM @visible WHERE assigned=1) AS assignedTotal
 FROM @visible WHERE CASE WHEN @inbox=1 THEN assigned ELSE mine END=1;
 COMMIT;END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK;THROW;END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadOwnSkillSummary
 @account_id uniqueidentifier,@actor_id uniqueidentifier
AS BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 BEGIN TRY BEGIN TRANSACTION;
 DECLARE @revision int;
 SELECT @revision=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id AND a.status='ACTIVE' WHERE w.account_id=@account_id;
 IF @revision IS NULL THROW 51004,'Workspace unavailable.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 OR dbo.AccessCan(@account_id,@actor_id,'skill.view',1)<>1 THROW 51003,'Own skill access denied.',1;
 SELECT COUNT(*) AS total,COUNT(CASE WHEN status='APPROVED' THEN 1 END) AS verified,
 COUNT(CASE WHEN status='SUBMITTED' THEN 1 END) AS pending,
 COUNT(CASE WHEN status='DRAFT' THEN 1 END) AS draft,
 COUNT(CASE WHEN status='CHANGES_REQUESTED' THEN 1 END) AS changesRequested,
 COUNT(CASE WHEN status='REJECTED' THEN 1 END) AS rejected
 FROM dbo.SkillClaimDraft WHERE account_id=@account_id AND person_id=@actor_id;
 SELECT TOP(6) c.claim_id AS id,c.skill_name AS skillName,c.category,c.claimed_rank AS rank,c.level_name AS levelName,
 (SELECT MAX(v.rank) FROM dbo.SkillVersionCriterion v WHERE v.account_id=c.account_id AND v.skill_id=c.skill_id AND v.definition_revision=c.definition_revision) AS maxRank
 FROM dbo.SkillClaimDraft c
 WHERE c.account_id=@account_id AND c.person_id=@actor_id AND c.status='APPROVED'
 ORDER BY c.claimed_rank DESC,c.skill_name,c.claim_id;
 COMMIT;END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK;THROW;END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadDirectReportCapability
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@query nvarchar(100)=N'',@page int=1,@person_id uniqueidentifier=NULL
AS BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 IF @page IS NULL OR @page<1 OR @page>100000 OR @query IS NULL THROW 51000,'Invalid team query.',1;
 BEGIN TRY BEGIN TRANSACTION;
 DECLARE @revision int;
 SELECT @revision=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id AND a.status='ACTIVE' WHERE w.account_id=@account_id;
 IF @revision IS NULL THROW 51004,'Workspace unavailable.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 OR dbo.AccessCan(@account_id,@actor_id,'skill.verify',0)<>1 OR dbo.AccessCan(@account_id,@actor_id,'skill.view',0)<>1 THROW 51003,'Team capability denied.',1;
 SELECT p.person_id,p.display_name,p.employee_code INTO #scope FROM dbo.AccessPerson p
 JOIN dbo.AccessOrgAssignment o ON o.account_id=p.account_id AND o.person_id=p.person_id
 WHERE p.account_id=@account_id AND p.active=1 AND o.manager_id=@actor_id AND p.person_id<>@actor_id AND dbo.AccessReportingValid(@account_id,p.person_id)=1;
 IF @person_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM #scope WHERE person_id=@person_id) THROW 51004,'Team member unavailable.',1;
 SELECT * INTO #filtered FROM #scope WHERE (@person_id IS NULL OR person_id=@person_id) AND (@query=N'' OR CHARINDEX(@query,display_name)>0 OR CHARINDEX(@query,employee_code)>0);
 SELECT COUNT(*) AS total FROM #filtered;
 SELECT * INTO #paged FROM #filtered ORDER BY display_name,person_id OFFSET ((@page-1)*12) ROWS FETCH NEXT 12 ROWS ONLY;
 SELECT p.person_id AS id,p.display_name AS name,p.employee_code AS employeeCode,
 COUNT(CASE WHEN c.status='APPROVED' THEN 1 END) AS reviewed,
 COUNT(CASE WHEN c.status='SUBMITTED' AND c.reviewer_id=@actor_id THEN 1 END) AS pending
 FROM #paged p LEFT JOIN dbo.SkillClaimDraft c ON c.account_id=@account_id AND c.person_id=p.person_id
 GROUP BY p.person_id,p.display_name,p.employee_code ORDER BY p.display_name,p.person_id;
 SELECT c.person_id AS personId,c.skill_name AS skillName,c.category,c.claimed_rank AS rank,c.level_name AS levelName,c.status
 FROM dbo.SkillClaimDraft c JOIN #paged p ON p.person_id=c.person_id WHERE c.account_id=@account_id AND @person_id IS NOT NULL
 AND (c.status='APPROVED' OR (c.status='SUBMITTED' AND c.reviewer_id=@actor_id)) ORDER BY p.display_name,c.skill_name,c.claim_id;

 -- Analytics use the same server-resolved, filtered direct-report scope, never private draft details.
 SELECT (SELECT COUNT(*) FROM #filtered) AS members,
 COUNT(CASE WHEN c.status='APPROVED' THEN 1 END) AS reviewed,
 COUNT(CASE WHEN c.status='SUBMITTED' AND c.reviewer_id=@actor_id THEN 1 END) AS pending
 FROM dbo.SkillClaimDraft c JOIN #filtered p ON p.person_id=c.person_id WHERE c.account_id=@account_id;
 ;WITH coverage AS (
 SELECT DISTINCT c.skill_name,c.person_id,t.rank
 FROM dbo.SkillClaimDraft c JOIN #filtered p ON p.person_id=c.person_id
 CROSS JOIN (VALUES(1),(2),(3),(4)) t(rank)
 WHERE c.account_id=@account_id AND c.status='APPROVED' AND EXISTS(SELECT 1 FROM dbo.SkillDefinitionVersion v WHERE v.account_id=c.account_id AND v.skill_id=c.skill_id AND v.definition_revision=c.definition_revision AND v.framework_id='00000000-0000-4000-8000-000000000003') AND c.claimed_rank>=t.rank
 ) SELECT skill_name AS skillName,rank,COUNT(*) AS people,
 STRING_AGG(CONVERT(nvarchar(max),person_id),',') AS memberIds
 FROM coverage GROUP BY skill_name,rank ORDER BY rank,people DESC,skill_name;
 SELECT c.claimed_rank AS rank,COUNT(*) AS count,
 STRING_AGG(CONVERT(nvarchar(max),c.person_id),',') AS memberIds
 FROM dbo.SkillClaimDraft c JOIN #filtered p ON p.person_id=c.person_id
 WHERE c.account_id=@account_id AND c.status='APPROVED' AND EXISTS(SELECT 1 FROM dbo.SkillDefinitionVersion v WHERE v.account_id=c.account_id AND v.skill_id=c.skill_id AND v.definition_revision=c.definition_revision AND v.framework_id='00000000-0000-4000-8000-000000000003') GROUP BY c.claimed_rank ORDER BY c.claimed_rank;
 SELECT c.category,COUNT(*) AS count
 FROM dbo.SkillClaimDraft c JOIN #filtered p ON p.person_id=c.person_id
 WHERE c.account_id=@account_id AND c.status='APPROVED' GROUP BY c.category ORDER BY count DESC,c.category;
 -- Keep the existing certification analytics visibility: current reports and exact assigned reviewer.
 SELECT c.id,c.certification_name AS name,c.provider AS issuer,c.status,
  CONVERT(char(10),c.issue_date,23) AS issueDate,CONVERT(char(10),c.expiry_date,23) AS expiryDate
 FROM dbo.CurrentCertificationRecord c JOIN #paged p ON p.person_id=c.person_id
 WHERE @person_id IS NOT NULL AND c.account_id=@account_id AND c.reviewer_id=@actor_id
  AND dbo.AccessCan(@account_id,@actor_id,'skill.view',1)=1
  AND (c.status='APPROVED' OR (c.status='SUBMITTED' AND dbo.CertificationCanReview(@account_id,@actor_id,c.id)=1))
 ORDER BY c.certification_name,c.issue_date DESC,c.id;
 COMMIT;END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK;THROW;END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadSkillReviewWorkbench
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@page int=1,@query nvarchar(100)=N'',@category nvarchar(80)=N'',
 @status varchar(20)='SUBMITTED',@person_id uniqueidentifier=NULL,@claim_id uniqueidentifier=NULL,@history_page int=1
AS BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 IF @page IS NULL OR @page<1 OR @page>100000 OR @history_page IS NULL OR @history_page<1 OR @history_page>100000 OR @query IS NULL OR @category IS NULL OR @status IS NULL OR @status NOT IN ('SUBMITTED','APPROVED','CHANGES_REQUESTED','REJECTED','ALL') THROW 51000,'Invalid review filter.',1;
 BEGIN TRY BEGIN TRANSACTION;
 DECLARE @workspace int;
 SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id AND a.status='ACTIVE' WHERE w.account_id=@account_id;
 IF @workspace IS NULL THROW 51004,'Workspace unavailable.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 OR dbo.AccessCan(@account_id,@actor_id,'skill.verify',0)<>1 THROW 51003,'Review access denied.',1;
 SELECT c.claim_id,p.display_name,p.employee_code INTO #allowed FROM dbo.SkillClaimDraft c
 JOIN dbo.AccessPerson p ON p.account_id=c.account_id AND p.person_id=c.person_id AND p.active=1
 JOIN dbo.AccessOrgAssignment o ON o.account_id=c.account_id AND o.person_id=c.person_id
 WHERE c.account_id=@account_id AND c.reviewer_id=@actor_id AND o.manager_id=@actor_id AND c.person_id<>@actor_id AND c.status<>'DRAFT' AND NOT EXISTS(SELECT 1 FROM dbo.CapabilitySubmissionItem i JOIN dbo.CapabilitySubmission b ON b.account_id=i.account_id AND b.id=i.submission_id WHERE i.account_id=c.account_id AND i.kind='SKILL' AND i.record_id=c.claim_id AND i.needs_review=1 AND b.status='SUBMITTED') AND dbo.AccessCanReviewClaim(@account_id,@actor_id,c.claim_id,0)=1;
 IF @claim_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM #allowed WHERE claim_id=@claim_id) THROW 51004,'Assigned review unavailable.',1;
 IF @person_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dbo.AccessOrgAssignment o JOIN dbo.AccessPerson p ON p.account_id=o.account_id AND p.person_id=o.person_id AND p.active=1 WHERE o.account_id=@account_id AND o.manager_id=@actor_id AND o.person_id=@person_id AND o.person_id<>@actor_id AND dbo.AccessReportingValid(@account_id,o.person_id)=1) THROW 51004,'Team member unavailable.',1;
 SELECT c.claim_id INTO #matching FROM dbo.SkillClaimDraft c JOIN #allowed a ON a.claim_id=c.claim_id
 WHERE c.account_id=@account_id AND (@claim_id IS NULL OR c.claim_id=@claim_id) AND (@person_id IS NULL OR c.person_id=@person_id)
 AND (@category=N'' OR c.category=@category) AND (@query=N'' OR CHARINDEX(@query,a.display_name)>0 OR CHARINDEX(@query,a.employee_code)>0 OR CHARINDEX(@query,c.skill_name)>0);
 SELECT c.claim_id INTO #filtered FROM dbo.SkillClaimDraft c JOIN #matching m ON m.claim_id=c.claim_id WHERE c.account_id=@account_id AND (@status='ALL' OR c.status=@status);
 SELECT COUNT(*) AS total,CONVERT(bit,0) AS canClaim FROM #filtered;
 SELECT c.claim_id INTO #paged FROM dbo.SkillClaimDraft c JOIN #filtered f ON f.claim_id=c.claim_id WHERE c.account_id=@account_id ORDER BY c.updated_at DESC,c.claim_id OFFSET ((@page-1)*25) ROWS FETCH NEXT 25 ROWS ONLY;
 SELECT c.claim_id AS id,c.revision,c.skill_id AS skillId,c.skill_name AS skillName,c.category,
 CASE WHEN c.status='SUBMITTED' THEN c.definition_revision ELSE TRY_CONVERT(int,JSON_VALUE(s.after_json,'$.definition_revision')) END AS definitionRevision,
 CASE WHEN c.status='SUBMITTED' THEN c.claimed_rank ELSE TRY_CONVERT(int,JSON_VALUE(s.after_json,'$.claimed_rank')) END AS rank,
 CASE WHEN c.status='SUBMITTED' THEN c.level_name ELSE ISNULL(JSON_VALUE(s.after_json,'$.level_name'),N'Unavailable') END AS levelName,
 CASE WHEN c.status='SUBMITTED' THEN c.level_description ELSE ISNULL(JSON_VALUE(s.after_json,'$.level_description'),N'') END AS levelDescription,
 CASE WHEN c.status='SUBMITTED' THEN c.experience_months ELSE TRY_CONVERT(int,JSON_VALUE(s.after_json,'$.experience_months')) END AS experienceMonths,
 CONVERT(char(10),CASE WHEN c.status='SUBMITTED' THEN c.last_used_on ELSE TRY_CONVERT(date,JSON_VALUE(s.after_json,'$.last_used_on'),23) END,23) AS lastUsedOn,
 CASE WHEN c.status='SUBMITTED' THEN c.description ELSE ISNULL(JSON_VALUE(s.after_json,'$.description'),N'') END AS description,
 c.status,c.updated_at AS updatedAt,
 CASE WHEN c.status='SUBMITTED' THEN c.projects ELSE ISNULL(JSON_VALUE(s.after_json,'$.projects'),N'') END AS projects,
 CASE WHEN c.status='SUBMITTED' THEN c.evidence ELSE ISNULL(JSON_VALUE(s.after_json,'$.evidence'),N'') END AS evidence,
 c.feedback,c.person_id AS personId,c.reviewer_id AS reviewerId,a.display_name AS personName
 FROM dbo.SkillClaimDraft c JOIN #paged t ON t.claim_id=c.claim_id JOIN #allowed a ON a.claim_id=c.claim_id
 OUTER APPLY(SELECT TOP(1) u.after_json FROM dbo.AccessAudit u WHERE u.account_id=c.account_id AND u.target_id=c.claim_id AND u.action='claim.submitted' ORDER BY u.revision DESC) s
 WHERE c.account_id=@account_id ORDER BY c.updated_at DESC,c.claim_id;
 SELECT DISTINCT c.category FROM dbo.SkillClaimDraft c JOIN #allowed a ON a.claim_id=c.claim_id WHERE c.account_id=@account_id ORDER BY c.category;
 SELECT COUNT(CASE WHEN c.status='SUBMITTED' THEN 1 END) AS pending,COUNT(CASE WHEN c.status='APPROVED' THEN 1 END) AS approved,
 COUNT(CASE WHEN c.status='CHANGES_REQUESTED' THEN 1 END) AS changes,COUNT(CASE WHEN c.status='REJECTED' THEN 1 END) AS rejected FROM dbo.SkillClaimDraft c JOIN #matching m ON m.claim_id=c.claim_id WHERE c.account_id=@account_id;
 SELECT u.revision,u.action,u.occurred_at AS at,p.display_name AS actorName,ISNULL(JSON_VALUE(u.after_json,'$.feedback'),N'') AS feedback
 FROM dbo.AccessAudit u JOIN dbo.AccessPerson p ON p.account_id=u.account_id AND p.person_id=u.actor_id
 WHERE u.account_id=@account_id AND u.target_id=@claim_id AND u.action IN ('claim.submitted','claim.approved','claim.changes_requested','claim.rejected')
 ORDER BY u.revision DESC OFFSET ((@history_page-1)*20) ROWS FETCH NEXT 20 ROWS ONLY;
 SELECT COUNT(*) AS total FROM dbo.AccessAudit WHERE account_id=@account_id AND target_id=@claim_id AND action IN ('claim.submitted','claim.approved','claim.changes_requested','claim.rejected');
 COMMIT;END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK;THROW;END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadOwnOrganization @account_id uniqueidentifier,@actor_id uniqueidentifier AS
BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 BEGIN TRY BEGIN TRANSACTION;
 DECLARE @workspace nvarchar(200),@revision int;
 SELECT @workspace=a.display_name,@revision=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK)
 JOIN dbo.Account a ON a.account_id=w.account_id AND a.status='ACTIVE' WHERE w.account_id=@account_id;
 IF @revision IS NULL THROW 51004,'Workspace unavailable.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 THROW 51003,'Own profile access denied.',1;
 DECLARE @team uniqueidentifier,@department uniqueidentifier,@manager uniqueidentifier,
 @team_name nvarchar(100),@department_name nvarchar(100),@portfolio_name nvarchar(100),@unit_name nvarchar(100),@manager_name nvarchar(100),
 @placement varchar(20)='NOT_ASSIGNED',@reporting varchar(20)='NOT_ASSIGNED';
 SELECT @team=team_id,@department=department_id,@manager=manager_id FROM dbo.AccessOrgAssignment WHERE account_id=@account_id AND person_id=@actor_id;
 IF @team IS NOT NULL OR @department IS NOT NULL
 BEGIN
  SET @placement='NEEDS_ATTENTION';
  IF @team IS NOT NULL AND @department IS NULL
   SELECT @team_name=t.display_name,@department_name=path.department_name,@portfolio_name=path.portfolio_name,@unit_name=path.unit_name
   FROM dbo.AccessOrgNode t JOIN dbo.OrganizationClientPath(@account_id) path ON path.department_id=t.parent_id
   WHERE t.account_id=@account_id AND t.node_id=@team AND t.kind='TEAM' AND t.active=1;
  ELSE IF @team IS NULL AND @department IS NOT NULL
   SELECT @department_name=department_name,@portfolio_name=portfolio_name,@unit_name=unit_name
   FROM dbo.OrganizationClientPath(@account_id) WHERE department_id=@department;
  IF @department_name IS NOT NULL SET @placement='ASSIGNED';
 END;
 IF @manager IS NOT NULL
 BEGIN
  SET @reporting='NEEDS_ATTENTION';
  IF dbo.AccessReportingValid(@account_id,@actor_id)=1
   SELECT @manager_name=display_name FROM dbo.AccessPerson WHERE account_id=@account_id AND person_id=@manager AND active=1 AND person_id<>@actor_id;
  IF @manager_name IS NOT NULL SET @reporting='ASSIGNED';
 END;
 SELECT @workspace AS workspace,@placement AS placementStatus,@unit_name AS deliveryUnit,@portfolio_name AS portfolio,
 @department_name AS department,@team_name AS team,@reporting AS managerStatus,@manager_name AS managerName;
 COMMIT;END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK;THROW;END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadOwnGrowthClaims
 @account_id uniqueidentifier,@actor_id uniqueidentifier
AS BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 BEGIN TRY BEGIN TRANSACTION;
 DECLARE @workspace_revision int;
 SELECT @workspace_revision=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE';
 IF @workspace_revision IS NULL THROW 51004,'Workspace unavailable.',1;
 IF dbo.TemplateFeatureAllowed(@account_id,@actor_id,'learning')=0 THROW 51003,'Learning module unavailable.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 OR dbo.AccessCan(@account_id,@actor_id,'skill.view',1)<>1 OR dbo.AccessCan(@account_id,@actor_id,'learning.view',1)<>1 THROW 51003,'Growth journey denied.',1;
 DECLARE @skills TABLE(skill_id uniqueidentifier PRIMARY KEY);
 INSERT @skills SELECT DISTINCT TRY_CONVERT(uniqueidentifier,JSON_VALUE(payload,'$.skillId')) FROM
 (SELECT TOP(50) payload FROM dbo.LearningPlan WHERE account_id=@account_id AND person_id=@actor_id AND status<>'ARCHIVED' ORDER BY updated_at DESC,plan_id) p
 WHERE TRY_CONVERT(uniqueidentifier,JSON_VALUE(payload,'$.skillId')) IS NOT NULL;
 SELECT d.*,ROW_NUMBER() OVER(PARTITION BY d.skill_id ORDER BY d.updated_at DESC,d.claim_id) AS latest INTO #claims
 FROM dbo.SkillClaimDraft d JOIN @skills s ON s.skill_id=d.skill_id WHERE d.account_id=@account_id AND d.person_id=@actor_id;
 SELECT COUNT(*) AS total,CONVERT(bit,CASE WHEN dbo.AccessCan(@account_id,@actor_id,'skill.claim',1)=1 AND dbo.AccessCan(@account_id,@actor_id,'skill.view',0)=1 THEN 1 ELSE 0 END) AS canClaim FROM #claims WHERE latest=1;
 SELECT claim_id AS id,revision,skill_id AS skillId,skill_name AS skillName,category,definition_revision AS definitionRevision,claimed_rank AS rank,level_name AS levelName,level_description AS levelDescription,experience_months AS experienceMonths,CONVERT(char(10),last_used_on,23) AS lastUsedOn,description,status,updated_at AS updatedAt,projects,evidence,feedback,reviewer_id AS reviewerId FROM #claims WHERE latest=1 ORDER BY updated_at DESC,claim_id;
 COMMIT TRANSACTION;
 END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;THROW;END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadCatalogueCertifications
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@query nvarchar(100)=N'',@page int=1
AS BEGIN
 SET NOCOUNT ON; SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace access denied.',1;
 IF @page IS NULL OR @page<1 OR @page>100000 THROW 51000,'Invalid catalogue page.',1;
 BEGIN TRY BEGIN TRANSACTION;
 DECLARE @revision int;
 SELECT @revision=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE';
 IF @revision IS NULL THROW 51004,'Workspace unavailable.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'skill.view',0)<>1 AND dbo.AccessCan(@account_id,@actor_id,'skill.catalogue.manage',0)<>1 THROW 51003,'Catalogue access denied.',1;
 SELECT d.id,d.name,p.name AS provider,d.active INTO #choices FROM dbo.CredentialDefinition d JOIN dbo.CredentialProvider p ON p.account_id=d.account_id AND p.id=d.provider_id WHERE d.account_id=@account_id AND d.active=1 AND p.active=1 AND (ISNULL(@query,'')='' OR CHARINDEX(@query,d.name)>0 OR CHARINDEX(@query,p.name)>0);
 SELECT @revision AS revision,COUNT(*) AS total FROM #choices;
 SELECT id,name,provider,active FROM #choices ORDER BY name,id OFFSET ((@page-1)*25) ROWS FETCH NEXT 25 ROWS ONLY;
 COMMIT TRANSACTION;
 END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK TRANSACTION; THROW; END CATCH;
END;
GO
-- Keep the write lock for mutation branches and preserve all intervening procedure revisions.
DECLARE @definition nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.OwnAiConversations',N'P')),
 @previous nvarchar(max)=N'SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(UPDLOCK,HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id AND a.status=''ACTIVE'' WHERE w.account_id=@account_id;',
 @replacement nvarchar(max)=N'IF @operation IN(''list'',''read'')
  SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id AND a.status=''ACTIVE'' WHERE w.account_id=@account_id;
 ELSE
  SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(UPDLOCK,HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id AND a.status=''ACTIVE'' WHERE w.account_id=@account_id;';
IF @definition IS NULL OR CHARINDEX(@previous,@definition)=0
 THROW 51000,'Expected OwnAiConversations workspace lock unavailable.',1;
SET @definition=REPLACE(@definition,@previous,@replacement);
SET @definition=N'ALTER '+SUBSTRING(@definition,CHARINDEX(N'PROCEDURE',UPPER(@definition)),LEN(@definition));
EXEC sys.sp_executesql @definition;
GO
-- Keep the write lock for mutation branches and preserve all intervening procedure revisions.
DECLARE @definition nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.CertificationWorkspace',N'P')),
 @previous nvarchar(max)=N'SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(UPDLOCK,HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id AND a.status=''ACTIVE'' WHERE w.account_id=@account_id;',
 @replacement nvarchar(max)=N'IF @operation IN(''LIST'',''GET'',''NOTIFICATIONS'')
  SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id AND a.status=''ACTIVE'' WHERE w.account_id=@account_id;
 ELSE
  SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(UPDLOCK,HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id AND a.status=''ACTIVE'' WHERE w.account_id=@account_id;';
IF @definition IS NULL OR CHARINDEX(@previous,@definition)=0
 THROW 51000,'Expected CertificationWorkspace workspace lock unavailable.',1;
SET @definition=REPLACE(@definition,@previous,@replacement);
SET @definition=N'ALTER '+SUBSTRING(@definition,CHARINDEX(N'PROCEDURE',UPPER(@definition)),LEN(@definition));
EXEC sys.sp_executesql @definition;
GO
-- Keep the write lock for mutation branches and preserve all intervening procedure revisions.
DECLARE @definition nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.CapabilitySubmissionWorkspace',N'P')),
 @previous nvarchar(max)=N'SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(UPDLOCK,HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id AND a.status=''ACTIVE'' WHERE w.account_id=@account_id;',
 @replacement nvarchar(max)=N'IF @operation IN(''CATALOGUE'',''MINE'',''QUEUE'',''OPTIONS'',''LINKS'',''GET'')
  SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id AND a.status=''ACTIVE'' WHERE w.account_id=@account_id;
 ELSE
  SELECT @workspace=w.revision FROM dbo.AccessWorkspace w WITH(UPDLOCK,HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id AND a.status=''ACTIVE'' WHERE w.account_id=@account_id;';
IF @definition IS NULL OR CHARINDEX(@previous,@definition)=0
 THROW 51000,'Expected CapabilitySubmissionWorkspace workspace lock unavailable.',1;
SET @definition=REPLACE(@definition,@previous,@replacement);
SET @definition=N'ALTER '+SUBSTRING(@definition,CHARINDEX(N'PROCEDURE',UPPER(@definition)),LEN(@definition));
EXEC sys.sp_executesql @definition;
GO
