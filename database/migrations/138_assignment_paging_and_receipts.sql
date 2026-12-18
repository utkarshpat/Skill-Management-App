CREATE OR ALTER PROCEDURE dbo.ReadRoleAssignmentSelection
 @account_id uniqueidentifier,@actor_id uniqueidentifier,@ids nvarchar(max)=NULL,
 @page int=1,@size int=25,@search nvarchar(150)=N'',@department uniqueidentifier=NULL
AS BEGIN
 SET NOCOUNT ON; SET XACT_ABORT ON; SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
 BEGIN TRY BEGIN TRANSACTION;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 DECLARE @revision int,@total int;
 SELECT @revision=revision FROM dbo.AccessWorkspace WITH(HOLDLOCK) WHERE account_id=@account_id;
 IF dbo.AccessCan(@account_id,@actor_id,'permissions.manage',0)<>1 OR (@ids IS NOT NULL AND dbo.AccessCan(@account_id,@actor_id,'users.manage',0)<>1) THROW 51003,'Administration denied.',1;
 CREATE TABLE #selected(person_id uniqueidentifier PRIMARY KEY);
 IF @ids IS NOT NULL BEGIN
  IF ISJSON(@ids)<>1 OR LEFT(LTRIM(@ids),1)<>'[' OR (SELECT COUNT(*) FROM OPENJSON(@ids)) NOT BETWEEN 1 AND 1000 OR EXISTS(SELECT 1 FROM OPENJSON(@ids) WHERE type<>1 OR DATALENGTH(value)<>72 OR TRY_CONVERT(uniqueidentifier,value) IS NULL) THROW 51000,'Invalid assignment selection.',1;
  INSERT #selected SELECT TRY_CONVERT(uniqueidentifier,value) FROM OPENJSON(@ids)
   UNION SELECT @actor_id UNION SELECT person_id FROM dbo.AccessAdminCandidates(@account_id);
 END ELSE BEGIN
  IF @page NOT BETWEEN 1 AND 100000 OR @size NOT IN(3,25) THROW 51000,'Invalid assignment page.',1;
  SELECT p.person_id,p.employee_code INTO #matching FROM dbo.AccessPerson p
   LEFT JOIN dbo.AccessOrgAssignment a ON a.account_id=p.account_id AND a.person_id=p.person_id
   LEFT JOIN dbo.AccessOrgNode t ON t.account_id=a.account_id AND t.node_id=a.team_id
   WHERE p.account_id=@account_id AND (@department IS NULL OR COALESCE(a.department_id,t.parent_id)=@department)
    AND (@search=N'' OR CHARINDEX(@search COLLATE Latin1_General_100_CI_AS,CONCAT(p.display_name,N' ',p.employee_code))>0);
  SELECT @total=COUNT(*) FROM #matching;
  INSERT #selected SELECT person_id FROM #matching ORDER BY employee_code,person_id OFFSET (@page-1)*@size ROWS FETCH NEXT @size ROWS ONLY;
 END;
 CREATE TABLE #projection(person_id uniqueidentifier PRIMARY KEY,active bit,manager bit,individual bit,value nvarchar(max));
 IF @ids IS NOT NULL BEGIN
  INSERT #projection(person_id,active,manager,individual)
  SELECT p.person_id,p.active,dbo.AccessHasValidDirectReports(@account_id,p.person_id),
   CASE WHEN EXISTS(SELECT 1 FROM dbo.AccessPersonRole r WHERE r.account_id=@account_id AND r.person_id=p.person_id)
    OR EXISTS(SELECT 1 FROM dbo.AccessPersonOverride r WHERE r.account_id=@account_id AND r.person_id=p.person_id)
    OR EXISTS(SELECT 1 FROM dbo.BusinessResponsibility r WHERE r.account_id=@account_id AND r.person_id=p.person_id) THEN 1 ELSE 0 END
   FROM #selected s JOIN dbo.AccessPerson p ON p.account_id=@account_id AND p.person_id=s.person_id;
  -- Same sharing rule as ReadAccessWorkspace. Individual grants use their own projection.
  SELECT active,manager,MIN(person_id) AS representative INTO #baseline_groups FROM #projection WHERE individual=0 GROUP BY active,manager;
  SELECT active,manager,dbo.BusinessProjection(@account_id,representative) AS value INTO #baseline_values FROM #baseline_groups;
  UPDATE p SET value=b.value FROM #projection p JOIN #baseline_values b ON b.active=p.active AND b.manager=p.manager WHERE p.individual=0;
  UPDATE #projection SET value=dbo.BusinessProjection(@account_id,person_id) WHERE individual=1;
 END;
 SELECT @revision AS revision,@total AS total;
 SELECT role_id AS id,display_name AS name FROM dbo.AccountRole WHERE account_id=@account_id ORDER BY display_name,role_id;
 SELECT role_id AS roleId,permission_code AS permission,scope_kind AS scope,effect,valid_until AS validUntil FROM dbo.AccountRolePermission WHERE account_id=@account_id ORDER BY role_id,permission_code,scope_kind;
 SELECT p.person_id AS id,p.display_name AS displayName,p.employee_code AS employeeCode,p.active,
  projection.value AS businessJson,projection.manager AS hasDirectReports,
  CASE WHEN @ids IS NOT NULL AND EXISTS(SELECT 1 FROM dbo.BusinessApprovalAssignment g WHERE g.account_id=p.account_id AND g.person_id=p.person_id AND g.active=1 AND g.effect='ALLOW') THEN dbo.CapabilityLeadHasGrants(p.account_id,p.person_id) ELSE CONVERT(bit,0) END AS issuerApprovals
 FROM #selected s JOIN dbo.AccessPerson p ON p.account_id=@account_id AND p.person_id=s.person_id LEFT JOIN #projection projection ON projection.person_id=p.person_id ORDER BY p.employee_code,p.person_id;
 SELECT r.person_id AS personId,r.role_id AS roleId FROM #selected s JOIN dbo.AccessPersonRole r ON r.account_id=@account_id AND r.person_id=s.person_id ORDER BY r.person_id,r.role_id;
 SELECT o.person_id AS personId,o.permission_code AS permission,o.scope_kind AS scope,o.effect,o.valid_until AS validUntil,o.reason FROM #selected s JOIN dbo.AccessPersonOverride o ON o.account_id=@account_id AND o.person_id=s.person_id WHERE @ids IS NOT NULL ORDER BY o.person_id,o.permission_code,o.scope_kind;
 SELECT actor_id AS actorId,action,target_id AS targetId,occurred_at AS at,revision,before_json AS [before],after_json AS [after] FROM dbo.AccessAudit WHERE 1=0;
 SELECT node_id AS id,display_name AS name FROM dbo.AccessOrgNode WHERE @ids IS NULL AND account_id=@account_id AND kind='DEPARTMENT' AND active=1 AND dbo.AccessCan(@account_id,@actor_id,'users.manage',0)=1 ORDER BY display_name,node_id;
 COMMIT; SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK; SET TRANSACTION ISOLATION LEVEL READ COMMITTED; THROW; END CATCH;
