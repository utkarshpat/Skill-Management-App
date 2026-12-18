-- Separate scope membership from the recipient's personal profile permission.
-- The canonical audience still applies both predicates.
CREATE OR ALTER FUNCTION dbo.AnnouncementAudienceScope(
 @account uniqueidentifier,@owner uniqueidentifier,@grant uniqueidentifier,@definition nvarchar(max)
) RETURNS TABLE AS RETURN (
 SELECT DISTINCT members.person_id
 FROM dbo.BusinessResponsibility g
 CROSS APPLY OPENJSON(@definition,'$.audience') WITH(kind varchar(20) '$.kind',id uniqueidentifier '$.id') chosen
 CROSS APPLY dbo.BusinessScopePeople(@account,chosen.kind,chosen.id) members
 JOIN dbo.BusinessVisiblePeople(@account,@owner,@grant) visible ON visible.person_id=members.person_id
 WHERE g.account_id=@account AND g.id=@grant
  AND dbo.AnnouncementGrantUsable(@account,@owner,@grant)=1
  AND chosen.kind IN('DELIVERY_UNIT','PORTFOLIO','DEPARTMENT','PROJECT')
  AND dbo.AnnouncementScopeCovers(@account,g.scope_kind,g.scope_id,chosen.kind,chosen.id)=1
);
GO
CREATE OR ALTER FUNCTION dbo.AnnouncementAudience(
 @account uniqueidentifier,@owner uniqueidentifier,@grant uniqueidentifier,@definition nvarchar(max)
) RETURNS TABLE AS RETURN (
 SELECT person_id FROM dbo.AnnouncementAudienceScope(@account,@owner,@grant,@definition)
 WHERE dbo.AccessCan(@account,person_id,'profile.view',1)=1
);
GO
DECLARE @sql nvarchar(max)=REPLACE(OBJECT_DEFINITION(OBJECT_ID(N'dbo.AnnouncementWorkspace')),CHAR(13),N''),@old nvarchar(max);
-- FEED has already checked the requesting recipient's personal profile access.
SET @old=N'AND EXISTS(SELECT 1 FROM dbo.AnnouncementAudience(a.account_id,a.owner_id,a.responsibility_id,a.definition) WHERE person_id=@actor_id);';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected announcement feed projection.',1;
SET @sql=REPLACE(@sql,@old,N'AND EXISTS(SELECT 1 FROM dbo.AnnouncementAudienceScope(a.account_id,a.owner_id,a.responsibility_id,a.definition) WHERE person_id=@actor_id);');
SET @old=N'SELECT @json AS json;RETURN;
 END;';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected announcement feed return.',1;
