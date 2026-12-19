-- Resolve eligible profiles set-wise and limit responsibility checks to assigned candidates.
CREATE OR ALTER PROCEDURE dbo.AiTokenBudget
 @account_id uniqueidentifier, @actor_id uniqueidentifier, @reservation_id uniqueidentifier,
 @operation varchar(8), @tokens bigint, @template_limits nvarchar(max),
 @account_limit bigint=NULL
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 IF ISNULL(IS_MEMBER('db_owner'),0)<>1 AND NOT EXISTS(
  SELECT 1 FROM dbo.AccessRuntimeAccount WHERE principal_id=DATABASE_PRINCIPAL_ID() AND account_id=@account_id
 ) THROW 51003,'Workspace access denied.',1;
 IF @operation IS NULL OR @operation NOT IN ('reserve','settle') OR @tokens IS NULL OR @tokens<0
  THROW 51000,'Invalid AI token budget operation.',1;
 DECLARE @day date=CONVERT(date,SYSUTCDATETIME()), @reserved bigint, @locked int,
  @resource nvarchar(255)=N'ai-tokens:'+CONVERT(nvarchar(36),@account_id);
 BEGIN TRY
  BEGIN TRANSACTION;
  EXEC @locked=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=5000;
  IF @locked<0 THROW 51029,'AI token budget busy.',1;
  SELECT @reserved=tokens,@day=budget_day FROM dbo.AiTokenReservation
   WHERE account_id=@account_id AND reservation_id=@reservation_id AND actor_id=@actor_id;
  IF @operation='settle'
  BEGIN
   -- Settlement remains possible after revocation and applies to the original UTC day.
   IF @reserved IS NOT NULL
   BEGIN
    UPDATE dbo.AiDailyTokenBudget SET tokens=tokens-@reserved+@tokens
     WHERE account_id=@account_id AND budget_day=@day AND actor_id=@actor_id;
    DELETE FROM dbo.AiTokenReservation
     WHERE account_id=@account_id AND reservation_id=@reservation_id AND actor_id=@actor_id;
   END;
  END
  ELSE IF @reserved IS NULL
  BEGIN
   IF ISNULL(dbo.AccessCan(@account_id,@actor_id,'profile.view',1),0)<>1
    THROW 51003,'Assistant access denied.',1;
   IF @tokens=0 OR @account_limit<1 OR ISNULL(ISJSON(@template_limits),0)<>1
    THROW 51000,'Invalid AI token limits.',1;
   DECLARE @employee int=TRY_CONVERT(int,JSON_VALUE(@template_limits,'$.EMPLOYEE')),
    @admin int=TRY_CONVERT(int,JSON_VALUE(@template_limits,'$.SYSTEM_ADMIN')),
    @analytics int=TRY_CONVERT(int,JSON_VALUE(@template_limits,'$.BUSINESS_OPERATIONS')),
    @actor_limit int,@workspace_limit bigint,@baseline bit=0;
   IF ISNULL(@employee,0)<1 THROW 51000,'Invalid Employee token limit.',1;

   IF EXISTS(SELECT 1 FROM dbo.AccessWorkspace w CROSS APPLY OPENJSON(COALESCE(w.employee_permissions,dbo.DefaultEmployeePermissions())) p
    WHERE w.account_id=@account_id AND w.personal_baseline_enabled=1 AND p.value='profile.view') SET @baseline=1;
   DECLARE @now datetime2(7)=SYSUTCDATETIME();
   ;WITH ProfileGrants AS (
    SELECT r.person_id,p.effect FROM dbo.AccessPersonRole r JOIN dbo.AccountRolePermission p
     ON p.account_id=r.account_id AND p.role_id=r.role_id
    WHERE r.account_id=@account_id AND p.permission_code='profile.view' AND p.scope_kind IN('OWN','ORGANIZATION')
     AND (p.valid_until IS NULL OR p.valid_until>@now)
    UNION ALL
    SELECT person_id,effect FROM dbo.AccessPersonOverride WHERE account_id=@account_id AND permission_code='profile.view'
     AND scope_kind IN('OWN','ORGANIZATION') AND (valid_until IS NULL OR valid_until>@now)
   ), Grants AS (
    SELECT person_id,MAX(CASE WHEN effect='DENY' THEN 1 ELSE 0 END) AS denied,
     MAX(CASE WHEN effect='ALLOW' THEN 1 ELSE 0 END) AS allowed FROM ProfileGrants GROUP BY person_id
   ), CustomLimits AS (
    SELECT r.person_id,MAX(TRY_CONVERT(int,t.value)) AS token_limit
    FROM OPENJSON(@template_limits) t
    JOIN dbo.AccountRole ar ON ar.account_id=@account_id AND ar.role_id=TRY_CONVERT(uniqueidentifier,t.[key])
    JOIN dbo.AccessPersonRole r ON r.account_id=ar.account_id AND r.role_id=ar.role_id
    GROUP BY r.person_id
   )
   SELECT p.person_id,ISNULL(custom.token_limit,0) AS custom_limit
   INTO #eligible FROM dbo.AccessPerson p JOIN dbo.Account a ON a.account_id=p.account_id AND a.status='ACTIVE'
   LEFT JOIN Grants g ON g.person_id=p.person_id
   LEFT JOIN CustomLimits custom ON custom.person_id=p.person_id
   WHERE p.account_id=@account_id AND p.active=1 AND ISNULL(g.denied,0)=0
    AND (@baseline=1 OR g.allowed=1);
   CREATE UNIQUE CLUSTERED INDEX IX_eligible ON #eligible(person_id);
   CREATE TABLE #responsibility_limits(person_id uniqueidentifier NOT NULL,token_limit int NOT NULL);
   IF @admin IS NOT NULL
    INSERT #responsibility_limits SELECT DISTINCT e.person_id,@admin FROM #eligible e JOIN dbo.BusinessResponsibility r
     ON r.account_id=@account_id AND r.person_id=e.person_id AND r.bundle='SYSTEM_ADMIN'
     WHERE r.active=1 AND r.effect='ALLOW' AND (r.valid_until IS NULL OR r.valid_until>@now)
      AND dbo.TemplateFeatureAudience(@account_id,e.person_id,'SYSTEM_ADMIN')=1;
   IF @analytics IS NOT NULL
    INSERT #responsibility_limits SELECT DISTINCT e.person_id,@analytics FROM #eligible e JOIN dbo.BusinessResponsibility r
     ON r.account_id=@account_id AND r.person_id=e.person_id AND r.bundle='BUSINESS_OPERATIONS'
     WHERE r.active=1 AND r.effect='ALLOW' AND (r.valid_until IS NULL OR r.valid_until>@now)
      AND dbo.TemplateFeatureAudience(@account_id,e.person_id,'BUSINESS_OPERATIONS')=1;
   SELECT @actor_limit=MAX(CASE WHEN e.person_id=@actor_id THEN limits.token_limit ELSE 0 END),
    @workspace_limit=SUM(CONVERT(bigint,limits.token_limit))
   FROM #eligible e
   LEFT JOIN (SELECT person_id,MAX(token_limit) AS token_limit FROM #responsibility_limits GROUP BY person_id) r ON r.person_id=e.person_id
   CROSS APPLY (SELECT MAX(v.token_limit) AS token_limit FROM
    (VALUES (CASE WHEN @baseline=1 THEN @employee ELSE 0 END),(e.custom_limit),(ISNULL(r.token_limit,0))) v(token_limit)) limits;
   IF ISNULL(@actor_limit,0)=0 THROW 51003,'Assistant access denied.',1;
   IF @account_limit<@workspace_limit SET @workspace_limit=@account_limit;
   IF @tokens+ISNULL((SELECT tokens FROM dbo.AiDailyTokenBudget
       WHERE account_id=@account_id AND budget_day=@day AND actor_id=@actor_id),0)>@actor_limit
    OR @tokens+ISNULL((SELECT SUM(tokens) FROM dbo.AiDailyTokenBudget
       WHERE account_id=@account_id AND budget_day=@day),0)>@workspace_limit
    THROW 51029,'AI token budget exhausted.',1;
   UPDATE dbo.AiDailyTokenBudget SET tokens=tokens+@tokens
    WHERE account_id=@account_id AND budget_day=@day AND actor_id=@actor_id;
   IF @@ROWCOUNT=0 INSERT dbo.AiDailyTokenBudget VALUES(@account_id,@day,@actor_id,@tokens);
   INSERT dbo.AiTokenReservation VALUES(@account_id,@reservation_id,@actor_id,@day,@tokens);
   DELETE TOP(100) FROM dbo.AiTokenReservation WHERE account_id=@account_id AND budget_day<DATEADD(day,-7,@day);
   DELETE TOP(100) FROM dbo.AiDailyTokenBudget WHERE account_id=@account_id AND budget_day<DATEADD(day,-7,@day);
  END;
  COMMIT;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK;
  THROW;
 END CATCH
END;
GO
GRANT EXECUTE ON dbo.AiTokenBudget TO [skill_management_runtime];
GO
-- Apply exact employee matching before any analytics records are paged.
DECLARE @sql nvarchar(max)=OBJECT_DEFINITION(OBJECT_ID(N'dbo.BusinessDashboard'));
DECLARE @old nvarchar(max)=N'AND (@search='''' OR CHARINDEX(@search,p.display_name)>0 OR CHARINDEX(@search,p.employee_code)>0)';
DECLARE @new nvarchar(max)=N'AND ((JSON_VALUE(@payload,''$.exactEmployeeCode'') IS NOT NULL AND p.employee_code=JSON_VALUE(@payload,''$.exactEmployeeCode'')) OR (JSON_VALUE(@payload,''$.exactEmployeeCode'') IS NULL AND (@search='''' OR CHARINDEX(@search,p.display_name)>0 OR CHARINDEX(@search,p.employee_code)>0)))';
IF @sql IS NULL OR CHARINDEX(@old,@sql)=0 THROW 51000,'Unexpected BusinessDashboard definition.',1;
SET @sql=REPLACE(@sql,@old,@new);
SET @sql=N'ALTER '+SUBSTRING(@sql,CHARINDEX(N'PROCEDURE',UPPER(@sql)),LEN(@sql));
EXEC sys.sp_executesql @sql;
GO