END;
GO
GRANT EXECUTE ON dbo.ReadRoleAssignmentSelection TO [skill_management_runtime];
GO

CREATE TABLE dbo.RoleAssignmentReceipt (
 account_id uniqueidentifier NOT NULL,actor_id uniqueidentifier NOT NULL,receipt char(64) NOT NULL,
 saved_count int NOT NULL,revision int NOT NULL,
 PRIMARY KEY(account_id,actor_id,receipt)
);
GO
CREATE OR ALTER PROCEDURE dbo.ReadRoleAssignmentReceipt @account_id uniqueidentifier,@actor_id uniqueidentifier,@receipt char(64)
AS BEGIN
 SET NOCOUNT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id) THROW 51003,'Workspace denied.',1;
 IF dbo.AccessCan(@account_id,@actor_id,'permissions.manage',0)<>1 OR dbo.AccessCan(@account_id,@actor_id,'users.manage',0)<>1 THROW 51003,'Administration denied.',1;
 SELECT saved_count AS savedCount,revision FROM dbo.RoleAssignmentReceipt WHERE account_id=@account_id AND actor_id=@actor_id AND receipt=@receipt;
END;
GO
GRANT EXECUTE ON dbo.ReadRoleAssignmentReceipt TO [skill_management_runtime];
GO
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.SaveRoleAssignments')),@old nvarchar(max);
SET @old=N'@expected_revision int,@payload nvarchar(max)';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected assignment save definition.',1;
SET @sql=REPLACE(@sql,@old,@old+N',@receipt char(64)=NULL');
SET @old=N' SELECT c.person_id,ROW_NUMBER()';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected assignment audit definition.',1;
SET @sql=REPLACE(@sql,@old,N' DELETE c FROM #changes c WHERE NOT EXISTS(
   SELECT r.role_id FROM #roles r WHERE r.person_id=c.person_id EXCEPT SELECT r.role_id FROM dbo.AccessPersonRole r WHERE r.account_id=@account_id AND r.person_id=c.person_id
  ) AND NOT EXISTS(
   SELECT r.role_id FROM dbo.AccessPersonRole r WHERE r.account_id=@account_id AND r.person_id=c.person_id EXCEPT SELECT r.role_id FROM #roles r WHERE r.person_id=c.person_id
  );
 DELETE r FROM #roles r WHERE NOT EXISTS(SELECT 1 FROM #changes c WHERE c.person_id=r.person_id);
