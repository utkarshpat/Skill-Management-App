IF COL_LENGTH('dbo.SkillCatalogue','skill_type') IS NULL
 ALTER TABLE dbo.SkillCatalogue ADD skill_type varchar(12) NOT NULL CONSTRAINT DF_SkillCatalogue_Type DEFAULT 'TECHNICAL',vendor nvarchar(100) NULL;
GO
IF OBJECT_ID('dbo.CK_SkillCatalogue_Type','C') IS NULL
 ALTER TABLE dbo.SkillCatalogue ADD CONSTRAINT CK_SkillCatalogue_Type CHECK(
 (skill_type='TECHNICAL' AND vendor IS NULL)
 OR (skill_type='FUNCTIONAL' AND vendor IS NOT NULL AND LEN(TRIM(vendor))>0)
);
GO
-- Shared fixed criteria on future catalogue saves; optional reciprocal suggestions.
-- Existing claims, definition versions and review policies are retained.
CREATE OR ALTER PROCEDURE dbo.SaveSkillCatalogue
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@expected_revision int,
 @target_id uniqueidentifier,@is_new bit,@payload nvarchar(max)
AS
BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace access denied.',1;
 BEGIN TRY
 BEGIN TRANSACTION;
 DECLARE @revision int,@before nvarchar(max),@after nvarchar(max);
 SELECT @revision=w.revision FROM dbo.AccessWorkspace w WITH(UPDLOCK,HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE';
 IF @revision IS NULL THROW 51004,'Workspace unavailable.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'skill.catalogue.manage',0)<>1 THROW 51003,'Skill catalogue permission is not assigned.',1;
 IF @expected_revision IS NULL OR @revision<>@expected_revision THROW 51009,'Workspace changed. Reload the catalogue.',1;
 IF ISJSON(@payload)<>1 OR @target_id IS NULL OR @is_new IS NULL THROW 51000,'Invalid skill change.',1;
 -- Criteria are server-owned; per-version rows remain immutable historical snapshots.
 SET @payload=JSON_MODIFY(@payload,'$.levels',JSON_QUERY((SELECT rank,display_name AS name,description FROM dbo.ProficiencyLevel WHERE framework_id='00000000-0000-4000-8000-000000000003' ORDER BY rank FOR JSON PATH)));
 DECLARE @hasCredentialMapping bit=CASE WHEN EXISTS(SELECT 1 FROM OPENJSON(@payload) WHERE [key]='relatedCertificationIds') THEN 1 ELSE 0 END;
 DECLARE @credentials TABLE(id uniqueidentifier PRIMARY KEY);
 IF @hasCredentialMapping=1 BEGIN
  IF NOT EXISTS(SELECT 1 FROM OPENJSON(@payload) WHERE [key]='relatedCertificationIds' AND type=4) OR (SELECT COUNT(*) FROM OPENJSON(@payload) WHERE [key]='relatedCertificationIds')<>1 THROW 51000,'Choose a certification array.',1;
  IF (SELECT COUNT(*) FROM OPENJSON(@payload,'$.relatedCertificationIds'))>20 OR EXISTS(SELECT 1 FROM OPENJSON(@payload,'$.relatedCertificationIds') WHERE type<>1 OR DATALENGTH(value)<>72 OR TRY_CONVERT(uniqueidentifier,value) IS NULL) OR (SELECT COUNT(*) FROM OPENJSON(@payload,'$.relatedCertificationIds'))<>(SELECT COUNT(DISTINCT TRY_CONVERT(uniqueidentifier,value)) FROM OPENJSON(@payload,'$.relatedCertificationIds')) THROW 51000,'Choose up to twenty distinct certifications.',1;
  INSERT @credentials SELECT CONVERT(uniqueidentifier,value) FROM OPENJSON(@payload,'$.relatedCertificationIds');
  IF EXISTS(SELECT 1 FROM @credentials c LEFT JOIN dbo.CredentialDefinition d ON d.account_id=@account_id AND d.id=c.id LEFT JOIN dbo.CredentialProvider p ON p.account_id=d.account_id AND p.id=d.provider_id WHERE d.id IS NULL OR ((d.active<>1 OR p.active<>1) AND NOT EXISTS(SELECT 1 FROM dbo.CredentialSkillMapping m WHERE m.account_id=@account_id AND m.skill_id=@target_id AND m.credential_id=c.id))) THROW 51000,'Choose active certifications from this account.',1;
  IF EXISTS(SELECT 1 FROM @credentials c WHERE NOT EXISTS(SELECT 1 FROM dbo.CredentialSkillMapping m WHERE m.account_id=@account_id AND m.skill_id=@target_id AND m.credential_id=c.id) AND (SELECT COUNT(*) FROM dbo.CredentialSkillMapping m WHERE m.account_id=@account_id AND m.credential_id=c.id)>=20) THROW 51000,'A certification can suggest up to twenty skills.',1;
 END;
 DECLARE @name nvarchar(4000)=LTRIM(RTRIM(JSON_VALUE(@payload,'$.name'))),@category nvarchar(4000)=LTRIM(RTRIM(JSON_VALUE(@payload,'$.category'))),@description nvarchar(4000)=LTRIM(RTRIM(JSON_VALUE(@payload,'$.description'))),@status varchar(20)=JSON_VALUE(@payload,'$.status');
 IF @name IS NULL OR LEN(@name)=0 OR DATALENGTH(@name)>200 OR @category IS NULL OR LEN(@category)=0 OR DATALENGTH(@category)>160 OR @description IS NULL OR DATALENGTH(@description)>4000 OR @status IS NULL OR @status NOT IN ('DRAFT','PUBLISHED','ARCHIVED') THROW 51000,'Invalid skill name, category, description or status.',1;
 -- Description is optional for drafts and published skills.
 IF LEFT(LTRIM(JSON_QUERY(@payload,'$.levels')),1)<>'[' OR JSON_QUERY(@payload,'$.levels') IS NULL THROW 51000,'Define proficiency levels.',1;
 DECLARE @levels TABLE(rank int,name nvarchar(4000),description nvarchar(4000));
 INSERT @levels SELECT TRY_CONVERT(int,JSON_VALUE(value,'$.rank')),LTRIM(RTRIM(JSON_VALUE(value,'$.name'))),LTRIM(RTRIM(JSON_VALUE(value,'$.description'))) FROM OPENJSON(@payload,'$.levels');
 IF (SELECT COUNT(*) FROM @levels)<>4 OR EXISTS(SELECT 1 FROM @levels WHERE rank IS NULL OR rank NOT BETWEEN 1 AND 4 OR name IS NULL OR LEN(name)=0 OR DATALENGTH(name)>120 OR description IS NULL OR DATALENGTH(description)>2000 OR (@status='PUBLISHED' AND LEN(description)=0)) THROW 51000,'Define four levels with valid names and criteria; criteria are required before publishing.',1;
 IF EXISTS(SELECT 1 FROM OPENJSON(@payload,'$.levels') WHERE type<>5 OR TRY_CONVERT(int,JSON_VALUE(value,'$.rank'))<>TRY_CONVERT(int,[key])+1) OR EXISTS(SELECT rank FROM @levels GROUP BY rank HAVING COUNT(*)>1) THROW 51000,'Use sequential proficiency levels.',1;
 DECLARE @framework uniqueidentifier='00000000-0000-4000-8000-000000000003';
 IF EXISTS(SELECT 1 FROM @levels x LEFT JOIN dbo.ProficiencyLevel l ON l.framework_id=@framework AND l.rank=x.rank AND l.display_name COLLATE Latin1_General_100_BIN2=x.name COLLATE Latin1_General_100_BIN2 WHERE l.rank IS NULL)
 THROW 51000,'Use exactly four levels: Foundation, Autonomous, Experienced and Expert.',1;
 IF @is_new=0 AND NOT EXISTS(SELECT 1 FROM dbo.SkillCatalogue WHERE account_id=@account_id AND skill_id=@target_id) THROW 51004,'Skill unavailable.',1;
 IF @is_new=1 AND (SELECT COUNT(*) FROM dbo.SkillCatalogue WHERE account_id=@account_id)>=10000 THROW 51000,'Catalogue limit reached.',1;
 SELECT @before=(SELECT skill_id AS id,display_name AS name,category,description,status,business_code AS businessCode,skill_type AS skillType,vendor,definition_revision AS definitionRevision,JSON_QUERY((SELECT rank,display_name AS name,description FROM dbo.SkillProficiencyLevel WHERE account_id=@account_id AND skill_id=@target_id ORDER BY rank FOR JSON PATH)) AS levels,JSON_QUERY(COALESCE((SELECT '['+STRING_AGG('"'+CONVERT(varchar(36),m.credential_id)+'"',',')+']' FROM dbo.CredentialSkillMapping m WHERE m.account_id=@account_id AND m.skill_id=@target_id),'[]')) AS relatedCertificationIds FROM dbo.SkillCatalogue WHERE account_id=@account_id AND skill_id=@target_id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 DECLARE @code varchar(20)=JSON_VALUE(@payload,'$.businessCode');
 IF @code IS NOT NULL AND (LEN(@code)<>7 OR @code COLLATE Latin1_General_100_BIN2 NOT LIKE 'SKL-[0-9][0-9][0-9]') THROW 51000,'Invalid business code.',1;
 IF @is_new=0 AND @code IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dbo.SkillCatalogue WHERE account_id=@account_id AND skill_id=@target_id AND business_code=@code) THROW 51000,'Business codes are immutable.',1;
 DECLARE @kind nvarchar(4000)=JSON_VALUE(@payload,'$.skillType'),@vendor nvarchar(4000)=TRIM(JSON_VALUE(@payload,'$.vendor'));
 IF @kind IS NULL AND EXISTS(SELECT 1 FROM OPENJSON(@payload) WHERE [key]='skillType') THROW 51000,'Choose a skill type.',1;
 IF @kind IS NULL AND @is_new=0 SELECT @kind=skill_type,@vendor=vendor FROM dbo.SkillCatalogue WHERE account_id=@account_id AND skill_id=@target_id;
 SET @kind=ISNULL(@kind,'TECHNICAL');
 IF @kind NOT IN('TECHNICAL','FUNCTIONAL') OR @kind='FUNCTIONAL' AND (NULLIF(@vendor,'') IS NULL OR DATALENGTH(@vendor)>200) THROW 51000,'Choose a skill type and enter a vendor for a functional skill.',1;
 IF @kind='TECHNICAL' SET @vendor=NULL;
 IF @is_new=1 INSERT dbo.SkillCatalogue(account_id,skill_id,display_name,category,description,status,definition_revision,business_code,skill_type,vendor) VALUES(@account_id,@target_id,@name,@category,@description,@status,@revision+1,@code,@kind,@vendor);
 ELSE UPDATE dbo.SkillCatalogue SET display_name=@name,category=@category,description=@description,status=@status,definition_revision=@revision+1,skill_type=@kind,vendor=@vendor WHERE account_id=@account_id AND skill_id=@target_id;
 INSERT dbo.SkillDefinitionVersion(account_id,skill_id,definition_revision,framework_id,display_name,category,description,status)
 VALUES(@account_id,@target_id,@revision+1,@framework,@name,@category,@description,@status);
 INSERT dbo.SkillVersionCriterion SELECT @account_id,@target_id,@revision+1,@framework,rank,description FROM @levels;
 IF @hasCredentialMapping=1 BEGIN
  DECLARE @changedCredentials TABLE(id uniqueidentifier PRIMARY KEY);
  INSERT @changedCredentials SELECT credential_id FROM dbo.CredentialSkillMapping WHERE account_id=@account_id AND skill_id=@target_id AND credential_id NOT IN(SELECT id FROM @credentials)
   UNION SELECT id FROM @credentials c WHERE NOT EXISTS(SELECT 1 FROM dbo.CredentialSkillMapping m WHERE m.account_id=@account_id AND m.skill_id=@target_id AND m.credential_id=c.id);
  DELETE dbo.CredentialSkillMapping WHERE account_id=@account_id AND skill_id=@target_id AND credential_id NOT IN(SELECT id FROM @credentials);
  INSERT dbo.CredentialSkillMapping(account_id,credential_id,skill_id) SELECT @account_id,c.id,@target_id FROM @credentials c WHERE NOT EXISTS(SELECT 1 FROM dbo.CredentialSkillMapping m WHERE m.account_id=@account_id AND m.skill_id=@target_id AND m.credential_id=c.id);
  UPDATE d SET revision=revision+1 FROM dbo.CredentialDefinition d JOIN @changedCredentials c ON c.id=d.id WHERE d.account_id=@account_id;
 END;
 SELECT @after=(SELECT skill_id AS id,display_name AS name,category,description,status,business_code AS businessCode,skill_type AS skillType,vendor,definition_revision AS definitionRevision,JSON_QUERY((SELECT rank,display_name AS name,description FROM dbo.SkillProficiencyLevel WHERE account_id=@account_id AND skill_id=@target_id ORDER BY rank FOR JSON PATH)) AS levels,JSON_QUERY(COALESCE((SELECT '['+STRING_AGG('"'+CONVERT(varchar(36),m.credential_id)+'"',',')+']' FROM dbo.CredentialSkillMapping m WHERE m.account_id=@account_id AND m.skill_id=@target_id),'[]')) AS relatedCertificationIds FROM dbo.SkillCatalogue WHERE account_id=@account_id AND skill_id=@target_id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 UPDATE dbo.AccessWorkspace SET revision=revision+1 WHERE account_id=@account_id;
 INSERT dbo.AccessAudit(account_id,revision,actor_id,action,target_id,before_json,after_json) VALUES(@account_id,@revision+1,@actor_id,CASE @is_new WHEN 1 THEN 'skill.created' ELSE 'skill.updated' END,@target_id,NULLIF(@before,''),@after);
 COMMIT TRANSACTION;
 END TRY BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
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
 SELECT @revision=w.revision FROM dbo.AccessWorkspace w WITH(UPDLOCK,HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE';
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
 SELECT @workspace_revision=w.revision FROM dbo.AccessWorkspace w WITH(UPDLOCK,HOLDLOCK) JOIN dbo.Account a ON a.account_id=w.account_id WHERE w.account_id=@account_id AND a.status='ACTIVE';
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

-- Project classification into the existing amendment editor and its comparison.
DECLARE @workflow nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.BusinessWorkflow'));
DECLARE @master nvarchar(200)=N'SELECT skill_id AS id,display_name AS name,category,description,CONVERT(bit,CASE';
DECLARE @detail nvarchar(200)=N'@currentDefinition=(SELECT display_name AS name,category,description,CONVERT(bit,CASE';
IF @workflow IS NULL OR CHARINDEX(@master,@workflow)=0 OR CHARINDEX(@detail,@workflow)=0
 THROW 51000,'Catalogue amendment projection could not be updated.',1;
SET @workflow=REPLACE(@workflow,@master,N'SELECT skill_id AS id,display_name AS name,category,description,skill_type AS skillType,vendor,CONVERT(bit,CASE');
SET @workflow=REPLACE(@workflow,@detail,N'@currentDefinition=(SELECT display_name AS name,category,description,skill_type AS skillType,vendor,CONVERT(bit,CASE');
SET @workflow=REPLACE(@workflow,N'CHARINDEX(@masterSearch,category)>0);',N'CHARINDEX(@masterSearch,category)>0 OR CHARINDEX(@masterSearch,vendor)>0);');
SET @workflow=N'ALTER '+SUBSTRING(@workflow,CHARINDEX(N'PROCEDURE',UPPER(@workflow)),LEN(@workflow));
EXEC sys.sp_executesql @workflow;
GO

-- Keep certificate-linked suggestions in the matching composer tab.
DECLARE @workspace nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.CapabilitySubmissionWorkspace'));
DECLARE @mapped nvarchar(160)=N'SELECT s.skill_id AS id,s.display_name AS name,s.category,s.definition_revision AS definitionRevision';
IF @workspace IS NULL OR CHARINDEX(@mapped,@workspace)=0 THROW 51000,'Capability catalogue projection could not be updated.',1;
SET @workspace=REPLACE(@workspace,@mapped,N'SELECT s.skill_id AS id,s.display_name AS name,s.category,s.skill_type AS skillType,s.vendor,s.definition_revision AS definitionRevision');
SET @workspace=N'ALTER '+SUBSTRING(@workspace,CHARINDEX(N'PROCEDURE',UPPER(@workspace)),LEN(@workspace));
EXEC sys.sp_executesql @workspace;
GO

CREATE OR ALTER PROCEDURE dbo.BusinessDashboard @account_id uniqueidentifier,@actor_id uniqueidentifier,@payload nvarchar(max),@export bit=0 AS BEGIN
 SET NOCOUNT ON;SET XACT_ABORT ON;SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
 BEGIN TRY BEGIN TRANSACTION;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 DECLARE @revision int;SELECT @revision=revision FROM dbo.AccessWorkspace WITH(HOLDLOCK) WHERE account_id=@account_id;
 IF dbo.AccessCan(@account_id,@actor_id,'profile.view',1)<>1 OR dbo.BusinessHasAccess(@account_id,@actor_id)<>1 OR @export=1 AND dbo.BusinessLegacyDenied(@account_id,@actor_id,'reports.export')=1 THROW 51003,'Business access denied.',1;
 IF ISJSON(@payload)<>1 OR DATALENGTH(@payload)>10000 THROW 51000,'Invalid query.',1;
 DECLARE @asof datetime2=SYSUTCDATETIME(),@scopeSnapshot nvarchar(max)=JSON_QUERY(dbo.BusinessProjection(@account_id,@actor_id),'$.scopes');
 DECLARE @scope uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.scopeId')),@dataset varchar(20)=JSON_VALUE(@payload,'$.dataset'),@sort varchar(20)=ISNULL(JSON_VALUE(@payload,'$.sort'),'updated_desc'),@search nvarchar(100)=ISNULL(JSON_VALUE(@payload,'$.search'),''),
 @status varchar(20)=ISNULL(JSON_VALUE(@payload,'$.status'),''),@validity varchar(10)=ISNULL(JSON_VALUE(@payload,'$.validity'),''),@category nvarchar(80)=ISNULL(JSON_VALUE(@payload,'$.category'),''),@issuer nvarchar(120)=ISNULL(JSON_VALUE(@payload,'$.issuer'),''),
 @skill uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.skillId')),@rank int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.minRank')),@maxRank int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.maxRank')),@page int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.page')),@from date=TRY_CONVERT(date,NULLIF(JSON_VALUE(@payload,'$.from'),'')),@to date=TRY_CONVERT(date,NULLIF(JSON_VALUE(@payload,'$.to'),'')),@today date=CONVERT(date,@asof);
 IF @sort NOT IN('employee_asc','employee_desc','name_asc','updated_desc','expiry_asc','certified_desc') THROW 51000,'Invalid sort.',1;
 IF @dataset IS NULL OR @dataset NOT IN('people','skills','certifications','submissions') OR @status NOT IN('','SUBMITTED','APPROVED','CHANGES_REQUESTED','REJECTED') OR @validity NOT IN('','CURRENT','EXPIRED','14','30','60','90','15_30','31_60','61_90','NO_EXPIRY','LATER') OR @rank IS NULL OR @rank NOT BETWEEN 1 AND 4 OR @maxRank IS NULL OR @maxRank NOT BETWEEN @rank AND 4 OR @page IS NULL OR @page NOT BETWEEN 1 AND 10000 THROW 51000,'Invalid filters.',1;
 IF EXISTS(SELECT 1 FROM OPENJSON(@payload) WHERE [key]='scopeId') AND (@scope IS NULL OR NOT EXISTS(SELECT 1 FROM dbo.BusinessResponsibility WHERE account_id=@account_id AND person_id=@actor_id AND id=@scope AND dbo.BusinessResponsibilityUsable(@account_id,@actor_id,id)=1)) THROW 51003,'Selected scope unavailable.',1;
 DECLARE @skillType varchar(12)=ISNULL(JSON_VALUE(@payload,'$.skillType'),''),@vendor nvarchar(100)=ISNULL(JSON_VALUE(@payload,'$.vendor'),N''),@skillName nvarchar(100)=ISNULL(JSON_VALUE(@payload,'$.skillName'),N'');
 IF @skillType NOT IN('','TECHNICAL','FUNCTIONAL') THROW 51000,'Invalid skill type.',1;
 DECLARE @hierarchy uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.hierarchyId')),@hierarchyKind varchar(20);
 IF EXISTS(SELECT 1 FROM OPENJSON(@payload) WHERE [key]='hierarchyId') BEGIN
  SELECT @hierarchyKind=kind FROM dbo.BusinessHierarchy(@account_id,@actor_id) WHERE id=@hierarchy;
  IF @hierarchyKind IS NULL THROW 51003,'Selected hierarchy unavailable.',1;
 END;
 SELECT p.person_id,p.display_name,p.employee_code INTO #people FROM dbo.AccessPerson p JOIN dbo.BusinessVisiblePeople(@account_id,@actor_id,@scope) visible ON visible.person_id=p.person_id WHERE p.account_id=@account_id AND (@hierarchy IS NULL OR EXISTS(SELECT 1 FROM dbo.BusinessScopePeople(@account_id,@hierarchyKind,@hierarchy) h WHERE h.person_id=p.person_id)) AND (@search='' OR CHARINDEX(@search,p.display_name)>0 OR CHARINDEX(@search,p.employee_code)>0);
 CREATE UNIQUE CLUSTERED INDEX IX_People ON #people(person_id);
 SELECT c.claim_id AS id,c.person_id,c.skill_id,c.skill_name AS name,c.category,c.claimed_rank AS recorded_rank,CASE WHEN EXISTS(SELECT 1 FROM dbo.SkillDefinitionVersion v WHERE v.account_id=c.account_id AND v.skill_id=c.skill_id AND v.definition_revision=c.definition_revision AND v.framework_id='00000000-0000-4000-8000-000000000003') THEN c.claimed_rank ELSE NULL END AS rank,c.status,c.reviewer_id,c.submitted_at,c.reviewed_at,c.updated_at,ISNULL(definition.skill_type,'TECHNICAL') AS skill_type,definition.vendor INTO #skills FROM dbo.SkillClaimDraft c JOIN #people p ON p.person_id=c.person_id LEFT JOIN dbo.SkillCatalogue definition ON definition.account_id=c.account_id AND definition.skill_id=c.skill_id WHERE c.account_id=@account_id AND c.status<>'DRAFT' AND (@skillType='' OR ISNULL(definition.skill_type,'TECHNICAL')=@skillType) AND (@vendor=N'' OR CHARINDEX(@vendor,definition.vendor)>0) AND (@skillName=N'' OR CHARINDEX(@skillName,c.skill_name)>0) AND (@category='' OR c.category=@category) AND (@skill IS NULL OR c.skill_id=@skill) AND (@rank=1 AND @maxRank=4 OR (CASE WHEN EXISTS(SELECT 1 FROM dbo.SkillDefinitionVersion v WHERE v.account_id=c.account_id AND v.skill_id=c.skill_id AND v.definition_revision=c.definition_revision AND v.framework_id='00000000-0000-4000-8000-000000000003') THEN c.claimed_rank ELSE NULL END) BETWEEN @rank AND @maxRank);
 SELECT c.id,c.person_id,c.certification_name AS name,c.provider AS issuer,c.category,c.issue_date,c.expiry_date,c.status,c.reviewer_id,c.submitted_at,c.reviewed_at,c.updated_at,CAST(dbo.CertificationIdentityText(c.certification_name) AS nvarchar(200)) COLLATE Latin1_General_100_CI_AS AS identity_name,CAST(dbo.CertificationIdentityText(c.provider) AS nvarchar(120)) COLLATE Latin1_General_100_CI_AS AS identity_issuer INTO #certs FROM dbo.CurrentCertificationRecord c JOIN #people p ON p.person_id=c.person_id WHERE c.account_id=@account_id AND dbo.BusinessIssuerDenied(@account_id,@actor_id,c.person_id,c.provider)=0 AND c.status<>'DRAFT' AND (@skill IS NULL OR EXISTS(SELECT 1 FROM dbo.SkillCertificationLink l JOIN #skills supporting ON supporting.id=l.claim_id WHERE l.account_id=@account_id AND l.certification_id=c.id AND l.published=1 AND supporting.skill_id=@skill)) AND (@category='' OR c.category=@category) AND (@issuer='' OR c.provider=@issuer) AND (@validity='' OR @validity='EXPIRED' AND c.expiry_date<@today OR @validity='CURRENT' AND c.issue_date<=@today AND (c.expiry_date IS NULL OR c.expiry_date>=@today) OR @validity IN('14','30','60','90') AND c.expiry_date BETWEEN @today AND DATEADD(day,TRY_CONVERT(int,@validity),@today) OR @validity='15_30' AND c.expiry_date BETWEEN DATEADD(day,15,@today) AND DATEADD(day,30,@today) OR @validity='31_60' AND c.expiry_date BETWEEN DATEADD(day,31,@today) AND DATEADD(day,60,@today) OR @validity='61_90' AND c.expiry_date BETWEEN DATEADD(day,61,@today) AND DATEADD(day,90,@today) OR @validity='NO_EXPIRY' AND c.expiry_date IS NULL OR @validity='LATER' AND c.expiry_date>DATEADD(day,90,@today));
 CREATE INDEX IX_CertIdentity ON #certs(identity_issuer,identity_name,person_id) INCLUDE(status,issue_date,expiry_date);
 CREATE INDEX IX_SkillHolders ON #skills(skill_id,rank,person_id) INCLUDE(status);
 DECLARE @rows nvarchar(max),@total int,@size int=CASE WHEN @export=1 THEN 50000 ELSE 25 END,@offset int=CASE WHEN @export=1 THEN 0 ELSE (@page-1)*25 END;
 IF @dataset='people' BEGIN
  SELECT p.person_id,ISNULL(h.total,0) AS currentCertifications,CASE WHEN ISNULL(h.total,0)>0 THEN DENSE_RANK() OVER(ORDER BY ISNULL(h.total,0) DESC) END AS certificationRank INTO #ranking
  FROM #people p LEFT JOIN (SELECT person_id,COUNT(DISTINCT CONVERT(nvarchar(10),LEN(identity_issuer))+N':'+LOWER(identity_issuer)+LOWER(identity_name)) AS total FROM #certs WHERE status='APPROVED' AND issue_date<=@today AND (expiry_date IS NULL OR expiry_date>=@today) GROUP BY person_id) h ON h.person_id=p.person_id
  WHERE (@validity='' AND @issuer='' OR EXISTS(SELECT 1 FROM #certs c WHERE c.person_id=p.person_id)) AND (@skill IS NULL OR EXISTS(SELECT 1 FROM #skills s WHERE s.person_id=p.person_id));
  SELECT @total=COUNT(*) FROM #people p WHERE (@validity='' AND @issuer='' OR EXISTS(SELECT 1 FROM #certs c WHERE c.person_id=p.person_id)) AND (@skill IS NULL OR EXISTS(SELECT 1 FROM #skills s WHERE s.person_id=p.person_id));
  SELECT @rows=(SELECT p.person_id AS id,p.display_name AS employee,p.employee_code AS employeeCode,(SELECT COUNT(*) FROM #skills s WHERE s.person_id=p.person_id AND s.status='APPROVED') AS reviewedSkills,r.currentCertifications,r.certificationRank FROM #people p JOIN #ranking r ON r.person_id=p.person_id WHERE (@validity='' AND @issuer='' OR EXISTS(SELECT 1 FROM #certs c WHERE c.person_id=p.person_id)) AND (@skill IS NULL OR EXISTS(SELECT 1 FROM #skills s WHERE s.person_id=p.person_id)) ORDER BY CASE WHEN @sort='certified_desc' THEN r.currentCertifications END DESC,CASE WHEN @sort='employee_desc' THEN p.display_name END DESC,CASE WHEN @sort<>'employee_desc' THEN p.display_name END,p.person_id OFFSET @offset ROWS FETCH NEXT @size ROWS ONLY FOR JSON PATH,INCLUDE_NULL_VALUES);
 END ELSE IF @dataset='submissions' BEGIN
  SELECT 'skill-'+CONVERT(varchar(36),s.id) AS id,s.person_id,'SKILL' AS type,s.name,s.category,s.status,s.reviewer_id,s.submitted_at,s.reviewed_at,s.updated_at INTO #submissions FROM #skills s WHERE @status='' OR s.status=@status
  UNION ALL SELECT 'certification-'+CONVERT(varchar(36),c.id),c.person_id,'CERTIFICATION',c.name,c.category,c.status,c.reviewer_id,c.submitted_at,c.reviewed_at,c.updated_at FROM #certs c WHERE @status='' OR c.status=@status;
  SELECT @total=COUNT(*) FROM #submissions;
  SELECT @rows=(SELECT s.id,p.display_name AS employee,p.employee_code AS employeeCode,s.type,s.name,s.category,s.status,s.submitted_at AS submittedAt,s.reviewed_at AS reviewedAt,CASE WHEN s.submitted_at IS NOT NULL THEN p.display_name END AS submittedBy,(SELECT reviewer.display_name FROM dbo.AccessPerson reviewer WHERE reviewer.account_id=@account_id AND reviewer.person_id=s.reviewer_id AND s.reviewed_at IS NOT NULL) AS reviewedBy,CONVERT(bit,CASE WHEN s.status IN('SUBMITTED','APPROVED') AND dbo.BusinessLegacyDenied(@account_id,@actor_id,'evidence.view')=0 THEN 1 ELSE 0 END) AS canViewFiles FROM #submissions s JOIN #people p ON p.person_id=s.person_id ORDER BY CASE WHEN @sort='employee_asc' THEN p.display_name END,CASE WHEN @sort='employee_desc' THEN p.display_name END DESC,CASE WHEN @sort='name_asc' THEN s.name END,s.updated_at DESC,s.id OFFSET @offset ROWS FETCH NEXT @size ROWS ONLY FOR JSON PATH,INCLUDE_NULL_VALUES);
 END ELSE IF @dataset='skills' BEGIN
  SELECT @total=COUNT(*) FROM #skills WHERE @status='' OR status=@status;
  SELECT @rows=(SELECT s.id,p.display_name AS employee,p.employee_code AS employeeCode,s.name,s.category,s.recorded_rank AS recordedRank,s.rank AS chartRank,s.skill_type AS skillType,s.vendor,(SELECT COUNT(*) FROM dbo.SkillCertificationLink l JOIN dbo.CurrentCertificationRecord c ON c.account_id=l.account_id AND c.id=l.certification_id WHERE l.account_id=@account_id AND l.claim_id=s.id AND l.published=1 AND c.status='APPROVED') AS reviewedCertificates,s.status,s.submitted_at AS submittedAt,s.reviewed_at AS reviewedAt,CASE WHEN s.submitted_at IS NOT NULL THEN p.display_name END AS submittedBy,(SELECT reviewer.display_name FROM dbo.AccessPerson reviewer WHERE reviewer.account_id=@account_id AND reviewer.person_id=s.reviewer_id AND s.reviewed_at IS NOT NULL) AS reviewedBy,CONVERT(bit,CASE WHEN s.status IN('SUBMITTED','APPROVED') AND dbo.BusinessLegacyDenied(@account_id,@actor_id,'evidence.view')=0 THEN 1 ELSE 0 END) AS canViewFiles FROM #skills s JOIN #people p ON p.person_id=s.person_id WHERE @status='' OR s.status=@status ORDER BY CASE WHEN @sort='employee_asc' THEN p.display_name END,CASE WHEN @sort='employee_desc' THEN p.display_name END DESC,CASE WHEN @sort='name_asc' THEN s.name END,s.updated_at DESC,s.id OFFSET @offset ROWS FETCH NEXT @size ROWS ONLY FOR JSON PATH,INCLUDE_NULL_VALUES);
 END ELSE BEGIN
  SELECT @total=COUNT(*) FROM #certs WHERE @status='' OR status=@status;
  SELECT @rows=(SELECT c.id,p.display_name AS employee,p.employee_code AS employeeCode,c.name,c.issuer,c.category,(SELECT COUNT(*) FROM dbo.SkillCertificationLink l JOIN dbo.SkillClaimDraft s ON s.account_id=l.account_id AND s.claim_id=l.claim_id WHERE l.account_id=@account_id AND l.certification_id=c.id AND l.published=1 AND s.status IN('SUBMITTED','APPROVED')) AS linkedSkills,c.status,CASE WHEN c.expiry_date IS NULL THEN 'NO_EXPIRY' WHEN c.expiry_date<@today THEN 'EXPIRED' ELSE 'CURRENT' END AS validity,c.issue_date AS issued,c.expiry_date AS expiry,c.submitted_at AS submittedAt,c.reviewed_at AS reviewedAt,CASE WHEN c.submitted_at IS NOT NULL THEN p.display_name END AS submittedBy,(SELECT reviewer.display_name FROM dbo.AccessPerson reviewer WHERE reviewer.account_id=@account_id AND reviewer.person_id=c.reviewer_id AND c.reviewed_at IS NOT NULL) AS reviewedBy,CONVERT(bit,CASE WHEN c.status IN('SUBMITTED','APPROVED') AND dbo.BusinessLegacyDenied(@account_id,@actor_id,'evidence.view')=0 THEN 1 ELSE 0 END) AS canViewFiles FROM #certs c JOIN #people p ON p.person_id=c.person_id WHERE @status='' OR c.status=@status ORDER BY CASE WHEN @sort='employee_asc' THEN p.display_name END,CASE WHEN @sort='employee_desc' THEN p.display_name END DESC,CASE WHEN @sort='name_asc' THEN c.name END,CASE WHEN @sort='expiry_asc' THEN COALESCE(c.expiry_date,'9999-12-31') END,c.updated_at DESC,c.id OFFSET @offset ROWS FETCH NEXT @size ROWS ONLY FOR JSON PATH,INCLUDE_NULL_VALUES);
 END;
 IF @export=1 AND @total>50000 THROW 51000,'Export exceeds 50000 rows. Narrow the filters.',1;
 -- Normalize each active catalogue identity once for both coverage projections.
 SELECT d.id,d.name,p.name AS issuer,d.category,
  CONVERT(nvarchar(200),dbo.CertificationIdentityText(d.name)) COLLATE Latin1_General_100_CI_AS AS identity_name,
  CONVERT(nvarchar(120),dbo.CertificationIdentityText(p.name)) COLLATE Latin1_General_100_CI_AS AS identity_issuer
 INTO #credentialCatalogue
 FROM dbo.CredentialDefinition d
 JOIN dbo.CredentialProvider p ON p.account_id=d.account_id AND p.id=d.provider_id AND p.active=1
 WHERE d.account_id=@account_id AND d.active=1;
 CREATE INDEX IX_DashboardCredentialIdentity ON #credentialCatalogue(identity_issuer,identity_name);
 SELECT (SELECT JSON_QUERY((SELECT @revision AS revision,@actor_id AS actorId,@asof AS asOf,CAST(1 AS bit) AS canView,CONVERT(bit,CASE WHEN dbo.BusinessLegacyDenied(@account_id,@actor_id,'reports.export')=0 THEN 1 ELSE 0 END) AS canExport,CONVERT(bit,CASE WHEN dbo.AccessCan(@account_id,@actor_id,'permissions.manage',0)=1 AND dbo.AccessCan(@account_id,@actor_id,'users.manage',0)=1 AND dbo.AccessCan(@account_id,@actor_id,'audit.view',0)=1 THEN 1 ELSE 0 END) AS canManage,dbo.BusinessAmendCan(@account_id,@actor_id) AS canAmend,w.personal_baseline_enabled AS personalBaseline,JSON_QUERY(@scopeSnapshot) AS scopes,JSON_QUERY((SELECT * FROM dbo.BusinessHierarchy(@account_id,@actor_id) ORDER BY kind,name,id FOR JSON PATH,INCLUDE_NULL_VALUES)) AS hierarchy FROM dbo.AccessWorkspace w WHERE w.account_id=@account_id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER)) AS context,
 JSON_QUERY((SELECT (SELECT COUNT(*) FROM #people) AS employees,(SELECT COUNT(DISTINCT person_id) FROM #certs WHERE status='APPROVED' AND issue_date<=@today AND (expiry_date IS NULL OR expiry_date>=@today)) AS certified,(SELECT COUNT(DISTINCT person_id) FROM #skills WHERE status='APPROVED') AS skilled,(SELECT COUNT(*) FROM #skills WHERE status='SUBMITTED')+(SELECT COUNT(*) FROM #certs WHERE status='SUBMITTED') AS pending,(SELECT COUNT(*) FROM #certs WHERE expiry_date<@today) AS expired,(SELECT COUNT(*) FROM #certs WHERE expiry_date BETWEEN @today AND DATEADD(day,30,@today)) AS expiring FOR JSON PATH,WITHOUT_ARRAY_WRAPPER)) AS summary,
 JSON_QUERY((SELECT c.skill_id AS id,c.display_name AS label,c.category,levels.rank,COUNT(DISTINCT holding.person_id) AS holders
 FROM dbo.SkillCatalogue c JOIN dbo.SkillDefinitionVersion v ON v.account_id=c.account_id AND v.skill_id=c.skill_id AND v.definition_revision=c.definition_revision AND v.framework_id='00000000-0000-4000-8000-000000000003'
 CROSS JOIN (VALUES(1),(2),(3),(4)) levels(rank)
 LEFT JOIN #skills holding ON holding.skill_id=c.skill_id AND holding.rank=levels.rank AND holding.status='APPROVED'
 WHERE c.account_id=@account_id AND c.status='PUBLISHED' AND (@skillType='' OR c.skill_type=@skillType) AND (@vendor=N'' OR CHARINDEX(@vendor,c.vendor)>0) AND (@skillName=N'' OR CHARINDEX(@skillName,c.display_name)>0) AND (@skill IS NULL OR c.skill_id=@skill) AND (@category='' OR c.category=@category) AND levels.rank BETWEEN @rank AND @maxRank
 GROUP BY c.skill_id,c.display_name,c.category,levels.rank ORDER BY c.display_name,c.skill_id,levels.rank FOR JSON PATH)) AS coverage,
 CONVERT(bit,1) AS coverageComplete,
 JSON_QUERY((SELECT d.id,d.name,d.issuer,d.category,COUNT(DISTINCT CASE WHEN c.status='APPROVED' THEN c.person_id END) AS reviewedHolders,
 COUNT(DISTINCT CASE WHEN c.status='APPROVED' AND c.issue_date<=@today AND (c.expiry_date IS NULL OR c.expiry_date>=@today) THEN c.person_id END) AS currentHolders,
 COUNT(DISTINCT CASE WHEN c.status='APPROVED' AND c.expiry_date<@today THEN c.person_id END) AS expiredHolders
 FROM #credentialCatalogue d
 LEFT JOIN #certs c ON c.identity_name=d.identity_name AND c.identity_issuer=d.identity_issuer
 WHERE (@category='' OR d.category=@category) AND (@issuer='' OR d.issuer=@issuer)
 GROUP BY d.id,d.name,d.issuer,d.category ORDER BY currentHolders DESC,d.name,d.issuer,d.id FOR JSON PATH)) AS credentialCoverage,
 JSON_QUERY((SELECT c.name,c.issuer,COUNT(DISTINCT CASE WHEN c.status='APPROVED' THEN c.person_id END) AS reviewedHolders,
 COUNT(DISTINCT CASE WHEN c.status='APPROVED' AND c.issue_date<=@today AND (c.expiry_date IS NULL OR c.expiry_date>=@today) THEN c.person_id END) AS currentHolders,
 COUNT(DISTINCT CASE WHEN c.status='APPROVED' AND c.expiry_date<@today THEN c.person_id END) AS expiredHolders
 FROM #certs c WHERE c.status='APPROVED' AND NOT EXISTS(SELECT 1 FROM #credentialCatalogue d
 WHERE c.identity_name=d.identity_name AND c.identity_issuer=d.identity_issuer)
 GROUP BY c.name,c.issuer ORDER BY c.name,c.issuer FOR JSON PATH)) AS uncataloguedCredentials,
 JSON_QUERY((SELECT TOP(15) issuer AS label,COUNT(*) AS value FROM #certs WHERE status='APPROVED' GROUP BY issuer ORDER BY value DESC,issuer FOR JSON PATH)) AS distribution,
 JSON_QUERY((SELECT TOP(15) category AS label,COUNT(*) AS value FROM #certs WHERE status='APPROVED' GROUP BY category ORDER BY value DESC,category FOR JSON PATH)) AS categories,
 JSON_QUERY((SELECT TOP(30) g.id,g.scope_kind AS kind,COALESCE(project.name,node.display_name,N'Organization') AS label,counts.employees,counts.certified,counts.skilled FROM dbo.BusinessResponsibility g LEFT JOIN dbo.BusinessProject project ON project.account_id=g.account_id AND project.id=g.scope_id AND g.scope_kind='PROJECT' LEFT JOIN dbo.AccessOrgNode node ON node.account_id=g.account_id AND node.node_id=g.scope_id AND g.scope_kind IN('DELIVERY_UNIT','PORTFOLIO','DEPARTMENT') CROSS APPLY (SELECT COUNT(*) AS employees,ISNULL(SUM(holding.certified),0) AS certified,ISNULL(SUM(holding.skilled),0) AS skilled FROM #people p JOIN dbo.BusinessScopePeople(@account_id,g.scope_kind,g.scope_id) members ON members.person_id=p.person_id CROSS APPLY(SELECT CASE WHEN EXISTS(SELECT 1 FROM #certs c WHERE c.person_id=p.person_id AND c.status='APPROVED' AND c.issue_date<=@today AND (c.expiry_date IS NULL OR c.expiry_date>=@today)) THEN 1 ELSE 0 END AS certified,CASE WHEN EXISTS(SELECT 1 FROM #skills s WHERE s.person_id=p.person_id AND s.status='APPROVED') THEN 1 ELSE 0 END AS skilled) holding) counts WHERE g.account_id=@account_id AND g.person_id=@actor_id AND g.active=1 AND g.effect='ALLOW' AND (g.valid_until IS NULL OR g.valid_until>@asof) AND dbo.BusinessResponsibilityUsable(@account_id,@actor_id,g.id)=1 ORDER BY label,g.id FOR JSON PATH)) AS comparisons,
 JSON_QUERY((SELECT CASE WHEN expiry_date<@today THEN 'Expired' WHEN expiry_date IS NULL THEN 'No expiry' WHEN expiry_date<=DATEADD(day,14,@today) THEN '14 days' WHEN expiry_date<=DATEADD(day,30,@today) THEN '30 days' WHEN expiry_date<=DATEADD(day,60,@today) THEN '60 days' WHEN expiry_date<=DATEADD(day,90,@today) THEN '90 days' ELSE 'Later' END AS label,COUNT(*) AS value FROM #certs GROUP BY CASE WHEN expiry_date<@today THEN 'Expired' WHEN expiry_date IS NULL THEN 'No expiry' WHEN expiry_date<=DATEADD(day,14,@today) THEN '14 days' WHEN expiry_date<=DATEADD(day,30,@today) THEN '30 days' WHEN expiry_date<=DATEADD(day,60,@today) THEN '60 days' WHEN expiry_date<=DATEADD(day,90,@today) THEN '90 days' ELSE 'Later' END FOR JSON PATH)) AS expiry,
 JSON_QUERY((SELECT CONVERT(char(7),at,126) AS label,SUM(submission) AS submissions,SUM(decision) AS decisions FROM (SELECT a.occurred_at AS at,CASE WHEN a.action IN('claim.submitted','certification.submitted') THEN 1 ELSE 0 END AS submission,CASE WHEN a.action IN('claim.submitted','certification.submitted') THEN 0 ELSE 1 END AS decision
 FROM dbo.AccessAudit a JOIN #people p ON p.person_id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(CASE WHEN ISJSON(a.after_json)=1 THEN a.after_json ELSE N'{}' END,'$.person_id'))
 WHERE a.account_id=@account_id AND (
 a.action IN('claim.submitted','claim.approved','claim.changes_requested','claim.rejected') AND EXISTS(SELECT 1 FROM dbo.SkillClaimDraft c WHERE c.account_id=@account_id AND c.claim_id=a.target_id AND c.person_id=p.person_id AND (@skillType='' AND @vendor=N'' AND @skillName=N'' OR EXISTS(SELECT 1 FROM #skills f WHERE f.id=c.claim_id)) AND (@category='' OR c.category=@category) AND (@skill IS NULL OR c.skill_id=@skill) AND CASE WHEN c.claimed_rank>5 THEN 5 ELSE c.claimed_rank END BETWEEN @rank AND @maxRank)
 OR a.action IN('certification.submitted','certification.approved','certification.changes_requested','certification.rejected') AND EXISTS(SELECT 1 FROM dbo.CertificationRecord c WHERE c.account_id=@account_id AND c.id=a.target_id AND c.person_id=p.person_id AND dbo.BusinessIssuerDenied(@account_id,@actor_id,c.person_id,c.provider)=0 AND (@category='' OR c.category=@category) AND (@issuer='' OR c.provider=@issuer) AND (@validity='' OR @validity='EXPIRED' AND c.expiry_date<@today OR @validity='CURRENT' AND c.issue_date<=@today AND (c.expiry_date IS NULL OR c.expiry_date>=@today) OR @validity IN('14','30','60','90') AND c.expiry_date BETWEEN @today AND DATEADD(day,TRY_CONVERT(int,@validity),@today) OR @validity='15_30' AND c.expiry_date BETWEEN DATEADD(day,15,@today) AND DATEADD(day,30,@today) OR @validity='31_60' AND c.expiry_date BETWEEN DATEADD(day,31,@today) AND DATEADD(day,60,@today) OR @validity='61_90' AND c.expiry_date BETWEEN DATEADD(day,61,@today) AND DATEADD(day,90,@today) OR @validity='NO_EXPIRY' AND c.expiry_date IS NULL OR @validity='LATER' AND c.expiry_date>DATEADD(day,90,@today))))) e WHERE (@from IS NULL OR at>=@from) AND (@to IS NULL OR at<DATEADD(day,1,@to)) GROUP BY CONVERT(char(7),at,126) ORDER BY label FOR JSON PATH)) AS activity,
 JSON_QUERY(@rows) AS rows,@total AS total,@page AS page,@size AS pageSize FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS json;
 COMMIT TRANSACTION;SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;SET TRANSACTION ISOLATION LEVEL READ COMMITTED;THROW;END CATCH;
END;
GO
