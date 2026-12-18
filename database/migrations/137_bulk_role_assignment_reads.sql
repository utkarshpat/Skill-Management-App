-- Apply pure template membership changes as one revision-checked transaction.
CREATE OR ALTER PROCEDURE dbo.SaveRoleAssignments
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@expected_revision int,@payload nvarchar(max)
AS BEGIN
 SET NOCOUNT ON; SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id)
  THROW 51003,'Workspace denied.',1;
 IF ISJSON(@payload)<>1 OR LEFT(LTRIM(@payload),1)<>'[' OR DATALENGTH(@payload)>10000000 THROW 51000,'Invalid assignments.',1;
 BEGIN TRY BEGIN TRANSACTION;
 DECLARE @revision int;
 SELECT @revision=revision FROM dbo.AccessWorkspace WITH(UPDLOCK,HOLDLOCK) WHERE account_id=@account_id;
 IF @revision IS NULL OR @expected_revision IS NULL OR @revision<>@expected_revision THROW 51009,'Workspace changed.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'permissions.manage',0)<>1 OR dbo.AccessCan(@account_id,@actor_id,'users.manage',0)<>1 THROW 51003,'Administration denied.',1;
 IF (SELECT COUNT(*) FROM OPENJSON(@payload)) NOT BETWEEN 1 AND 1000 OR EXISTS(SELECT 1 FROM OPENJSON(@payload) WHERE type<>5) THROW 51000,'Invalid assignment batch.',1;
 SELECT TRY_CONVERT(uniqueidentifier,id) AS person_id,roleIds INTO #changes FROM OPENJSON(@payload) WITH(id nvarchar(max),roleIds nvarchar(max) AS JSON);
 IF EXISTS(SELECT 1 FROM OPENJSON(@payload) WITH(id nvarchar(max),roleIds nvarchar(max) AS JSON) WHERE DATALENGTH(id)<>72 OR id IS NULL OR TRY_CONVERT(uniqueidentifier,id) IS NULL OR roleIds IS NULL OR LEFT(LTRIM(roleIds),1)<>'[') OR EXISTS(SELECT person_id FROM #changes GROUP BY person_id HAVING COUNT(*)>1) THROW 51000,'Invalid person assignment.',1;
 CREATE UNIQUE CLUSTERED INDEX IX_Changes ON #changes(person_id);
 IF EXISTS(SELECT 1 FROM #changes c WHERE NOT EXISTS(SELECT 1 FROM dbo.AccessPerson p WHERE p.account_id=@account_id AND p.person_id=c.person_id)) THROW 51004,'Person unavailable.',1;
 IF EXISTS(SELECT 1 FROM #changes c CROSS APPLY OPENJSON(c.roleIds) r WHERE r.type<>1 OR DATALENGTH(r.value)<>72 OR TRY_CONVERT(uniqueidentifier,r.value) IS NULL) OR EXISTS(SELECT c.person_id FROM #changes c CROSS APPLY OPENJSON(c.roleIds) r GROUP BY c.person_id HAVING COUNT(*)>100) THROW 51000,'Invalid templates.',1;
 SELECT c.person_id,TRY_CONVERT(uniqueidentifier,r.value) AS role_id INTO #roles FROM #changes c CROSS APPLY OPENJSON(c.roleIds) r;
 IF EXISTS(SELECT person_id,role_id FROM #roles GROUP BY person_id,role_id HAVING COUNT(*)>1) OR EXISTS(SELECT 1 FROM #roles r WHERE NOT EXISTS(SELECT 1 FROM dbo.AccountRole p WHERE p.account_id=@account_id AND p.role_id=r.role_id)) THROW 51000,'Invalid templates.',1;
 CREATE UNIQUE CLUSTERED INDEX IX_Roles ON #roles(person_id,role_id);
 IF EXISTS(SELECT 1 FROM #roles r JOIN dbo.AccountRolePermission p ON p.account_id=@account_id AND p.role_id=r.role_id WHERE NOT EXISTS(SELECT 1 FROM dbo.AccessPersonRole old WHERE old.account_id=@account_id AND old.person_id=r.person_id AND old.role_id=r.role_id) AND NOT EXISTS(SELECT 1 FROM dbo.AccessImplementedScope i WHERE i.permission_code=p.permission_code AND i.scope_kind=p.scope_kind)) THROW 51000,'Review unsupported template assignments before provisioning.',1;
 SELECT c.person_id,ROW_NUMBER() OVER(ORDER BY c.person_id) AS seq,
  (SELECT p.person_id AS id,p.display_name AS displayName,p.employee_code AS employeeCode,p.job_title AS jobTitle,p.grade,p.primary_capability_id AS primaryCapabilityId,p.active,
    JSON_QUERY((SELECT role_id AS id FROM dbo.AccessPersonRole WHERE account_id=@account_id AND person_id=p.person_id ORDER BY role_id FOR JSON PATH)) AS roles,
    JSON_QUERY((SELECT permission_code AS permission,scope_kind AS scope,effect,valid_until AS validUntil,reason FROM dbo.AccessPersonOverride WHERE account_id=@account_id AND person_id=p.person_id FOR JSON PATH)) AS overrides FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS before_json
 INTO #audit FROM #changes c JOIN dbo.AccessPerson p ON p.account_id=@account_id AND p.person_id=c.person_id;
 DELETE r FROM dbo.AccessPersonRole r JOIN #changes c ON c.person_id=r.person_id WHERE r.account_id=@account_id AND NOT EXISTS(SELECT 1 FROM #roles n WHERE n.person_id=r.person_id AND n.role_id=r.role_id);
 INSERT dbo.AccessPersonRole(account_id,person_id,role_id) SELECT @account_id,n.person_id,n.role_id FROM #roles n WHERE NOT EXISTS(SELECT 1 FROM dbo.AccessPersonRole r WHERE r.account_id=@account_id AND r.person_id=n.person_id AND r.role_id=n.role_id);
 IF NOT EXISTS(SELECT 1 FROM dbo.AccessAdminCandidates(@account_id) WHERE dbo.AccessCan(@account_id,person_id,'permissions.manage',0)=1 AND dbo.AccessCan(@account_id,person_id,'users.manage',0)=1) THROW 51000,'Keep at least one active access administrator.',1;
 INSERT dbo.AccessAudit(account_id,revision,actor_id,action,target_id,before_json,after_json)
 SELECT @account_id,@revision+a.seq,@actor_id,'person.updated',a.person_id,a.before_json,
  JSON_MODIFY(a.before_json,'$.roles',JSON_QUERY(COALESCE((SELECT role_id AS id FROM #roles WHERE person_id=a.person_id ORDER BY role_id FOR JSON PATH),N'[]')))
 FROM #audit a;
 UPDATE dbo.AccessWorkspace SET revision=revision+(SELECT COUNT(*) FROM #changes) WHERE account_id=@account_id;
 COMMIT;
 END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK; THROW; END CATCH;
END;
GO
GRANT EXECUTE ON dbo.SaveRoleAssignments TO [skill_management_runtime];
GO

-- Only include legacy issuer assignments for the server-selected directory page.
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.CapabilityLeadAdministration')),@old nvarchar(max);
SET @old=N'WHERE g.account_id=@account_id AND (@selected IS NULL OR g.person_id=@selected) ORDER BY';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected issuer administration projection.',1;
SET @sql=REPLACE(@sql,@old,N'WHERE g.account_id=@account_id AND (@selected IS NULL OR g.person_id=@selected)
     AND (JSON_QUERY(@payload,''$.personIds'') IS NULL OR EXISTS(SELECT 1 FROM OPENJSON(@payload,''$.personIds'') ids WHERE TRY_CONVERT(uniqueidentifier,ids.value)=g.person_id)) ORDER BY');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO

-- Bound the response result before materializing rows. Pagination needs only
-- the ordered prefix and one extra eligible respondent for hasMore.
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.AnnouncementResponse') AND name=N'IX_AnnouncementResponse_Page')
 CREATE INDEX IX_AnnouncementResponse_Page ON dbo.AnnouncementResponse(account_id,announcement_id,submitted_at DESC,person_id);
GO
DECLARE @sql nvarchar(max)=REPLACE(OBJECT_DEFINITION(OBJECT_ID(N'dbo.AnnouncementWorkspace')),CHAR(13),N''),@start int,@finish int,@old nvarchar(max);
SET @start=CHARINDEX(N'    INSERT #response_people SELECT DISTINCT',@sql);
SET @finish=CHARINDEX(N'    DELETE r FROM #response_people r JOIN #response_custom c ON c.person_id=r.person_id;',@sql,@start);
IF @sql IS NULL OR @start=0 OR @finish<=@start THROW 51000,'Unexpected response page definition.',1;
SET @finish=@finish+LEN(N'    DELETE r FROM #response_people r JOIN #response_custom c ON c.person_id=r.person_id;');
SET @sql=STUFF(@sql,@start,@finish-@start,N'    CREATE TABLE #response_scope_people(person_id uniqueidentifier PRIMARY KEY);
    INSERT #response_scope_people SELECT DISTINCT v.person_id FROM #response_scopes chosen
     CROSS APPLY dbo.BusinessScopePeople(@account_id,chosen.kind,chosen.id) members
     JOIN #response_visible v ON v.person_id=members.person_id;
    DECLARE @baseline_recipient uniqueidentifier,@baseline_allowed bit=0;
    SELECT TOP(1) @baseline_recipient=r.person_id FROM #response_scope_people r
     WHERE NOT EXISTS(SELECT 1 FROM dbo.AccessPersonRole p WHERE p.account_id=@account_id AND p.person_id=r.person_id)
       AND NOT EXISTS(SELECT 1 FROM dbo.AccessPersonOverride p WHERE p.account_id=@account_id AND p.person_id=r.person_id);
    IF @baseline_recipient IS NOT NULL SET @baseline_allowed=dbo.AccessCan(@account_id,@baseline_recipient,''profile.view'',1);
    INSERT #response_people SELECT TOP(CASE WHEN @operation=''EXPORT'' THEN 10001 ELSE @offset+@page_size+1 END) r.person_id
     FROM dbo.AnnouncementResponse r JOIN #response_scope_people s ON s.person_id=r.person_id
     WHERE r.account_id=@account_id AND r.announcement_id=@id
      AND CASE WHEN EXISTS(SELECT 1 FROM dbo.AccessPersonRole p WHERE p.account_id=@account_id AND p.person_id=r.person_id)
       OR EXISTS(SELECT 1 FROM dbo.AccessPersonOverride p WHERE p.account_id=@account_id AND p.person_id=r.person_id)
       THEN dbo.AccessCan(@account_id,r.person_id,''profile.view'',1) ELSE @baseline_allowed END=1
     ORDER BY r.submitted_at DESC,r.person_id;');
SET @old=N'   SET @json=(SELECT JSON_QUERY(JSON_MODIFY(JSON_MODIFY(@definition,''$.image'',NULL),''$.versions'',NULL)) AS definition,';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected response JSON projection.',1;
SET @sql=REPLACE(@sql,@old,N'   CREATE TABLE #response_page(person_id uniqueidentifier PRIMARY KEY);
   INSERT #response_page SELECT r.person_id FROM dbo.AnnouncementResponse r
    JOIN #response_people allowed ON allowed.person_id=r.person_id
    WHERE r.account_id=@account_id AND r.announcement_id=@id ORDER BY r.submitted_at DESC,r.person_id
    OFFSET (CASE WHEN @operation=''EXPORT'' THEN 0 ELSE @offset END) ROWS
    FETCH NEXT (CASE WHEN @operation=''EXPORT'' THEN 10001 ELSE @page_size END) ROWS ONLY;
   SELECT department_id,unit_name,portfolio_name,department_name INTO #response_paths
    FROM dbo.OrganizationClientPath(@account_id);
   CREATE UNIQUE CLUSTERED INDEX IX_ResponsePaths ON #response_paths(department_id);
'+@old);
SET @old=N'JOIN #response_people allowed ON allowed.person_id=p.person_id';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected response detail join.',1;
SET @sql=REPLACE(@sql,@old,N'JOIN #response_page allowed ON allowed.person_id=p.person_id');
SET @old=N'LEFT JOIN dbo.OrganizationClientPath(@account_id) path ON path.department_id=COALESCE(oa.department_id,team.parent_id)';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected response organization projection.',1;
SET @sql=REPLACE(@sql,@old,N'LEFT JOIN #response_paths path ON path.department_id=COALESCE(oa.department_id,team.parent_id)');
SET @old=N'OFFSET (CASE WHEN @operation=''EXPORT'' THEN 0 ELSE @offset END) ROWS
     FETCH NEXT (CASE WHEN @operation=''EXPORT'' THEN 10001 ELSE @page_size END) ROWS ONLY FOR JSON PATH';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected response detail pagination.',1;
SET @sql=REPLACE(@sql,@old,N'FOR JSON PATH');
SET @old=N'   SET @json=(SELECT JSON_QUERY(JSON_MODIFY(JSON_MODIFY(@definition,''$.image'',NULL),''$.versions'',NULL)) AS definition,';
SET @start=CHARINDEX(@old,@sql);
SET @finish=CHARINDEX(N'FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);',@sql,@start);
IF @start=0 OR @finish<=@start THROW 51000,'Unexpected response projection query.',1;
SET @sql=STUFF(@sql,@finish,LEN(N'FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);'),N'FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) OPTION (MAX_GRANT_PERCENT=5);');
SET @sql=STUFF(@sql,@start,LEN(N'   SET @json='),N'   SELECT @json=');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