'+@old);
SET @old=N' UPDATE dbo.AccessWorkspace SET revision=revision+(SELECT COUNT(*) FROM #changes) WHERE account_id=@account_id;';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected assignment revision write.',1;
SET @sql=REPLACE(@sql,@old,N' DECLARE @saved_count int=(SELECT COUNT(*) FROM #changes);
 IF @saved_count>0 UPDATE dbo.AccessWorkspace SET revision=revision+@saved_count WHERE account_id=@account_id;
 IF @receipt IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dbo.RoleAssignmentReceipt WHERE account_id=@account_id AND actor_id=@actor_id AND receipt=@receipt)
  INSERT dbo.RoleAssignmentReceipt(account_id,actor_id,receipt,saved_count,revision) VALUES(@account_id,@actor_id,@receipt,@saved_count,@revision+@saved_count);
 SELECT @saved_count AS savedCount,@revision+@saved_count AS revision;');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO

-- Walk the response index from the last returned key. Only evaluate audience
-- and profile access for bounded candidate windows, continuing past denies.
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.AnnouncementWorkspace')),@old nvarchar(max);
SET @old=N'   IF EXISTS(SELECT 1 FROM dbo.AnnouncementResponse WHERE account_id=@account_id AND announcement_id=@id)';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected announcement response definition.',1;
SET @sql=REPLACE(@sql,@old,N'   DECLARE @use_cursor bit=CASE WHEN @operation=''RESPONSES'' AND (@page=1 OR JSON_QUERY(@payload,''$.after'') IS NOT NULL) THEN 1 ELSE 0 END;
   IF @use_cursor=1 BEGIN
    SET @offset=0;
    DECLARE @scan_at datetime2(7)=TRY_CONVERT(datetime2(7),JSON_VALUE(@payload,''$.after.at'')),@scan_id uniqueidentifier;
    IF JSON_QUERY(@payload,''$.after'') IS NOT NULL BEGIN
     SELECT @scan_id=p.person_id FROM dbo.AccessPerson p WHERE p.account_id=@account_id AND p.employee_code=JSON_VALUE(@payload,''$.after.employeeCode'');
     IF @scan_at IS NULL OR @scan_id IS NULL THROW 51009,''Response page changed. Refresh responses.'',1;
    END;
    CREATE TABLE #response_batch(person_id uniqueidentifier PRIMARY KEY,submitted_at datetime2(7) NOT NULL);
    CREATE TABLE #cursor_scopes(purpose char(1),kind varchar(20),scope_id uniqueidentifier NULL);
    INSERT #cursor_scopes SELECT ''A'',g.scope_kind,g.scope_id FROM dbo.BusinessResponsibility g WHERE g.account_id=@account_id AND g.id=@grant;
    INSERT #cursor_scopes SELECT DISTINCT ''T'',chosen.kind,chosen.id FROM dbo.BusinessResponsibility g
     CROSS APPLY OPENJSON(@definition,''$.audience'') WITH(kind varchar(20) ''$.kind'',id uniqueidentifier ''$.id'') chosen
     WHERE g.account_id=@account_id AND g.id=@grant AND chosen.kind IN(''DELIVERY_UNIT'',''PORTFOLIO'',''DEPARTMENT'',''PROJECT'')
      AND dbo.AnnouncementScopeCovers(@account_id,g.scope_kind,g.scope_id,chosen.kind,chosen.id)=1;
    INSERT #cursor_scopes SELECT ''D'',g.scope_kind,g.scope_id FROM dbo.BusinessResponsibility g
     WHERE g.account_id=@account_id AND g.person_id=@actor_id AND g.active=1 AND g.effect=''DENY'' AND (g.valid_until IS NULL OR g.valid_until>SYSUTCDATETIME())
      AND NOT EXISTS(SELECT 1 FROM dbo.BusinessResponsibilityIssuerScope s WHERE s.account_id=g.account_id AND s.responsibility_id=g.id)
      AND dbo.BusinessScopeValid(@account_id,g.scope_kind,g.scope_id)=1;
    CREATE TABLE #cursor_membership(person_id uniqueidentifier,purpose char(1),PRIMARY KEY(person_id,purpose));
    DECLARE @cursor_baseline bit=NULL,@cursor_sample uniqueidentifier;
    DECLARE @response_need int=@page_size+1,@response_scanned int=256;
    IF NOT EXISTS(SELECT 1 FROM #cursor_scopes WHERE purpose=''T'') SET @response_scanned=0;
    WHILE @response_need>0 AND @response_scanned=256 BEGIN
     TRUNCATE TABLE #response_batch;
     INSERT #response_batch SELECT TOP(256) r.person_id,r.submitted_at
      FROM dbo.AnnouncementResponse r
      WHERE r.account_id=@account_id AND r.announcement_id=@id
       AND (@scan_at IS NULL OR (r.submitted_at<=@scan_at AND (r.submitted_at<@scan_at OR r.person_id>@scan_id)))
      ORDER BY r.submitted_at DESC,r.person_id OPTION(RECOMPILE);
     SET @response_scanned=@@ROWCOUNT;
     IF @response_scanned>0 BEGIN
      TRUNCATE TABLE #cursor_membership;
      -- Same organization, project and hierarchy membership as BusinessScopePeople,
      -- joined from the candidate window so no workspace-wide member set is needed.
      INSERT #cursor_membership SELECT DISTINCT b.person_id,s.purpose FROM #response_batch b
       JOIN dbo.AccessPerson p ON p.account_id=@account_id AND p.person_id=b.person_id AND p.active=1
       LEFT JOIN dbo.AccessOrgAssignment a ON a.account_id=@account_id AND a.person_id=b.person_id
       LEFT JOIN dbo.AccessOrgNode t ON t.account_id=@account_id AND t.node_id=a.team_id AND t.kind=''TEAM'' AND t.active=1
       LEFT JOIN dbo.OrganizationClientPath(@account_id) path ON path.department_id=COALESCE(a.department_id,t.parent_id) AND (a.team_id IS NULL OR a.department_id IS NULL)
       JOIN #cursor_scopes s ON s.kind=''ORGANIZATION''
        OR s.kind=''DELIVERY_UNIT'' AND s.scope_id=path.unit_id
        OR s.kind=''PORTFOLIO'' AND s.scope_id=path.portfolio_id
        OR s.kind=''DEPARTMENT'' AND s.scope_id=path.department_id
        OR s.kind=''PROJECT'' AND EXISTS(SELECT 1 FROM dbo.BusinessProjectMember m WHERE m.account_id=@account_id AND m.person_id=b.person_id AND m.project_id=s.scope_id AND m.active=1);
      IF @cursor_baseline IS NULL BEGIN
       SELECT TOP(1) @cursor_sample=b.person_id FROM #cursor_membership b
        WHERE NOT EXISTS(SELECT 1 FROM dbo.AccessPersonRole p WHERE p.account_id=@account_id AND p.person_id=b.person_id)
         AND NOT EXISTS(SELECT 1 FROM dbo.AccessPersonOverride p WHERE p.account_id=@account_id AND p.person_id=b.person_id);
       IF @cursor_sample IS NOT NULL SET @cursor_baseline=dbo.AccessCan(@account_id,@cursor_sample,''profile.view'',1);
      END;
      INSERT #response_people SELECT TOP(@response_need) b.person_id FROM #response_batch b
       JOIN #cursor_membership a ON a.person_id=b.person_id AND a.purpose=''A''
       JOIN #cursor_membership t ON t.person_id=b.person_id AND t.purpose=''T''
       WHERE NOT EXISTS(SELECT 1 FROM #cursor_membership d WHERE d.person_id=b.person_id AND d.purpose=''D'')
        AND CASE WHEN EXISTS(SELECT 1 FROM dbo.AccessPersonRole p WHERE p.account_id=@account_id AND p.person_id=b.person_id)
          OR EXISTS(SELECT 1 FROM dbo.AccessPersonOverride p WHERE p.account_id=@account_id AND p.person_id=b.person_id)
         THEN dbo.AccessCan(@account_id,b.person_id,''profile.view'',1) ELSE @cursor_baseline END=1
       ORDER BY b.submitted_at DESC,b.person_id;
      SET @response_need=@response_need-@@ROWCOUNT;
      SELECT TOP(1) @scan_at=submitted_at,@scan_id=person_id FROM #response_batch ORDER BY submitted_at,person_id DESC;
     END;
    END;
   END ELSE '+@old);
SET @old=N'    @page AS page,CONVERT(bit,CASE WHEN @operation=''RESPONSES'' AND (SELECT COUNT(*) FROM #response_people)>@offset+@page_size THEN 1 ELSE 0 END) AS hasMore';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected response page metadata.',1;
SET @sql=REPLACE(@sql,@old,@old+N',
    JSON_QUERY(CASE WHEN @operation=''RESPONSES'' AND (SELECT COUNT(*) FROM #response_people)>@offset+@page_size THEN (
     SELECT TOP(1) CONVERT(varchar(33),r.submitted_at,126) AS at,p.employee_code AS employeeCode
      FROM #response_page s JOIN dbo.AnnouncementResponse r ON r.account_id=@account_id AND r.announcement_id=@id AND r.person_id=s.person_id
      JOIN dbo.AccessPerson p ON p.account_id=@account_id AND p.person_id=r.person_id
      ORDER BY r.submitted_at,r.person_id DESC FOR JSON PATH,WITHOUT_ARRAY_WRAPPER
    ) END) AS nextCursor');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