SET @sql=STUFF(@sql,CHARINDEX(@old,@sql),LEN(@old),
 N'IF dbo.AccessCan(@account_id,@actor_id,''profile.view'',1)<>1 THROW 51003,''Profile denied.'',1;
  '+@old);
SET @old=N'THROW 51003,''Response export is outside your current access.'',1;';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected announcement response authorization.',1;
SET @sql=REPLACE(@sql,@old,@old+N'
   CREATE TABLE #response_people(person_id uniqueidentifier PRIMARY KEY);
   -- No work for recipients who never responded. Materialize the intersection
   -- before evaluating individual profile permission, then reuse it for paging.
   IF EXISTS(SELECT 1 FROM dbo.AnnouncementResponse WHERE account_id=@account_id AND announcement_id=@id)
   BEGIN
    CREATE TABLE #response_scopes(kind varchar(20),id uniqueidentifier,PRIMARY KEY(kind,id));
    INSERT #response_scopes SELECT DISTINCT chosen.kind,chosen.id FROM dbo.BusinessResponsibility g
     CROSS APPLY OPENJSON(@definition,''$.audience'') WITH(kind varchar(20) ''$.kind'',id uniqueidentifier ''$.id'') chosen
     WHERE g.account_id=@account_id AND g.id=@grant AND dbo.AnnouncementGrantUsable(@account_id,@actor_id,@grant)=1
      AND chosen.kind IN(''DELIVERY_UNIT'',''PORTFOLIO'',''DEPARTMENT'',''PROJECT'')
      AND dbo.AnnouncementScopeCovers(@account_id,g.scope_kind,g.scope_id,chosen.kind,chosen.id)=1;
    CREATE TABLE #response_visible(person_id uniqueidentifier PRIMARY KEY);
    INSERT #response_visible SELECT r.person_id FROM dbo.AnnouncementResponse r
     JOIN dbo.BusinessVisiblePeople(@account_id,@actor_id,@grant) visible ON visible.person_id=r.person_id
     WHERE r.account_id=@account_id AND r.announcement_id=@id;
    INSERT #response_people SELECT DISTINCT v.person_id FROM #response_scopes chosen
     CROSS APPLY dbo.BusinessScopePeople(@account_id,chosen.kind,chosen.id) members
     JOIN #response_visible v ON v.person_id=members.person_id;
    -- Ordinary active recipients without roles or overrides share the same
    -- personal profile permission. Use the canonical decision once per group.
    CREATE TABLE #response_custom(person_id uniqueidentifier PRIMARY KEY);
    INSERT #response_custom SELECT r.person_id FROM #response_people r
     WHERE EXISTS(SELECT 1 FROM dbo.AccessPersonRole p WHERE p.account_id=@account_id AND p.person_id=r.person_id)
      OR EXISTS(SELECT 1 FROM dbo.AccessPersonOverride p WHERE p.account_id=@account_id AND p.person_id=r.person_id);
    DECLARE @baseline_recipient uniqueidentifier;
    SELECT TOP(1) @baseline_recipient=r.person_id FROM #response_people r
     WHERE NOT EXISTS(SELECT 1 FROM #response_custom c WHERE c.person_id=r.person_id);
    IF @baseline_recipient IS NOT NULL AND dbo.AccessCan(@account_id,@baseline_recipient,''profile.view'',1)<>1
     DELETE r FROM #response_people r WHERE NOT EXISTS(SELECT 1 FROM #response_custom c WHERE c.person_id=r.person_id);
    DELETE c FROM #response_custom c WHERE dbo.AccessCan(@account_id,c.person_id,''profile.view'',1)=1;
    DELETE r FROM #response_people r JOIN #response_custom c ON c.person_id=r.person_id;
   END;');
SET @old=N'JOIN dbo.AnnouncementAudience(@account_id,@actor_id,@grant,@definition) allowed ON allowed.person_id=';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected announcement response projection.',1;
SET @sql=REPLACE(@sql,@old,N'JOIN #response_people allowed ON allowed.person_id=');
SET @old=N'(SELECT COUNT(*) FROM dbo.AnnouncementResponse r
     JOIN #response_people allowed ON allowed.person_id=r.person_id
     WHERE r.account_id=@account_id AND r.announcement_id=@id)';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected announcement response pagination.',1;
SET @sql=REPLACE(@sql,@old,N'(SELECT COUNT(*) FROM #response_people)');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO

-- A notification feed already holds an actor access snapshot and rechecks it
-- after all sources return. Bind this source to the same workspace revision.
DECLARE @sql nvarchar(max)=REPLACE(OBJECT_DEFINITION(OBJECT_ID(N'dbo.BusinessAmendmentNotifications')),CHAR(13),N''),@old nvarchar(max);
SET @old=N'@account_id uniqueidentifier,@actor_id uniqueidentifier
AS';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected amendment notification definition.',1;
SET @sql=REPLACE(@sql,@old,N'@account_id uniqueidentifier,@actor_id uniqueidentifier,@expected_revision int=NULL
AS');
SET @old=N'IF dbo.AccessCan(@account_id,@actor_id,''profile.view'',1)<>1 THROW 51003,''Personal access denied.'',1;';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected amendment notification admission.',1;
SET @sql=REPLACE(@sql,@old,N'SET XACT_ABORT ON; SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
 BEGIN TRY BEGIN TRANSACTION;
 DECLARE @revision int;
 SELECT @revision=revision FROM dbo.AccessWorkspace WITH(HOLDLOCK) WHERE account_id=@account_id;
 IF @revision IS NULL OR (@expected_revision IS NOT NULL AND @revision<>@expected_revision)
  THROW 51009,''Workspace changed.'',1;
 '+@old);
SET @old=N'AS json;
END;';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected amendment notification result.',1;
SET @sql=REPLACE(@sql,@old,N'AS json;
 COMMIT; SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 END TRY BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK;
 SET TRANSACTION ISOLATION LEVEL READ COMMITTED; THROW;
 END CATCH;
END;');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO

-- The roster is used by overview, template cards and role assignment editing.
-- Return saved person data and grants without calculating every person's
-- effective business projection. Actor admission is evaluated separately.
CREATE OR ALTER PROCEDURE dbo.ReadAccessRoster
 @account_id uniqueidentifier,@actor_id uniqueidentifier
AS BEGIN
 SET NOCOUNT ON; SET XACT_ABORT ON; SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
 BEGIN TRY BEGIN TRANSACTION;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(
  SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id
 ) THROW 51003,'Workspace access denied.',1;
 SELECT revision FROM dbo.AccessWorkspace WITH(HOLDLOCK) WHERE account_id=@account_id;
 IF dbo.AccessCan(@account_id,@actor_id,'permissions.manage',0)<>1 THROW 51003,'Administration denied.',1;
 SELECT role_id AS id,display_name AS name FROM dbo.AccountRole WHERE account_id=@account_id ORDER BY display_name;
 SELECT role_id AS roleId,permission_code AS permission,scope_kind AS scope,effect,valid_until AS validUntil FROM dbo.AccountRolePermission WHERE account_id=@account_id ORDER BY role_id,permission_code,scope_kind;
 SELECT p.person_id AS id,p.display_name AS displayName,p.employee_code AS employeeCode,p.job_title AS jobTitle,p.grade,
  p.primary_capability_id AS primaryCapabilityId,c.display_name AS primaryCapabilityName,c.status AS primaryCapabilityStatus,p.active,
  p.entra_object_id AS entraObjectId
 FROM dbo.AccessPerson p LEFT JOIN dbo.SkillCatalogue c ON c.account_id=p.account_id AND c.skill_id=p.primary_capability_id
 WHERE p.account_id=@account_id ORDER BY p.employee_code;
 SELECT person_id AS personId,role_id AS roleId FROM dbo.AccessPersonRole WHERE account_id=@account_id ORDER BY person_id,role_id;
 SELECT person_id AS personId,permission_code AS permission,scope_kind AS scope,effect,valid_until AS validUntil,reason FROM dbo.AccessPersonOverride WHERE account_id=@account_id ORDER BY person_id,permission_code,scope_kind;
 SELECT actor_id AS actorId,action,target_id AS targetId,occurred_at AS at,revision,before_json AS [before],after_json AS [after] FROM dbo.AccessAudit WHERE 1=0;
 SELECT person_id AS personId,manager_id AS managerId FROM dbo.AccessOrgAssignment WHERE 1=0;
 COMMIT; SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
 END TRY BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK;
 SET TRANSACTION ISOLATION LEVEL READ COMMITTED; THROW;
 END CATCH;
END;
GO
GRANT EXECUTE ON dbo.ReadAccessRoster TO [skill_management_runtime];
GO

-- Preserve the canonical policy decisions
-- and omit the expensive hierarchy projection on scope-only rechecks.
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.BusinessContext')), @old nvarchar(max);
SET @old=N'@account_id uniqueidentifier,@actor_id uniqueidentifier AS BEGIN';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected business context definition.',1;
SET @sql=REPLACE(@sql,@old,N'@account_id uniqueidentifier,@actor_id uniqueidentifier,@scope_only bit=0 AS BEGIN');
SET @old=N'JSON_QUERY((SELECT * FROM dbo.BusinessHierarchy(@account_id,@actor_id) ORDER BY kind,name,id FOR JSON PATH,INCLUDE_NULL_VALUES)) AS hierarchy';
IF CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected context hierarchy.',1;
SET @sql=REPLACE(@sql,@old,N'JSON_QUERY(CASE WHEN @scope_only=0 THEN (SELECT * FROM dbo.BusinessHierarchy(@account_id,@actor_id) ORDER BY kind,name,id FOR JSON PATH,INCLUDE_NULL_VALUES) ELSE N''[]'' END) AS hierarchy');
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
